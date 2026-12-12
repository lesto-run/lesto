import { randomDigits, randomToken, sha256Hex } from "./crypto";
import type { ChannelKind } from "./types";

export const PAIR_CODE_DIGITS = 8;
export const PAIR_CODE_TTL_MS = 10 * 60_000;
export const MAX_PAIR_CODE_TRIES = 50;
export const MAX_SENDER_PAIR_TRIES = 3;
export const SENDER_PAIR_WINDOW_MS = 24 * 60 * 60_000;
export const MANAGE_TOKEN_TTL_MS = 10 * 60_000;
export const SEEN_MESSAGE_TTL_MS = 24 * 60 * 60_000;
export const NUDGE_INTERVAL_MS = 24 * 60 * 60_000;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS channel_pairings (channel TEXT NOT NULL, sender TEXT NOT NULL, reply_to TEXT NOT NULL, generation INTEGER NOT NULL, paired_at INTEGER NOT NULL, PRIMARY KEY (channel, sender))",
  "CREATE TABLE IF NOT EXISTS channel_pair_code (id INTEGER PRIMARY KEY CHECK (id = 1), code_sha256 TEXT NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL, failures INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS channel_manage_token (id INTEGER PRIMARY KEY CHECK (id = 1), token_sha256 TEXT NOT NULL, expires_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS channel_seen (channel TEXT NOT NULL, message_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (channel, message_id))",
  "CREATE TABLE IF NOT EXISTS channel_pair_tries (channel TEXT NOT NULL, sender TEXT NOT NULL, window_start INTEGER NOT NULL, tries INTEGER NOT NULL, PRIMARY KEY (channel, sender))",
  "CREATE TABLE IF NOT EXISTS channel_nudges (channel TEXT NOT NULL, sender TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, sender))",
  "CREATE TABLE IF NOT EXISTS channel_plans (plan_id TEXT PRIMARY KEY, channel TEXT NOT NULL, sender TEXT NOT NULL, reply_to TEXT NOT NULL, created_at INTEGER NOT NULL, notified INTEGER NOT NULL DEFAULT 0)",
];

export interface Pairing {
  readonly channel: ChannelKind;
  readonly sender: string;
  readonly replyTo: string;
  readonly generation: number;
  readonly pairedAt: number;
}

export interface ChannelPlan {
  readonly planId: string;
  readonly channel: ChannelKind;
  readonly sender: string;
  readonly replyTo: string;
}

export type Redeemed = "paired" | "wrong-code" | "no-live-code";

interface PairingRow {
  channel: ChannelKind;
  sender: string;
  reply_to: string;
  generation: number;
  paired_at: number;
}

interface CodeRow {
  code_sha256: string;
  generation: number;
  expires_at: number;
  failures: number;
}

const readySchemas = new WeakSet<D1Database>();

function pairingOf(row: PairingRow): Pairing {
  return {
    channel: row.channel,
    sender: row.sender,
    replyTo: row.reply_to,
    generation: row.generation,
    pairedAt: row.paired_at,
  };
}

/** The channel state in the site's D1: paired identities, the one live pairing code, seen message ids, chat plans. */
export class ChannelStore {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  private async ready(): Promise<D1Database> {
    if (!readySchemas.has(this.db)) {
      await this.db.batch(SCHEMA.map((statement) => this.db.prepare(statement)));
      readySchemas.add(this.db);
    }
    return this.db;
  }

  /** True the first time a platform message id is seen; a replayed or retried delivery gets false. */
  async firstSighting(channel: ChannelKind, messageId: string, now: number): Promise<boolean> {
    const db = await this.ready();
    await db
      .prepare("DELETE FROM channel_seen WHERE seen_at < ?1")
      .bind(now - SEEN_MESSAGE_TTL_MS)
      .run();
    const inserted = await db
      .prepare(
        "INSERT INTO channel_seen (channel, message_id, seen_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
      )
      .bind(channel, messageId, now)
      .run();
    return inserted.meta.changes === 1;
  }

  /** True at most once a day per unpaired sender, so a stranger cannot make the site send them a stream of replies. */
  async shouldNudge(channel: ChannelKind, sender: string, now: number): Promise<boolean> {
    const db = await this.ready();
    await db
      .prepare("DELETE FROM channel_nudges WHERE at < ?1")
      .bind(now - NUDGE_INTERVAL_MS)
      .run();
    const inserted = await db
      .prepare(
        "INSERT INTO channel_nudges (channel, sender, at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
      )
      .bind(channel, sender, now)
      .run();
    return inserted.meta.changes === 1;
  }

  /** Takes one of a sender's daily pair tries; false once they are used, so no one sender can burn the owner's code. */
  async takePairTry(channel: ChannelKind, sender: string, now: number): Promise<boolean> {
    const db = await this.ready();
    await db
      .prepare("DELETE FROM channel_pair_tries WHERE window_start <= ?1")
      .bind(now - SENDER_PAIR_WINDOW_MS)
      .run();
    const taken = await db
      .prepare(
        "INSERT INTO channel_pair_tries (channel, sender, window_start, tries) VALUES (?1, ?2, ?3, 1) ON CONFLICT (channel, sender) DO UPDATE SET tries = tries + 1 WHERE channel_pair_tries.tries < ?4",
      )
      .bind(channel, sender, now, MAX_SENDER_PAIR_TRIES)
      .run();
    return taken.meta.changes === 1;
  }

  async pairing(channel: ChannelKind, sender: string): Promise<Pairing | null> {
    const db = await this.ready();
    const row = await db
      .prepare("SELECT * FROM channel_pairings WHERE channel = ?1 AND sender = ?2")
      .bind(channel, sender)
      .first<PairingRow>();
    return row === null ? null : pairingOf(row);
  }

  async pairings(): Promise<Pairing[]> {
    const db = await this.ready();
    const { results } = await db
      .prepare("SELECT * FROM channel_pairings ORDER BY paired_at")
      .all<PairingRow>();
    return results.map(pairingOf);
  }

  async unpair(channel: ChannelKind, sender: string): Promise<boolean> {
    const db = await this.ready();
    const deleted = await db
      .prepare("DELETE FROM channel_pairings WHERE channel = ?1 AND sender = ?2")
      .bind(channel, sender)
      .run();
    return deleted.meta.changes === 1;
  }

  /** A new code replaces any live one and gives every sender its tries back. Only the owner's passkey calls this. */
  async issuePairCode(
    generation: number,
    now: number,
  ): Promise<{ code: string; expiresAt: number }> {
    const db = await this.ready();
    await db.prepare("DELETE FROM channel_pair_tries").run();
    const code = randomDigits(PAIR_CODE_DIGITS);
    const expiresAt = now + PAIR_CODE_TTL_MS;
    await db
      .prepare(
        "INSERT INTO channel_pair_code (id, code_sha256, generation, expires_at, failures) VALUES (1, ?1, ?2, ?3, 0) ON CONFLICT (id) DO UPDATE SET code_sha256 = excluded.code_sha256, generation = excluded.generation, expires_at = excluded.expires_at, failures = 0",
      )
      .bind(await sha256Hex(code), generation, expiresAt)
      .run();
    return { code, expiresAt };
  }

  async redeemPairCode(
    code: string,
    identity: { channel: ChannelKind; sender: string; replyTo: string },
    now: number,
  ): Promise<Redeemed> {
    const db = await this.ready();
    const presented = await sha256Hex(code);
    // Each attempt takes one of the code's tries in a single write before it is compared, so parallel guesses
    // cannot all read the same "tries left" and be judged.
    const live = await db
      .prepare(
        "UPDATE channel_pair_code SET failures = failures + 1 WHERE id = 1 AND expires_at > ?1 AND failures < ?2 RETURNING code_sha256, generation, expires_at, failures",
      )
      .bind(now, MAX_PAIR_CODE_TRIES)
      .first<CodeRow>();
    if (live === null) return "no-live-code";
    if (presented !== live.code_sha256) return "wrong-code";
    const claimed = await db
      .prepare("DELETE FROM channel_pair_code WHERE id = 1 AND code_sha256 = ?1")
      .bind(presented)
      .run();
    if (claimed.meta.changes !== 1) return "no-live-code";
    await db
      .prepare(
        "INSERT INTO channel_pairings (channel, sender, reply_to, generation, paired_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (channel, sender) DO UPDATE SET reply_to = excluded.reply_to, generation = excluded.generation, paired_at = excluded.paired_at",
      )
      .bind(identity.channel, identity.sender, identity.replyTo, live.generation, now)
      .run();
    return "paired";
  }

  /** A short-lived token the pairing page gets after the passkey, to list and disconnect paired chats. */
  async issueManageToken(now: number): Promise<string> {
    const db = await this.ready();
    const token = randomToken(32);
    await db
      .prepare(
        "INSERT INTO channel_manage_token (id, token_sha256, expires_at) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET token_sha256 = excluded.token_sha256, expires_at = excluded.expires_at",
      )
      .bind(await sha256Hex(token), now + MANAGE_TOKEN_TTL_MS)
      .run();
    return token;
  }

  async manageTokenIsLive(token: string, now: number): Promise<boolean> {
    const db = await this.ready();
    const row = await db
      .prepare(
        "SELECT 1 AS live FROM channel_manage_token WHERE id = 1 AND token_sha256 = ?1 AND expires_at > ?2",
      )
      .bind(await sha256Hex(token), now)
      .first<{ live: number }>();
    return row !== null;
  }

  async recordPlan(plan: ChannelPlan, now: number): Promise<void> {
    const db = await this.ready();
    await db
      .prepare(
        "INSERT INTO channel_plans (plan_id, channel, sender, reply_to, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (plan_id) DO NOTHING",
      )
      .bind(plan.planId, plan.channel, plan.sender, plan.replyTo, now)
      .run();
  }

  async lastPlan(channel: ChannelKind, sender: string): Promise<ChannelPlan | null> {
    const db = await this.ready();
    const row = await db
      .prepare(
        "SELECT plan_id, channel, sender, reply_to FROM channel_plans WHERE channel = ?1 AND sender = ?2 ORDER BY created_at DESC LIMIT 1",
      )
      .bind(channel, sender)
      .first<{ plan_id: string; channel: ChannelKind; sender: string; reply_to: string }>();
    return row === null
      ? null
      : { planId: row.plan_id, channel: row.channel, sender: row.sender, replyTo: row.reply_to };
  }

  /** The chat that asked for this plan, once: the first caller after a publish gets it, every later caller null. */
  async claimPublishedNotice(planId: string): Promise<ChannelPlan | null> {
    const db = await this.ready();
    const row = await db
      .prepare(
        "UPDATE channel_plans SET notified = 1 WHERE plan_id = ?1 AND notified = 0 RETURNING plan_id, channel, sender, reply_to",
      )
      .bind(planId)
      .first<{ plan_id: string; channel: ChannelKind; sender: string; reply_to: string }>();
    return row === null
      ? null
      : { planId: row.plan_id, channel: row.channel, sender: row.sender, replyTo: row.reply_to };
  }
}
