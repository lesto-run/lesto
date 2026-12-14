import { LOCK_LEASE_MS, LOCK_POLL_MS, LOCK_WAIT_MS } from "./config";
import { Refusal } from "./refusal";
import type { Storage } from "./state";

export const SETTINGS_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)";

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT, until INTEGER NOT NULL)",
  "INSERT OR IGNORE INTO lease (id, holder, until) VALUES (1, NULL, 0)",
  SETTINGS_TABLE_SQL,
  "CREATE TABLE IF NOT EXISTS media (hash TEXT PRIMARY KEY, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, alt TEXT NOT NULL, source TEXT NOT NULL, variants_json TEXT NOT NULL, created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS upload_tokens (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, alt_hint TEXT NOT NULL DEFAULT '')",
  "CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, service TEXT NOT NULL, message TEXT NOT NULL, meta_json TEXT NOT NULL, ip_hash TEXT NOT NULL, created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS lead_rate_limits (client_key TEXT PRIMARY KEY, attempts_json TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS studio_drafts (id TEXT PRIMARY KEY, base_release INTEGER NOT NULL, files_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS studio_sessions (token_hash TEXT PRIMARY KEY, credential_id TEXT NOT NULL, expires_at INTEGER NOT NULL, generation INTEGER NOT NULL)",
];

// Values the operator sets and rotates. They live in D1, not in Worker secrets: a Worker secret change makes a new
// site version, and wrangler refuses it (or offers to publish) while an unapproved plan's version is the latest.
// SETUP_SECRET is stored only as its SHA-256: the gate compares hashes, so the raw value never needs to rest in D1.
export const SETTING_NAMES = [
  "CF_API_TOKEN",
  "SETUP_SECRET_SHA256",
  "PREVIEW_SECRET",
  "PASSKEY_RESET_UNTIL",
] as const;
export const REQUIRED_SETTINGS: readonly SettingName[] = [
  "CF_API_TOKEN",
  "SETUP_SECRET_SHA256",
  "PREVIEW_SECRET",
];
export type SettingName = (typeof SETTING_NAMES)[number];
export type Settings = Readonly<Record<SettingName, string | null>>;

export async function readSettings(db: D1Database): Promise<Settings> {
  await ensureSchema(db);
  const { results } = await db
    .prepare("SELECT name, value FROM settings")
    .all<{ name: string; value: string }>();
  const stored = new Map(results.map((row) => [row.name, row.value]));
  return Object.fromEntries(
    SETTING_NAMES.map((name) => [name, stored.get(name) ?? null]),
  ) as Settings;
}

// Compare-and-set on one setting: the recovery code works once even if two requests carry it.
export async function replaceSetting(
  db: D1Database,
  name: SettingName,
  expected: string,
  next: string,
): Promise<boolean> {
  await ensureSchema(db);
  const result = await db
    .prepare("UPDATE settings SET value = ?1 WHERE name = ?2 AND value = ?3")
    .bind(next, name, expected)
    .run();
  return result.meta.changes === 1;
}

const ACQUIRE =
  "UPDATE lease SET holder = ?1, until = ?2 WHERE id = 1 AND (holder IS NULL OR until < ?3)";
const RELEASE = "UPDATE lease SET holder = NULL, until = 0 WHERE id = 1 AND holder = ?1";
const READ = "SELECT value FROM kv WHERE key = ?1";
const FENCED_WRITE =
  "INSERT INTO kv (key, value) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM lease WHERE id = 1 AND holder = ?3) ON CONFLICT (key) DO UPDATE SET value = excluded.value";

export class LeaseLostError extends Error {}

const readySchemas = new WeakSet<D1Database>();

export async function ensureSchema(db: D1Database): Promise<void> {
  if (readySchemas.has(db)) return;
  await db.batch(SCHEMA.map((statement) => db.prepare(statement)));
  readySchemas.add(db);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// One owner, many isolates: every SiteControl operation holds the single D1 lease, and every write is fenced on it,
// so a holder whose lease expired and was taken cannot write.
export class D1Site {
  private readonly db: D1Database;
  private readonly now: () => number;
  private holder: string | null = null;

  constructor(db: D1Database, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  readonly storage: Storage = {
    get: async <T>(key: string): Promise<T | undefined> => {
      await ensureSchema(this.db);
      const row = await this.db.prepare(READ).bind(key).first<{ value: string }>();
      return row === null ? undefined : (JSON.parse(row.value) as T);
    },
    put: async <T>(key: string, value: T): Promise<void> => {
      if (this.holder === null)
        throw new LeaseLostError("A write was attempted without holding the lease.");
      const result = await this.db
        .prepare(FENCED_WRITE)
        .bind(key, JSON.stringify(value), this.holder)
        .run();
      if (result.meta.changes !== 1)
        throw new LeaseLostError(
          "The lease expired and another operation took it; this write was refused.",
        );
    },
  };

  readonly lock = async <T>(operation: () => Promise<T>): Promise<T> => {
    await ensureSchema(this.db);
    const holder = crypto.randomUUID();
    const deadline = this.now() + LOCK_WAIT_MS;
    while (!(await this.tryAcquire(holder))) {
      if (this.now() >= deadline)
        throw new Refusal("BUSY", "Another change is in progress. Try again in a moment.");
      await pause(LOCK_POLL_MS);
    }
    this.holder = holder;
    try {
      return await operation();
    } finally {
      this.holder = null;
      await this.db.prepare(RELEASE).bind(holder).run();
    }
  };

  private async tryAcquire(holder: string): Promise<boolean> {
    const now = this.now();
    const result = await this.db
      .prepare(ACQUIRE)
      .bind(holder, now + LOCK_LEASE_MS, now)
      .run();
    return result.meta.changes === 1;
  }
}
