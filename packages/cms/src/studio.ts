import { THEME_FILE } from "./config";
import { siteCheck, type SiteCheckReport } from "./check";
import { changedFiles, siteContent, type FileChange } from "./content";
import { ensureSchema } from "./d1";
import {
  ART_DIRECTION_KITS,
  auditPaletteNonThrowing,
  CURATED_FONTS,
  type ContrastCheck,
  type KitId,
  type ResolvedPalette,
  type ThemeColorsInput,
} from "./design";
import { randomToken, sha256Hex } from "./passkey";
import { Refusal } from "./refusal";
import { escapeHtml } from "./site/sections";

export const STUDIO_SESSION_COOKIE = "cms_studio_session";
export const STUDIO_SESSION_TTL_MS = 12 * 60 * 60_000;

const STUDIO_TOKEN_BYTES = 32;
const DEFAULT_DRAFT_ID = "default";

export interface StudioSession {
  readonly credentialId: string;
  readonly generation: number;
  readonly expiresAt: number;
}

export interface StudioDraft {
  readonly id: string;
  readonly baseRelease: number;
  readonly files: Record<string, string>;
  readonly updatedAt: string;
}

export interface StudioDraftInspection {
  readonly valid: boolean;
  readonly error?: string;
  readonly jsonPath?: string;
  readonly errorPath?: string;
  readonly changes: readonly FileChange[];
  readonly changedCount: number;
  readonly palette: ResolvedPalette | null;
  readonly checks: readonly ContrastCheck[];
  readonly checkReport: SiteCheckReport;
}

export interface StudioServiceDeps {
  readonly db: D1Database;
  readonly now?: () => number;
}

interface StudioSessionRow {
  readonly credential_id: string;
  readonly expires_at: number;
  readonly generation: number;
}

interface StudioDraftRow {
  readonly id: string;
  readonly base_release: number;
  readonly files_json: string;
  readonly updated_at: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKitId(value: unknown): value is KitId {
  return typeof value === "string" && Object.hasOwn(ART_DIRECTION_KITS, value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseDraftFiles(filesJson: string): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(filesJson);
    if (!isPlainRecord(parsed)) return null;
    const files: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        files[key] = value;
      }
    }
    return files;
  } catch {
    return null;
  }
}

function auditDraftPalette(files: Readonly<Record<string, string>>): {
  readonly palette: ResolvedPalette | null;
  readonly checks: readonly ContrastCheck[];
} {
  const rawTheme = files[THEME_FILE];
  if (rawTheme === undefined) {
    return { palette: null, checks: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawTheme);
  } catch {
    return { palette: null, checks: [] };
  }

  if (!isPlainRecord(parsed)) {
    return { palette: null, checks: [] };
  }

  const kitId: KitId = isKitId(parsed.kit) ? parsed.kit : "craft-trades";
  const kit = ART_DIRECTION_KITS[kitId];
  const rawColors = isPlainRecord(parsed.colors) ? parsed.colors : {};

  const mergedColors: ThemeColorsInput = {
    background: asNonEmptyString(rawColors.background) ?? kit.colors.background,
    foreground: asNonEmptyString(rawColors.foreground) ?? kit.colors.foreground,
    primary: asNonEmptyString(rawColors.primary) ?? kit.colors.primary,
    accent: asNonEmptyString(rawColors.accent) ?? kit.colors.accent,
    primaryForeground:
      asNonEmptyString(rawColors.primaryForeground) ?? kit.colors.primaryForeground,
    accentForeground: asNonEmptyString(rawColors.accentForeground) ?? kit.colors.accentForeground,
    muted: asNonEmptyString(rawColors.muted) ?? kit.colors.muted,
    mutedForeground: asNonEmptyString(rawColors.mutedForeground) ?? kit.colors.mutedForeground,
    card: asNonEmptyString(rawColors.card) ?? kit.colors.card,
    cardForeground: asNonEmptyString(rawColors.cardForeground) ?? kit.colors.cardForeground,
    border: asNonEmptyString(rawColors.border) ?? kit.colors.border,
    darkBackground: asNonEmptyString(rawColors.darkBackground) ?? kit.colors.darkBackground,
    darkForeground: asNonEmptyString(rawColors.darkForeground) ?? kit.colors.darkForeground,
    darkMuted: asNonEmptyString(rawColors.darkMuted) ?? kit.colors.darkMuted,
    darkBorder: asNonEmptyString(rawColors.darkBorder) ?? kit.colors.darkBorder,
  };

  try {
    const result = auditPaletteNonThrowing(mergedColors, THEME_FILE);
    return { palette: result.palette, checks: result.checks };
  } catch {
    return { palette: null, checks: [] };
  }
}

function serializeBootstrapJson(data: unknown): string {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function sanitizeReturnTo(returnTo: string | undefined): string {
  if (returnTo === undefined) return "/studio";
  const trimmed = returnTo.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/studio";
  return trimmed;
}

/**
 * Persists passkey-backed studio sessions (hashed in D1 and fenced on passkey generation)
 * and isolated studio drafts so live site content is never mutated without passkey approval.
 */
export class StudioService {
  private readonly db: D1Database;
  private readonly now: () => number;

  constructor(deps: StudioServiceDeps) {
    this.db = deps.db;
    this.now = deps.now ?? Date.now;
  }

  async createSession(
    credentialId: string,
    generation: number,
  ): Promise<{ readonly token: string; readonly expiresAt: number }> {
    await ensureSchema(this.db);
    const now = this.now();
    const token = randomToken(STUDIO_TOKEN_BYTES, "base64url");
    const tokenHash = sha256Hex(token);
    const expiresAt = now + STUDIO_SESSION_TTL_MS;

    await this.db.prepare("DELETE FROM studio_sessions WHERE expires_at <= ?1").bind(now).run();
    await this.db
      .prepare(
        "INSERT INTO studio_sessions (token_hash, credential_id, expires_at, generation) VALUES (?1, ?2, ?3, ?4)",
      )
      .bind(tokenHash, credentialId, expiresAt, generation)
      .run();

    return { token, expiresAt };
  }

  async validateSession(
    token: string | null,
    currentGeneration: number,
  ): Promise<StudioSession | null> {
    if (token === null) return null;
    const trimmed = token.trim();
    if (trimmed.length === 0) return null;

    await ensureSchema(this.db);
    const tokenHash = sha256Hex(trimmed);
    const row = await this.db
      .prepare(
        "SELECT credential_id, expires_at, generation FROM studio_sessions WHERE token_hash = ?1",
      )
      .bind(tokenHash)
      .first<StudioSessionRow>();

    if (row === null) return null;

    if (row.expires_at <= this.now() || row.generation !== currentGeneration) {
      await this.db
        .prepare("DELETE FROM studio_sessions WHERE token_hash = ?1")
        .bind(tokenHash)
        .run();
      return null;
    }

    return {
      credentialId: row.credential_id,
      generation: row.generation,
      expiresAt: row.expires_at,
    };
  }

  async revokeAllSessions(): Promise<void> {
    await ensureSchema(this.db);
    await this.db.prepare("DELETE FROM studio_sessions").run();
  }

  sessionCookieHeader(token: string, opts?: { readonly secure?: boolean }): string {
    const secure = opts?.secure ?? true;
    const maxAge = Math.floor(STUDIO_SESSION_TTL_MS / 1000);
    const secureAttr = secure ? "; Secure" : "";
    return `${STUDIO_SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secureAttr}`;
  }

  readSessionCookie(request: Request): string | null {
    const header = request.headers.get("cookie");
    if (header === null || header.length === 0) return null;

    for (const part of header.split(";")) {
      const sep = part.indexOf("=");
      if (sep === -1) continue;
      const name = part.slice(0, sep).trim();
      if (name !== STUDIO_SESSION_COOKIE) continue;
      const value = part.slice(sep + 1).trim();
      return value.length > 0 ? value : null;
    }

    return null;
  }

  async getDraft(draftId: string = DEFAULT_DRAFT_ID): Promise<StudioDraft | null> {
    await ensureSchema(this.db);
    const row = await this.db
      .prepare("SELECT id, base_release, files_json, updated_at FROM studio_drafts WHERE id = ?1")
      .bind(draftId)
      .first<StudioDraftRow>();

    if (row === null) return null;

    const files = parseDraftFiles(row.files_json);
    if (files === null) return null;

    return {
      id: row.id,
      baseRelease: row.base_release,
      files,
      updatedAt: row.updated_at,
    };
  }

  async saveDraft(input: {
    readonly id?: string;
    readonly baseRelease: number;
    readonly files: Record<string, string>;
  }): Promise<StudioDraft> {
    await ensureSchema(this.db);
    const id = input.id ?? DEFAULT_DRAFT_ID;
    const updatedAt = new Date(this.now()).toISOString();
    const filesCopy: Record<string, string> = { ...input.files };

    await this.db
      .prepare(
        "INSERT INTO studio_drafts (id, base_release, files_json, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (id) DO UPDATE SET base_release = excluded.base_release, files_json = excluded.files_json, updated_at = excluded.updated_at",
      )
      .bind(id, input.baseRelease, JSON.stringify(filesCopy), updatedAt)
      .run();

    return {
      id,
      baseRelease: input.baseRelease,
      files: filesCopy,
      updatedAt,
    };
  }

  async clearDraft(draftId: string = DEFAULT_DRAFT_ID): Promise<void> {
    await ensureSchema(this.db);
    await this.db.prepare("DELETE FROM studio_drafts WHERE id = ?1").bind(draftId).run();
  }

  inspectDraft(
    files: Record<string, string>,
    liveFiles: Record<string, string>,
  ): StudioDraftInspection {
    const changes = changedFiles(liveFiles, files);
    const checkReport = siteCheck(files);
    const { palette, checks } = auditDraftPalette(files);

    let valid = true;
    let error: string | undefined;
    let jsonPath: string | undefined;
    let errorPath: string | undefined;

    try {
      siteContent(files);
    } catch (caught) {
      valid = false;
      if (caught instanceof Refusal) {
        error = caught.message;
        const details = caught.details;
        if (typeof details.jsonPath === "string") {
          jsonPath = details.jsonPath;
        }
        if (typeof details.path === "string") {
          errorPath = details.path;
        }
      } else {
        error = caught instanceof Error ? caught.message : String(caught);
      }
    }

    return {
      valid,
      ...(error === undefined ? {} : { error }),
      ...(jsonPath === undefined ? {} : { jsonPath }),
      ...(errorPath === undefined ? {} : { errorPath }),
      changes,
      changedCount: changes.length,
      palette,
      checks,
      checkReport,
    };
  }
}

const STUDIO_MARK_SVG = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5" stroke="currentColor" stroke-width="1.6"/><path d="M8 7.5v9h8" stroke="#818cf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="15.5" cy="9" r="2" fill="#f4f5f7"/></svg>`;

const STUDIO_LOGIN_CSS = `
:root{color-scheme:dark;--bg:#0d0e11;--panel:#14161b;--elev:#1c1f26;--line:rgba(255,255,255,.08);--line-strong:rgba(255,255,255,.15);--fg:#f4f5f7;--muted:#8f96a6;--accent:#6366f1;--accent-h:#818cf8;--ok:#22c55e;--err:#ef4444}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
body{display:grid;place-items:center;padding:24px;background-image:radial-gradient(rgba(255,255,255,.075) 1px,transparent 1px);background-size:20px 20px}
.card{width:100%;max-width:400px;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:28px;box-shadow:0 24px 64px rgba(0,0,0,.55)}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:20px}
.brand-badge{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;background:var(--elev);border:1px solid var(--line-strong)}
.brand-title{font-weight:600;letter-spacing:-.01em;font-size:15px}
.brand-sub{font-size:12px;color:var(--muted)}
.site-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:rgba(99,102,241,.12);border:1px solid rgba(99,102,241,.3);color:#c7d2fe;font-size:12px;font-weight:500;margin-bottom:14px}
h1{margin:0 0 8px;font-size:20px;line-height:1.25;letter-spacing:-.02em}
p{margin:0 0 18px;color:var(--muted);font-size:13px}
.cta{width:100%;display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:11px 16px;border-radius:9px;border:1px solid rgba(255,255,255,.12);background:var(--accent);color:#fff;font-size:14px;font-weight:600;cursor:pointer;transition:background .15s,transform .1s}
.cta:hover:not(:disabled){background:var(--accent-h)}
.cta:active:not(:disabled){transform:translateY(1px)}
.cta:disabled{opacity:.55;cursor:not-allowed}
.status{min-height:22px;margin:14px 0 0;font-size:12.5px;color:var(--muted)}
.status[data-state="pending"]{color:#c7d2fe}
.status[data-state="signed-in"]{color:var(--ok)}
.status[data-state="refused"]{color:var(--err)}
.foot{margin-top:20px;padding-top:16px;border-top:1px solid var(--line);font-size:11.5px;color:var(--muted);line-height:1.5}
`;

export function renderStudioLoginPage(opts: {
  readonly siteName: string;
  readonly returnTo?: string;
}): string {
  const safeReturnTo = sanitizeReturnTo(opts.returnTo);
  const bootstrap = serializeBootstrapJson({ returnTo: safeReturnTo });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Lesto Design Studio — ${escapeHtml(opts.siteName)}</title>
<style>${STUDIO_LOGIN_CSS}</style>
</head>
<body>
<main class="card" role="main">
  <div class="brand">
    <span class="brand-badge">${STUDIO_MARK_SVG}</span>
    <div>
      <div class="brand-title">Lesto Design Studio</div>
      <div class="brand-sub">Visual editor &amp; token workspace</div>
    </div>
  </div>
  <div class="site-pill">${escapeHtml(opts.siteName)}</div>
  <h1>Sign in with your passkey</h1>
  <p>Confirm with a pinned owner passkey to open the studio. Changes save privately as drafts and never touch your live site until you approve a preview.</p>
  <button id="studio-signin" class="cta" type="button">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8.5" cy="10.5" r="4.5"/><path d="M12 13.5l8 8M17 18.5l2.5-2.5"/></svg>
    <span>Sign in with Passkey</span>
  </button>
  <p id="status" class="status" data-state="idle" role="status" aria-live="polite"></p>
  <div class="foot">Sessions expire after 12 hours and revoke immediately if passkeys are reset.</div>
</main>
<script id="studio-login-data" type="application/json">${bootstrap}</script>
<script type="module">
const dataNode = document.getElementById("studio-login-data");
const config = dataNode ? JSON.parse(dataNode.textContent || "{}") : { returnTo: "/studio" };
const button = document.getElementById("studio-signin");
const statusNode = document.getElementById("status");

function setStatus(text, state) {
  if (!statusNode) return;
  statusNode.textContent = text;
  statusNode.dataset.state = state;
}

async function postJson(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(json.message || "Authentication refused."), {
      code: json.refused || "AUTH_FAILED",
      status: res.status,
    });
  }
  return json;
}

if (button) {
  button.addEventListener("click", async () => {
    if (!window.PublicKeyCredential || typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function") {
      setStatus("This browser does not support WebAuthn passkeys.", "refused");
      return;
    }
    button.disabled = true;
    setStatus("Waiting for your passkey…", "pending");
    try {
      const { options } = await postJson("/api/studio/auth/options");
      const credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
      });
      if (!credential) throw new Error("No passkey response received.");
      setStatus("Verifying passkey…", "pending");
      await postJson("/api/studio/auth/verify", { response: credential.toJSON() });
      setStatus("Signed in. Opening studio…", "signed-in");
      const dest = typeof config.returnTo === "string" && config.returnTo.startsWith("/") && !config.returnTo.startsWith("//")
        ? config.returnTo
        : "/studio";
      location.href = dest;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus("Sign-in failed: " + message, "refused");
      button.disabled = false;
    }
  });
}
</script>
</body>
</html>`;
}

function renderStudioAppStyles(): string {
  return `
:root{
  color-scheme:dark;
  --bg:#0d0e11;
  --canvas:#111318;
  --panel:#14161b;
  --elev:#1c1f26;
  --elev-h:#242833;
  --line:rgba(255,255,255,.08);
  --line-s:rgba(255,255,255,.15);
  --fg:#f4f5f7;
  --fg-2:#b6bcc9;
  --muted:#7c8394;
  --accent:#6366f1;
  --accent-h:#818cf8;
  --accent-bg:rgba(99,102,241,.16);
  --ok:#22c55e;
  --ok-bg:rgba(34,197,94,.14);
  --warn:#f59e0b;
  --warn-bg:rgba(245,158,11,.15);
  --err:#ef4444;
  --err-bg:rgba(239,68,68,.15);
  --mono:ui-monospace,"SFMono-Regular",Menlo,Monaco,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,sans-serif;
}
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:var(--bg);color:var(--fg);font:12.5px/1.45 var(--sans);-webkit-font-smoothing:antialiased}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer}
[hidden]{display:none!important}
.app{display:grid;grid-template-rows:48px minmax(0,1fr);height:100dvh;width:100vw}

/* Top Toolbar */
.topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 12px;background:var(--panel);border-bottom:1px solid var(--line);z-index:20;min-width:0}
.tb-left,.tb-center,.tb-right{display:flex;align-items:center;gap:8px;min-width:0}
.tb-brand{display:flex;align-items:center;gap:7px;font-weight:600;letter-spacing:-.01em;white-space:nowrap}
.site-tag{padding:3px 8px;border-radius:6px;background:var(--elev);border:1px solid var(--line);color:var(--fg-2);font-size:11.5px;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.demo-pill{padding:2px 6px;border-radius:4px;background:var(--warn-bg);color:#fcd34d;font-size:10px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
.seg{display:inline-flex;background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:2px;gap:2px}
.seg button{border:0;background:transparent;color:var(--muted);padding:4px 9px;border-radius:5px;font-size:11.5px;font-weight:500;transition:all .12s;white-space:nowrap}
.seg button:hover{color:var(--fg)}
.seg button[aria-pressed="true"]{background:var(--elev);color:var(--fg);box-shadow:0 1px 2px rgba(0,0,0,.35)}
.zoom-group{display:inline-flex;align-items:center;background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:2px;gap:2px}
.zoom-group button{width:24px;height:24px;border:0;border-radius:5px;background:transparent;color:var(--fg-2);display:grid;place-items:center;font-size:13px}
.zoom-group button:hover{background:var(--elev);color:var(--fg)}
.zoom-group select{border:0;background:transparent;color:var(--fg-2);font-family:var(--mono);font-size:11px;padding:2px 4px;outline:none;cursor:pointer}
.sync-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:999px;background:var(--elev);border:1px solid var(--line);font-size:11.5px;color:var(--fg-2);white-space:nowrap}
.sync-dot{width:7px;height:7px;border-radius:50%;background:var(--ok);flex-shrink:0}
.sync-pill[data-tone="dirty"] .sync-dot{background:var(--accent)}
.sync-pill[data-tone="saving"] .sync-dot{background:var(--accent-h)}
.sync-pill[data-tone="warn"] .sync-dot{background:var(--warn)}
.sync-pill[data-tone="err"] .sync-dot{background:var(--err)}
.icon-btn{height:28px;min-width:28px;padding:0 8px;border-radius:7px;border:1px solid var(--line);background:var(--elev);color:var(--fg-2);display:inline-flex;align-items:center;justify-content:center;gap:5px;font-size:11.5px;transition:all .12s;white-space:nowrap}
.icon-btn:hover:not(:disabled){background:var(--elev-h);color:var(--fg);border-color:var(--line-s)}
.icon-btn:disabled{opacity:.4;cursor:not-allowed}
.cta-primary{height:30px;padding:0 12px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:var(--accent);color:#fff;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;transition:background .12s}
.cta-primary:hover:not(:disabled){background:var(--accent-h)}
.cta-primary:disabled{opacity:.5;cursor:not-allowed}

/* Workspace Shell */
.workspace{display:grid;grid-template-columns:260px minmax(0,1fr) 310px;min-height:0;min-width:0;position:relative;transition:grid-template-columns .18s ease}
.workspace[data-left-collapsed="true"]{grid-template-columns:0px minmax(0,1fr) 310px}
.workspace[data-right-collapsed="true"]{grid-template-columns:260px minmax(0,1fr) 0px}
.workspace[data-left-collapsed="true"][data-right-collapsed="true"]{grid-template-columns:0px minmax(0,1fr) 0px}
.rail{display:flex;flex-direction:column;min-height:0;background:var(--panel);border-right:1px solid var(--line);overflow:hidden;min-width:0;transition:opacity .15s ease}
.rail.right{border-right:0;border-left:1px solid var(--line)}
.workspace[data-left-collapsed="true"] .rail.left,.workspace[data-right-collapsed="true"] .rail.right{opacity:0;pointer-events:none;border-color:transparent}
.icon-btn[aria-pressed="true"]{background:var(--accent-bg);color:#c7d2fe;border-color:rgba(99,102,241,.45)}
.panel-toggle{padding:0 7px}
@media (max-width: 1024px){.panel-toggle{display:none}}
.rail-tabs{display:grid;grid-template-columns:repeat(3,1fr);border-bottom:1px solid var(--line);padding:6px;gap:4px;background:var(--panel)}
.rail-tab{border:0;background:transparent;color:var(--muted);padding:6px 8px;border-radius:6px;font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:5px;transition:all .12s}
.rail-tab:hover{color:var(--fg)}
.rail-tab[aria-selected="true"]{background:var(--elev);color:var(--fg)}
.badge-mini{font-family:var(--mono);font-size:10px;padding:1px 5px;border-radius:999px;background:rgba(255,255,255,.08);color:var(--fg-2)}
.badge-mini.ok{background:var(--ok-bg);color:#86efac}
.badge-mini.warn{background:var(--warn-bg);color:#fcd34d}
.badge-mini.err{background:var(--err-bg);color:#fca5a5}
.rail-body{flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:10px}
.rail-body[hidden]{display:none}
.sec-title{font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);display:flex;align-items:center;justify-content:space-between;margin:2px 0 4px}

/* Layers List & Palette */
.layer-list{display:flex;flex-direction:column;gap:4px}
.layer-item{display:flex;align-items:center;gap:7px;padding:7px 8px;border-radius:8px;border:1px solid transparent;background:var(--elev);cursor:pointer;transition:all .12s;user-select:none}
.layer-item:hover{background:var(--elev-h);border-color:var(--line)}
.layer-item.selected{border-color:var(--accent);background:var(--accent-bg)}
.layer-item.drag-over{border-top:2px solid var(--accent-h)}
.drag-grip{color:var(--muted);font-size:12px;cursor:grab;padding:0 2px}
.surf-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0;border:1px solid rgba(255,255,255,.25)}
.surf-dot[data-s="default"]{background:#f4f5f7}
.surf-dot[data-s="muted"]{background:#cbd5e1}
.surf-dot[data-s="dark"]{background:#1e293b}
.surf-dot[data-s="primary"]{background:#6366f1}
.surf-dot[data-s="accent"]{background:#f59e0b}
.layer-meta{flex:1;min-width:0}
.layer-head{font-size:12px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.layer-sub{font-size:10.5px;color:var(--muted);font-family:var(--mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.layer-acts{display:none;gap:2px;flex-shrink:0}
.layer-item:hover .layer-acts,.layer-item.selected .layer-acts{display:flex}
.mini-btn{width:20px;height:20px;border-radius:4px;border:0;background:transparent;color:var(--fg-2);display:grid;place-items:center;font-size:11px;padding:0}
.mini-btn:hover{background:rgba(255,255,255,.1);color:var(--fg)}
.mini-btn.danger:hover{background:var(--err-bg);color:#fca5a5}
.palette-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-top:6px}
.palette-grid[hidden]{display:none}
.palette-card{padding:7px 8px;border-radius:7px;border:1px solid var(--line);background:var(--bg);text-align:left;transition:all .12s;display:flex;flex-direction:column;gap:2px}
.palette-card:hover{border-color:var(--accent);background:var(--accent-bg)}
.palette-card strong{font-size:11.5px;color:var(--fg)}
.palette-card span{font-size:10px;color:var(--muted);font-family:var(--mono)}

/* Pages & Nav */
.page-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 9px;border-radius:7px;border:1px solid transparent;background:var(--elev);cursor:pointer;text-align:left;width:100%}
.page-row:hover{background:var(--elev-h)}
.page-row.active{border-color:var(--accent);background:var(--accent-bg)}
.page-path{font-family:var(--mono);font-size:11.5px;color:var(--fg)}
.page-title{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.box{background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:10px;display:flex;flex-direction:column;gap:8px}
.field{display:flex;flex-direction:column;gap:4px}
.field label{font-size:11px;color:var(--muted);font-weight:500;display:flex;justify-content:space-between;align-items:center}
.input,.select,.textarea{width:100%;background:var(--elev);border:1px solid var(--line);border-radius:6px;padding:6px 8px;color:var(--fg);font-size:12px;outline:none;transition:border-color .12s}
.input:focus,.select:focus,.textarea:focus{border-color:var(--accent)}
.textarea{min-height:66px;resize:vertical}
.textarea.compact{min-height:46px;line-height:1.4}
.row-2{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.btn-soft{padding:6px 10px;border-radius:6px;border:1px solid var(--line);background:var(--elev);color:var(--fg);font-size:11.5px;font-weight:500;text-align:center;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:5px}
.btn-soft:hover{background:var(--elev-h);border-color:var(--line-s)}
.btn-soft.accent{border-color:rgba(99,102,241,.45);background:var(--accent-bg);color:#c7d2fe}

/* Media Panel & Inspector Thumbnails */
.dropzone{border:1.5px dashed var(--line-s);border-radius:9px;padding:14px 10px;text-align:center;background:var(--bg);cursor:pointer;transition:all .15s}
.dropzone:hover,.dropzone.drag{border-color:var(--accent);background:var(--accent-bg)}
.media-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.media-card{background:var(--bg);border:1px solid var(--line);border-radius:8px;overflow:hidden;display:flex;flex-direction:column}
.media-thumb{width:100%;aspect-ratio:4/3;object-fit:cover;background:var(--elev);display:block}
.media-info{padding:6px;display:flex;flex-direction:column;gap:4px}
.media-dim{font-family:var(--mono);font-size:10px;color:var(--muted)}
.media-alt{font-size:11px;color:var(--fg-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.media-preview-box{position:relative;border-radius:8px;overflow:hidden;border:1px solid var(--line);background:var(--elev);aspect-ratio:16/10;display:grid;place-items:center}
.media-preview-box img{width:100%;height:100%;object-fit:cover;display:block}
.media-preview-empty{font-size:11.5px;color:var(--muted);text-align:center;padding:14px}
.media-preview-actions{display:flex;flex-wrap:wrap;gap:6px}
.media-preview-actions .btn-soft.accent{flex:1}
.item-media-row{display:flex;align-items:center;gap:8px;padding:6px;border-radius:6px;background:var(--bg);border:1px solid var(--line)}
.item-media-thumb{width:52px;height:38px;border-radius:5px;object-fit:cover;background:var(--elev);flex-shrink:0;display:block}
.item-media-meta{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.item-media-meta span{font-size:10.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ref-disclosure{font-size:11px;color:var(--muted)}
.ref-disclosure summary{cursor:pointer;user-select:none;padding:2px 0}
.ref-disclosure[open] summary{margin-bottom:5px;color:var(--fg-2)}
.media-target-banner{padding:7px 9px;border-radius:7px;background:var(--accent-bg);border:1px solid rgba(99,102,241,.4);font-size:11px;color:#c7d2fe;display:flex;align-items:center;justify-content:space-between;gap:6px}
.media-target-banner[hidden]{display:none}

/* Center Artboard Canvas */
.canvas-wrap{position:relative;overflow:auto;background-color:var(--canvas);background-image:radial-gradient(rgba(255,255,255,.075) 1px,transparent 1px);background-size:20px 20px;display:flex;flex-direction:column;align-items:center;padding:14px 18px 10px;min-width:0;min-height:0}
.plan-banner{width:100%;max-width:900px;margin-bottom:10px;padding:8px 12px;border-radius:9px;background:var(--accent-bg);border:1px solid rgba(99,102,241,.4);display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px}
.artboard-sizer{position:relative;flex-shrink:0;margin:0 auto}
.artboard-stage{position:absolute;top:0;left:0;display:flex;align-items:stretch;gap:28px;transform-origin:top left;transition:transform .14s ease}
.artboard{display:flex;flex-direction:column;background:#0a0b0e;border:1px solid var(--line-s);border-radius:12px;box-shadow:0 24px 68px rgba(0,0,0,.55);overflow:hidden;flex-shrink:0}
.artboard-bar{height:32px;background:#16181f;border-bottom:1px solid var(--line);padding:0 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--muted);flex-shrink:0}
.dots{display:flex;gap:5px}
.dots i{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.16);display:block}
.ab-url{font-family:var(--mono);font-size:11px;color:var(--fg-2);background:rgba(0,0,0,.32);border:1px solid rgba(255,255,255,.08);padding:2px 8px;border-radius:5px;outline:none;cursor:pointer;max-width:260px}
.ab-url:hover,.ab-url:focus{border-color:var(--accent);color:var(--fg)}
.ab-dim{font-family:var(--mono);font-size:10.5px;color:var(--muted)}
.artboard iframe{border:0;background:#fff;display:block}
.artboard.desktop iframe{width:1440px;height:960px}
.artboard.mobile{border-radius:26px;border:4px solid #262a34}
.artboard.mobile iframe{width:390px;height:844px}
.canvas-hint{margin-top:8px;flex-shrink:0;padding:4px 10px;border-radius:999px;background:rgba(20,22,27,.86);border:1px solid var(--line);font-size:10.5px;color:var(--muted);text-align:center}

/* Right Inspector: Swatches, Tokens, WCAG Badges, Health */
.surf-row{display:grid;grid-template-columns:repeat(5,1fr);gap:4px}
.surf-btn{padding:5px 4px;border-radius:6px;border:1px solid var(--line);background:var(--elev);font-size:10.5px;display:flex;flex-direction:column;align-items:center;gap:4px;color:var(--fg-2)}
.surf-btn[aria-pressed="true"]{border-color:var(--accent);background:var(--accent-bg);color:var(--fg)}
.kit-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.kit-card{padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);text-align:left;display:flex;flex-direction:column;gap:5px;transition:all .12s}
.kit-card:hover{border-color:var(--line-s)}
.kit-card.active{border-color:var(--accent);background:var(--accent-bg)}
.kit-dots{display:flex;gap:4px}
.kit-dots i{width:12px;height:12px;border-radius:50%;border:1px solid rgba(255,255,255,.2);display:block}
.kit-name{font-size:11.5px;font-weight:600;color:var(--fg)}
.kit-fonts{font-size:10px;color:var(--muted);font-family:var(--mono)}
.color-card{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:9px;display:flex;flex-direction:column;gap:7px}
.color-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.color-swatch-wrap{display:flex;align-items:center;gap:7px;min-width:0}
.color-hex{font-family:var(--mono);font-size:10.5px;color:var(--fg-2);background:var(--elev);border:1px solid var(--line);padding:2px 6px;border-radius:4px;flex-shrink:0}
.color-oklch{width:100%;font-family:var(--mono);font-size:11px}
.color-native{width:24px;height:24px;padding:0;border:1px solid var(--line-s);border-radius:5px;background:transparent;cursor:pointer;flex-shrink:0}
.color-sliders{display:grid;grid-template-columns:14px 1fr 34px;gap:4px 6px;align-items:center;font-family:var(--mono);font-size:10px;color:var(--muted)}
.color-sliders input[type="range"]{width:100%;accent-color:var(--accent);height:4px;margin:0}
.wcag-grid{display:flex;flex-direction:column;gap:5px}
.wcag-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:7px;background:var(--bg);border:1px solid var(--line);font-size:11.5px}
.wcag-badge{font-family:var(--mono);font-size:10.5px;font-weight:700;padding:2px 6px;border-radius:5px;white-space:nowrap}
.wcag-badge.pass{background:var(--ok-bg);color:#86efac}
.wcag-badge.fail{background:var(--err-bg);color:#fca5a5}
.item-card{background:var(--elev);border:1px solid var(--line);border-radius:7px;padding:8px;display:flex;flex-direction:column;gap:6px}
.item-card-head{display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--muted);font-family:var(--mono)}
.health-score{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px;border-radius:10px;background:var(--bg);border:1px solid var(--line)}
.score-num{font-family:var(--mono);font-size:22px;font-weight:700;letter-spacing:-.02em;white-space:nowrap;flex-shrink:0;display:inline-flex;align-items:baseline;gap:2px}
.score-den{font-size:12px;font-weight:500;color:var(--muted)}
.score-num.ok{color:var(--ok)}
.score-num.warn{color:var(--warn)}
.score-num.err{color:var(--err)}
.finding{padding:8px 9px;border-radius:8px;background:var(--bg);border:1px solid var(--line);display:flex;flex-direction:column;gap:3px}
.finding.error{border-color:rgba(239,68,68,.4);background:rgba(239,68,68,.07)}
.finding.warning{border-color:rgba(245,158,11,.35);background:rgba(245,158,11,.06)}
.finding-code{font-family:var(--mono);font-size:10px;font-weight:700;text-transform:uppercase;color:var(--muted)}
.finding.error .finding-code{color:#fca5a5}
.finding.warning .finding-code{color:#fcd34d}
.finding-path{font-family:var(--mono);font-size:10.5px;color:var(--fg-2);word-break:break-all}
.finding-hint{font-size:11px;color:var(--muted)}

/* Stage & Approve Modal */
.modal-backdrop{position:fixed;inset:0;background:rgba(6,7,10,.76);backdrop-filter:blur(6px);display:grid;place-items:center;padding:16px;z-index:100}
.modal-backdrop[hidden]{display:none}
.modal{width:100%;max-width:480px;background:var(--panel);border:1px solid var(--line-s);border-radius:14px;padding:22px;box-shadow:0 32px 96px rgba(0,0,0,.7);display:flex;flex-direction:column;gap:14px;max-height:90dvh;overflow-y:auto}
.modal h2{margin:0;font-size:17px;letter-spacing:-.01em}
.diff-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px;max-height:180px;overflow-y:auto}
.diff-list li{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;background:var(--bg);border:1px solid var(--line);font-family:var(--mono);font-size:11px}
.diff-tag{padding:1px 6px;border-radius:4px;font-size:10px;text-transform:uppercase;font-weight:700}
.diff-tag.added{background:var(--ok-bg);color:#86efac}
.diff-tag.modified{background:var(--accent-bg);color:#c7d2fe}
.diff-tag.deleted{background:var(--err-bg);color:#fca5a5}
.modal-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.modal-status{font-size:12px;color:var(--fg-2);min-height:18px}
.modal-status.err{color:#fca5a5}
.modal-status.ok{color:#86efac}

/* Mobile Responsive Drawer Mode (<= 1024px, incl. 390px) */
.mobile-nav{display:none}
@media (max-width: 1024px){
  .app{grid-template-rows:auto minmax(0,1fr) 48px}
  .topbar{flex-wrap:wrap;padding:7px 10px;gap:6px 8px;min-height:48px}
  .tb-center{order:3;width:100%;justify-content:space-between;gap:6px}
  .tb-right{gap:5px}
  .site-tag,.sync-pill{display:none}
  .workspace{grid-template-columns:minmax(0,1fr)}
  .rail{position:absolute;inset:0;z-index:15;border:0;display:none}
  .workspace[data-pane="left"] .rail.left{display:flex}
  .workspace[data-pane="right"] .rail.right{display:flex}
  .canvas-wrap{padding:12px 10px 10px}
  .mobile-nav{display:grid;grid-template-columns:repeat(3,1fr);background:var(--panel);border-top:1px solid var(--line);padding:5px 8px;gap:6px}
  .mobile-nav button{border:0;background:transparent;color:var(--muted);border-radius:7px;font-size:12px;font-weight:600;min-height:36px}
  .mobile-nav button[aria-pressed="true"]{background:var(--elev);color:var(--fg)}
}
@media (max-width: 560px){
  .tb-right #btn-reset,.zoom-group{display:none}
  .tb-center{justify-content:center}
  .seg{width:100%;display:grid;grid-template-columns:repeat(3,1fr)}
  .seg button{padding:5px 6px;font-size:11px}
  .cta-primary{padding:0 10px;font-size:11.5px}
}
`;
}

function renderStudioClientScript(): string {
  return `
const bootstrapNode = document.getElementById("studio-bootstrap");
const BOOT = bootstrapNode ? JSON.parse(bootstrapNode.textContent || "{}") : {};

const SECTION_VARIANTS = {
  hero: ["split", "editorial", "full-bleed", "centered", "asymmetric"],
  intro: ["split", "editorial-pull", "centered", "offset-grid"],
  services: ["grid-3", "grid-2", "bento", "editorial-list"],
  "proof-band": ["stat-strip", "split-cta", "monumental"],
  reviews: ["cards", "editorial-quote", "masonry"],
  values: ["numbered", "grid", "split-story"],
  logos: ["strip", "grid"],
  faq: ["accordion", "two-column"],
  "cta-band": ["centered", "split", "editorial-banner"],
  contact: ["split-form-map", "stacked"],
  prose: ["article", "legal", "case-study"],
};

const BLOCK_TEMPLATES = [
  {
    type: "hero",
    label: "Hero",
    desc: "Primary header",
    make: () => ({
      type: "hero",
      variant: "split",
      surface: "dark",
      eyebrow: "Featured",
      headline: "Crafted for reliability and lasting value",
      subheadline: "Describe the core outcome you deliver for customers with clear, direct language.",
      primaryCta: { label: "Request an estimate", href: "#contact", style: "primary" },
    }),
  },
  {
    type: "intro",
    label: "Intro",
    desc: "Story & highlights",
    make: () => ({
      type: "intro",
      variant: "split",
      surface: "default",
      eyebrow: "Who we are",
      heading: "Built on honest work and clear communication",
      body: "Share what sets your team apart, how you work, and why customers stay with you year after year.",
      highlights: ["Licensed & insured specialists", "Transparent upfront pricing", "Backed by a workmanship guarantee"],
    }),
  },
  {
    type: "services",
    label: "Services",
    desc: "Cards or bento",
    make: () => ({
      type: "services",
      variant: "grid-3",
      surface: "muted",
      eyebrow: "Services",
      heading: "How we can help",
      lead: "Focused services designed to solve real problems quickly.",
      items: [
        { title: "Core Service", summary: "Detailed overview of your flagship offering and expected turnaround." },
        { title: "Maintenance & Care", summary: "Preventative checkups that keep systems running smoothly." },
        { title: "Priority Support", summary: "Fast response when urgent work cannot wait." },
      ],
    }),
  },
  {
    type: "proof-band",
    label: "Proof Band",
    desc: "Credentials & stats",
    make: () => ({
      type: "proof-band",
      variant: "stat-strip",
      surface: "dark",
      heading: "Proven track record",
      stats: [
        { value: "15+", label: "Years serving local clients" },
        { value: "4.9★", label: "Average customer rating" },
        { value: "100%", label: "Satisfaction guarantee" },
      ],
    }),
  },
  {
    type: "reviews",
    label: "Reviews",
    desc: "Client testimonials",
    make: () => ({
      type: "reviews",
      variant: "cards",
      surface: "default",
      eyebrow: "Reviews",
      heading: "What clients say",
      items: [
        {
          quote: "Prompt, thorough, and completely transparent from estimate to final walkthrough.",
          author: "Alex Morgan",
          role: "Homeowner",
          rating: 5,
        },
      ],
    }),
  },
  {
    type: "values",
    label: "Values",
    desc: "Numbered pillars",
    make: () => ({
      type: "values",
      variant: "numbered",
      surface: "muted",
      heading: "Our standards",
      items: [
        { number: "01", title: "Clarity first", description: "Written scopes and clear timelines before work begins." },
        { number: "02", title: "Built to last", description: "Quality materials and clean execution on every job." },
      ],
    }),
  },
  {
    type: "logos",
    label: "Logos",
    desc: "Partners & badges",
    make: () => ({
      type: "logos",
      variant: "strip",
      surface: "default",
      heading: "Trusted certifications & partners",
      items: [
        { name: "Licensed & Bonded", caption: "Verified" },
        { name: "5-Year Warranty", caption: "Workmanship" },
      ],
    }),
  },
  {
    type: "faq",
    label: "FAQ",
    desc: "Q&A accordion",
    make: () => ({
      type: "faq",
      variant: "accordion",
      surface: "default",
      heading: "Frequently asked questions",
      items: [
        {
          question: "How quickly can you schedule a visit?",
          answer: "Most estimates are scheduled within 24–48 hours, with same-day slots for urgent requests.",
        },
      ],
    }),
  },
  {
    type: "cta-band",
    label: "CTA Band",
    desc: "Conversion banner",
    make: () => ({
      type: "cta-band",
      variant: "split",
      surface: "primary",
      heading: "Ready to get started?",
      body: "Reach out today for a straightforward quote with no surprises.",
      primaryCta: { label: "Schedule a consultation", href: "#contact", style: "secondary" },
    }),
  },
  {
    type: "contact",
    label: "Contact",
    desc: "Lead capture form",
    make: () => ({
      type: "contact",
      id: "contact",
      variant: "split-form-map",
      surface: "default",
      heading: "Request a quote",
      lead: "Tell us about your project and we will follow up promptly.",
      showHours: true,
      showServiceAreas: true,
      showMap: true,
      submitLabel: "Send message",
    }),
  },
  {
    type: "prose",
    label: "Prose",
    desc: "Long-form markdown",
    make: () => ({
      type: "prose",
      variant: "article",
      surface: "default",
      heading: "Editorial section",
      markdown: "Write detailed notes, guides, or policy text using **Markdown** formatting.",
    }),
  },
];

const CORE_COLORS = [
  { key: "background", label: "Canvas Background" },
  { key: "foreground", label: "Body Ink" },
  { key: "primary", label: "Brand Primary" },
  { key: "accent", label: "Accent Colour" },
  { key: "darkBackground", label: "Dark Band Bg" },
  { key: "darkForeground", label: "Dark Band Ink" },
];

const state = {
  baseRelease: 0,
  liveFiles: {},
  files: {},
  inspection: null,
  media: [],
  activeRoute: "/",
  selectedSection: 0,
  viewport: typeof window !== "undefined" && window.innerWidth <= 768 ? "mobile" : "desktop",
  zoom: "fit",
  previewRev: 1,
  undoStack: [],
  redoStack: [],
  saveTimer: null,
  saving: false,
  stagedPlan: BOOT.planId ? { planId: BOOT.planId, reviewUrl: "/review/" + BOOT.planId } : null,
  paletteOpen: false,
  leftCollapsed: false,
  rightCollapsed: false,
  pendingMediaItemIndex: null,
  savedScrollY: {},
  lastRenderedRoute: "/",
  pendingScrollToSection: false,
};

function resolveMediaPreviewSrc(ref, width = 640) {
  if (typeof ref !== "string") return "";
  const trimmed = ref.trim();
  const match = /^image:([0-9a-f]{64})$/i.exec(trimmed);
  if (match) return "/api/studio/media/" + match[1] + "/" + width + ".webp";
  if (trimmed.startsWith("/") || trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return "";
}

// --- OKLCH <-> sRGB helpers for colour controls ---
function clamp01(v) { return v <= 0 ? 0 : v >= 1 ? 1 : v; }
function linToSrgb(x) { const v = clamp01(x); return v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055; }
function srgbToLin(x) { const v = clamp01(x); return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
function oklchToHex(l, c, h) {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const lp = l + 0.3963377774 * a + 0.2158037573 * b;
  const mp = l - 0.1055613458 * a - 0.0638541728 * b;
  const sp = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = lp * lp * lp, m3 = mp * mp * mp, s3 = sp * sp * sp;
  const r = Math.round(clamp01(linToSrgb(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3)) * 255);
  const g = Math.round(clamp01(linToSrgb(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3)) * 255);
  const bl = Math.round(clamp01(linToSrgb(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3)) * 255);
  return "#" + [r, g, bl].map((n) => n.toString(16).padStart(2, "0")).join("");
}
function parseToOklch(raw) {
  if (typeof raw !== "string") return { l: 0.5, c: 0.1, h: 250 };
  const t = raw.trim();
  const m = t.match(/^oklch\\(\\s*([0-9.]+)(%?)\\s+([0-9.]+)\\s+([0-9.]+)/i);
  if (m) {
    const l = m[2] === "%" ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
    return { l: clamp01(l), c: Math.max(0, parseFloat(m[3])), h: ((parseFloat(m[4]) % 360) + 360) % 360 };
  }
  const hx = t.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hx) {
    const d = hx[1].length === 3 ? hx[1].split("").map((x) => x + x).join("") : hx[1];
    const r = srgbToLin(parseInt(d.slice(0, 2), 16) / 255);
    const g = srgbToLin(parseInt(d.slice(2, 4), 16) / 255);
    const b = srgbToLin(parseInt(d.slice(4, 6), 16) / 255);
    const lp = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const mp = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const sp = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = clamp01(0.2104542553 * lp + 0.793617785 * mp - 0.0040720468 * sp);
    const A = 1.9779984951 * lp - 2.428592205 * mp + 0.4505937099 * sp;
    const B = 0.0259040371 * lp + 0.7827717662 * mp - 0.808675766 * sp;
    const C = Math.hypot(A, B);
    const H = C < 1e-5 ? 0 : (((Math.atan2(B, A) * 180) / Math.PI) + 360) % 360;
    return { l: L, c: C, h: H };
  }
  return { l: 0.5, c: 0.1, h: 250 };
}
function fmtOklch(l, c, h) {
  return "oklch(" + Number(clamp01(l).toFixed(3)) + " " + Number(Math.max(0, c).toFixed(3)) + " " + Math.round(((h % 360) + 360) % 360) + ")";
}

// --- JSON & Path Helpers ---
function routeToFile(route) {
  if (route === "/" || route === "") return "content/pages/home.json";
  return "content/pages/" + route.replace(/^\\/+|\\/+$/g, "") + ".json";
}
function fileToRoute(path) {
  const rel = path.slice("content/pages/".length, -".json".length);
  return rel === "home" ? "/" : "/" + rel;
}
function listPageEntries() {
  return Object.keys(state.files)
    .filter((p) => p.startsWith("content/pages/") && p.endsWith(".json"))
    .sort((a, b) => (a === "content/pages/home.json" ? -1 : b === "content/pages/home.json" ? 1 : a.localeCompare(b)))
    .map((path) => {
      let doc = null;
      try { doc = JSON.parse(state.files[path]); } catch { doc = null; }
      return { path, route: fileToRoute(path), doc };
    });
}
function activePageDoc() {
  const path = routeToFile(state.activeRoute);
  const raw = state.files[path];
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function themeDoc() {
  const raw = state.files["content/theme.json"];
  if (!raw) return { schemaVersion: 1, kit: "craft-trades", colors: {}, typography: {}, layout: {} };
  try { return JSON.parse(raw); } catch { return { schemaVersion: 1, kit: "craft-trades", colors: {}, typography: {}, layout: {} }; }
}
function navDoc() {
  const raw = state.files["content/nav.json"];
  if (!raw) return { schemaVersion: 1, header: [], footerColumns: [] };
  try { return JSON.parse(raw); } catch { return { schemaVersion: 1, header: [], footerColumns: [] }; }
}
function setNestedField(obj, fieldPath, value) {
  const tokens = [];
  fieldPath.replace(/([^.\\[\\]]+)|\\[(\\d+)\\]/g, (_m, key, idx) => {
    tokens.push(idx !== undefined ? Number(idx) : key);
    return "";
  });
  let cur = obj;
  for (let i = 0; i < tokens.length - 1; i++) {
    const k = tokens[i];
    if (cur[k] === undefined || cur[k] === null) {
      cur[k] = typeof tokens[i + 1] === "number" ? [] : {};
    }
    cur = cur[k];
  }
  const last = tokens[tokens.length - 1];
  if (last !== undefined) {
    if (value === "" && (last === "eyebrow" || last === "lead" || last === "subtext" || last === "subtitle" || last === "announcement" || last === "ratingSummary")) {
      delete cur[last];
    } else {
      cur[last] = value;
    }
  }
}

function pushUndoSnapshot() {
  state.undoStack.push(JSON.stringify(state.files));
  if (state.undoStack.length > 50) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  const u = document.getElementById("btn-undo");
  const r = document.getElementById("btn-redo");
  if (u) u.disabled = state.undoStack.length === 0;
  if (r) r.disabled = state.redoStack.length === 0;
}

function mutateFile(path, nextObj, opts = {}) {
  if (!opts.skipUndo) pushUndoSnapshot();
  state.files[path] = JSON.stringify(nextObj, null, 2) + "\\n";
  scheduleSave(opts.reloadCanvas !== false);
  renderAllPanels({ skipCanvas: opts.reloadCanvas === false });
}

function scheduleSave(reloadCanvas) {
  state.saving = true;
  renderSyncPill();
  if (state.saveTimer) clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    state.saveTimer = null;
    try {
      const res = await fetch("/api/studio/draft", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseRelease: state.baseRelease, files: state.files }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.inspection) {
        state.inspection = json.inspection;
      }
      state.saving = false;
      renderSyncPill();
      renderWcagBadges();
      renderHealthPanel();
      if (reloadCanvas) {
        state.previewRev += 1;
        reloadArtboards();
      }
    } catch {
      state.saving = false;
      renderSyncPill();
    }
  }, 280);
}

// --- API Helpers ---
async function apiJson(path, init) {
  const res = await fetch(path, init);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(json.message || "Request failed"), {
      code: json.refused || "ERROR",
      status: res.status,
      details: json,
    });
  }
  return json;
}

// --- Render Sync Pill ---
function renderSyncPill() {
  const pill = document.getElementById("sync-pill");
  const label = document.getElementById("sync-label");
  if (!pill || !label) return;
  const insp = state.inspection;
  const contrastFails = insp && Array.isArray(insp.checks) ? insp.checks.filter((c) => !c.pass).length : 0;
  const changed = insp ? insp.changedCount : 0;

  if (state.saving) {
    pill.dataset.tone = "saving";
    label.textContent = "Saving draft…";
    return;
  }
  if (insp && !insp.valid) {
    pill.dataset.tone = "err";
    label.textContent = contrastFails > 0 ? "Contrast warning" : "Validation error";
    return;
  }
  if (contrastFails > 0) {
    pill.dataset.tone = "warn";
    label.textContent = "Contrast warning";
    return;
  }
  if (changed > 0) {
    pill.dataset.tone = "dirty";
    label.textContent = "Draft saved · " + changed + (changed === 1 ? " change" : " changes");
    return;
  }
  pill.dataset.tone = "ok";
  label.textContent = "Synced with live";
}

// --- Artboard Canvas & Direct Manipulation ---
function previewSrcForRoute(route) {
  const normalized = route === "/" ? "/" : route;
  return "/api/studio/preview" + normalized + "?rev=" + state.previewRev;
}

function computeLayoutMetrics() {
  const wrap = document.getElementById("canvas-viewport");
  const availW = wrap ? Math.max(240, wrap.clientWidth - 36) : 960;
  const availH = wrap ? Math.max(360, wrap.clientHeight - 58) : 760;

  if (state.viewport === "desktop") {
    const scale = state.zoom === "fit" ? Math.max(0.28, Math.min(1, availW / 1442)) : Number(state.zoom);
    const frameH = Math.max(520, Math.round((availH / scale) - 34));
    return { scale, w: 1442, h: frameH + 34, desktopH: frameH, mobileH: 844 };
  }
  if (state.viewport === "mobile") {
    const scale = state.zoom === "fit" ? Math.max(0.28, Math.min(1, availW / 398, availH / 886)) : Number(state.zoom);
    const frameH = Math.max(560, Math.round((availH / scale) - 40));
    return { scale, w: 398, h: frameH + 40, desktopH: 760, mobileH: frameH };
  }
  const totalW = 1442 + 398 + 28;
  const scale = state.zoom === "fit" ? Math.max(0.22, Math.min(1, availW / totalW)) : Number(state.zoom);
  const frameH = Math.max(520, Math.round((availH / scale) - 34));
  return { scale, w: totalW, h: frameH + 34, desktopH: frameH, mobileH: Math.max(560, frameH - 6) };
}

function computeFitScale() {
  return computeLayoutMetrics().scale;
}

function applyZoom() {
  const stage = document.getElementById("artboard-stage");
  const sizer = document.getElementById("artboard-sizer");
  if (!stage) return;
  const m = computeLayoutMetrics();
  const desktopFrame = stage.querySelector(".artboard.desktop iframe");
  if (desktopFrame) {
    desktopFrame.style.height = m.desktopH + "px";
    const dimEl = stage.querySelector(".artboard.desktop .ab-dim");
    if (dimEl) dimEl.textContent = "1440 × " + m.desktopH;
  }
  const mobileFrame = stage.querySelector(".artboard.mobile iframe");
  if (mobileFrame) {
    mobileFrame.style.height = m.mobileH + "px";
    const dimEl = stage.querySelector(".artboard.mobile .ab-dim");
    if (dimEl) dimEl.textContent = "390 × " + m.mobileH;
  }
  if (sizer) {
    sizer.style.width = Math.round(m.w * m.scale) + "px";
    sizer.style.height = Math.round(m.h * m.scale) + "px";
  }
  stage.style.transform = "scale(" + m.scale.toFixed(3) + ")";
}

function syncArtboardRouteSelects() {
  const pages = listPageEntries();
  document.querySelectorAll("#artboard-stage select.ab-url").forEach((sel) => {
    sel.innerHTML = "";
    pages.forEach((entry) => {
      const opt = document.createElement("option");
      opt.value = entry.route;
      opt.textContent = entry.route;
      if (entry.route === state.activeRoute) opt.selected = true;
      sel.appendChild(opt);
    });
  });
}

function scrollArtboardsToSection(idx, behavior) {
  document.querySelectorAll("#artboard-stage iframe").forEach((iframe) => {
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const sec = doc.querySelector('[data-cms-section-index="' + idx + '"]');
      if (sec) sec.scrollIntoView({ behavior: behavior || "smooth", block: "nearest" });
    } catch {
      // Cross-origin frame safeguard
    }
  });
}

function mirrorFieldToArtboards(sectionIdx, fieldKey, value) {
  document.querySelectorAll("#artboard-stage iframe").forEach((iframe) => {
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const el = doc.querySelector('[data-cms-section-index="' + sectionIdx + '"] [data-cms-field="' + fieldKey + '"]');
      if (el && el.tagName !== "IMG") {
        el.textContent = value;
      }
    } catch {
      // Cross-origin frame safeguard
    }
  });
}

function switchStudioRoute(route) {
  if (!route || route === state.activeRoute) return;
  state.activeRoute = route;
  state.selectedSection = 0;
  state.savedScrollY = {};
  state.pendingScrollToSection = false;
  renderAllPanels();
  reloadArtboards();
}

function buildArtboards() {
  const stage = document.getElementById("artboard-stage");
  if (!stage) return;
  stage.innerHTML = "";
  const specs =
    state.viewport === "desktop"
      ? [{ kind: "desktop", label: "Desktop", dim: "1440 × 900" }]
      : state.viewport === "mobile"
        ? [{ kind: "mobile", label: "Mobile", dim: "390 × 844" }]
        : [
            { kind: "desktop", label: "Desktop", dim: "1440 × 900" },
            { kind: "mobile", label: "Mobile", dim: "390 × 844" },
          ];

  specs.forEach((spec, frameIdx) => {
    const frame = document.createElement("div");
    frame.className = "artboard " + spec.kind;
    const bar = document.createElement("div");
    bar.className = "artboard-bar";
    bar.innerHTML = '<div class="dots"><i></i><i></i><i></i></div><select class="ab-url" aria-label="Switch route"></select><span class="ab-dim">' + spec.dim + "</span>";
    const urlSel = bar.querySelector("select.ab-url");
    if (urlSel) {
      urlSel.addEventListener("change", () => switchStudioRoute(urlSel.value));
    }
    const iframe = document.createElement("iframe");
    iframe.dataset.frameIdx = String(frameIdx);
    iframe.title = spec.label + " preview of " + state.activeRoute;
    iframe.src = previewSrcForRoute(state.activeRoute);
    iframe.addEventListener("load", () => attachArtboardOverlay(iframe));
    frame.appendChild(bar);
    frame.appendChild(iframe);
    stage.appendChild(frame);
  });
  state.lastRenderedRoute = state.activeRoute;
  syncArtboardRouteSelects();
  applyZoom();
}

function reloadArtboards() {
  const iframes = document.querySelectorAll("#artboard-stage iframe");
  if (iframes.length === 0) {
    buildArtboards();
    return;
  }
  const sameRoute = state.lastRenderedRoute === state.activeRoute;
  if (sameRoute) {
    iframes.forEach((iframe) => {
      try {
        const key = iframe.dataset.frameIdx || "0";
        state.savedScrollY[key] = iframe.contentWindow ? iframe.contentWindow.scrollY : 0;
      } catch {
        // Ignore
      }
    });
  } else {
    state.savedScrollY = {};
    state.lastRenderedRoute = state.activeRoute;
  }
  const src = previewSrcForRoute(state.activeRoute);
  syncArtboardRouteSelects();
  iframes.forEach((iframe) => {
    iframe.src = src;
  });
}

function syncArtboardSelectionHighlight() {
  document.querySelectorAll("#artboard-stage iframe").forEach((iframe) => {
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      doc.querySelectorAll("[data-cms-section-index]").forEach((sec) => {
        const idx = Number(sec.getAttribute("data-cms-section-index"));
        sec.toggleAttribute("data-studio-selected", idx === state.selectedSection);
      });
    } catch {
      // Cross-origin frame safeguard
    }
  });
}

function attachArtboardOverlay(iframe) {
  let doc;
  try {
    doc = iframe.contentDocument;
  } catch {
    return;
  }
  if (!doc || !doc.head) return;

  if (!doc.querySelector("style[data-studio-overlay]")) {
    const style = doc.createElement("style");
    style.setAttribute("data-studio-overlay", "1");
    style.textContent = [
      "[data-cms-section-index]{position:relative;transition:outline-color .12s}",
      "[data-cms-section-index]:hover{outline:2px dashed #818cf8;outline-offset:-2px}",
      "[data-cms-section-index][data-studio-selected]{outline:2px solid #6366f1;outline-offset:-2px}",
      "[data-cms-section-index]:hover::before,[data-cms-section-index][data-studio-selected]::before{content:attr(data-studio-pill);position:absolute;top:8px;left:8px;z-index:9999;background:#6366f1;color:#fff;font:600 11px/1 ui-monospace,Menlo,monospace;padding:4px 8px;border-radius:5px;pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,.35)}",
      "[data-cms-field][contenteditable='true']{outline:2px solid #f59e0b;outline-offset:3px;border-radius:4px;cursor:text}",
    ].join("");
    doc.head.appendChild(style);
  }

  doc.querySelectorAll("a").forEach((anchor) => {
    anchor.addEventListener("click", (ev) => {
      ev.preventDefault();
      if (ev.metaKey || ev.ctrlKey) {
        const href = anchor.getAttribute("href") || "";
        if (href.startsWith("/") && !href.startsWith("//")) {
          const clean = href.split(/[?#]/)[0] || "/";
          if (listPageEntries().some((p) => p.route === clean)) {
            switchStudioRoute(clean);
          }
        }
      }
    });
  });

  // Restore scroll position or scroll newly inserted/selected section into view
  const frameKey = iframe.dataset.frameIdx || "0";
  if (state.pendingScrollToSection) {
    const targetSec = doc.querySelector('[data-cms-section-index="' + state.selectedSection + '"]');
    if (targetSec) targetSec.scrollIntoView({ behavior: "instant", block: "center" });
    state.pendingScrollToSection = false;
  } else if (typeof state.savedScrollY[frameKey] === "number" && state.savedScrollY[frameKey] > 0) {
    iframe.contentWindow?.scrollTo(0, state.savedScrollY[frameKey]);
  }

  doc.querySelectorAll("[data-cms-section-index]").forEach((sec) => {
    const idx = Number(sec.getAttribute("data-cms-section-index"));
    const type = sec.getAttribute("data-cms-section-type") || "section";
    const variant = sec.getAttribute("data-variant") || "default";
    const surface = sec.getAttribute("data-surface") || "default";
    sec.setAttribute("data-studio-pill", type + " · " + variant + " · " + surface);
    if (idx === state.selectedSection) sec.setAttribute("data-studio-selected", "");

    sec.addEventListener("click", () => {
      if (state.selectedSection !== idx) {
        state.selectedSection = idx;
        renderLayersPanel();
        renderBlockInspector();
        syncArtboardSelectionHighlight();
      }
    });

    sec.querySelectorAll("[data-cms-field]").forEach((el) => {
      if (el.tagName === "IMG") return;
      const fieldPath = el.getAttribute("data-cms-field");
      if (!fieldPath) return;

      const startInlineEdit = (ev) => {
        ev.stopPropagation();
        if (state.selectedSection !== idx) {
          state.selectedSection = idx;
          renderLayersPanel();
          renderBlockInspector();
          syncArtboardSelectionHighlight();
        }
        el.setAttribute("contenteditable", "true");
        el.focus();
      };

      el.addEventListener("dblclick", startInlineEdit);
      el.addEventListener("click", (ev) => {
        if (state.selectedSection === idx) startInlineEdit(ev);
      });

      el.addEventListener("blur", () => {
        el.removeAttribute("contenteditable");
        const page = activePageDoc();
        if (!page || !Array.isArray(page.sections) || !page.sections[idx]) return;
        let text = (el.textContent || "").trim();
        if (fieldPath.endsWith(".quote")) {
          text = text.replace(/^[“"]+|[”"]+$/g, "").trim();
        }
        if (text.length === 0) return;
        setNestedField(page.sections[idx], fieldPath, text);
        mutateFile(routeToFile(state.activeRoute), page, { reloadCanvas: false });
      });

      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey) {
          ev.preventDefault();
          el.blur();
        }
        if (ev.key === "Escape") {
          el.removeAttribute("contenteditable");
          el.blur();
        }
      });
    });
  });
}

// --- Left Rail: Layers ---
function sectionPreviewTitle(sec) {
  return sec.headline || sec.heading || sec.type || "Untitled block";
}

function renderLayersPanel() {
  const container = document.getElementById("layers-list");
  const routeBadge = document.getElementById("layers-route-badge");
  const paletteWrap = document.getElementById("block-palette");
  if (!container) return;

  const page = activePageDoc();
  if (routeBadge) routeBadge.textContent = state.activeRoute;
  container.innerHTML = "";

  if (!page || !Array.isArray(page.sections)) {
    container.innerHTML = '<div class="box">No structured sections on this route yet.</div>';
  } else {
    if (state.selectedSection >= page.sections.length) {
      state.selectedSection = Math.max(0, page.sections.length - 1);
    }

    page.sections.forEach((sec, idx) => {
      const row = document.createElement("div");
      row.className = "layer-item" + (idx === state.selectedSection ? " selected" : "");
      row.draggable = true;
      row.dataset.index = String(idx);

      row.addEventListener("dragstart", (ev) => {
        ev.dataTransfer?.setData("text/plain", String(idx));
      });
      row.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        row.classList.add("drag-over");
      });
      row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
      row.addEventListener("drop", (ev) => {
        ev.preventDefault();
        row.classList.remove("drag-over");
        const from = Number(ev.dataTransfer?.getData("text/plain"));
        if (Number.isInteger(from) && from !== idx) reorderSection(from, idx);
      });

      const grip = document.createElement("span");
      grip.className = "drag-grip";
      grip.textContent = "⠿";

      const dot = document.createElement("span");
      dot.className = "surf-dot";
      dot.dataset.s = sec.surface || "default";

      const meta = document.createElement("div");
      meta.className = "layer-meta";
      const head = document.createElement("div");
      head.className = "layer-head";
      head.textContent = sectionPreviewTitle(sec);
      const sub = document.createElement("div");
      sub.className = "layer-sub";
      sub.textContent = sec.type + (sec.variant ? " · " + sec.variant : "");
      meta.appendChild(head);
      meta.appendChild(sub);

      const acts = document.createElement("div");
      acts.className = "layer-acts";

      const mkBtn = (txt, title, cls, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "mini-btn" + (cls ? " " + cls : "");
        b.title = title;
        b.textContent = txt;
        b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
        return b;
      };

      acts.appendChild(mkBtn("↑", "Move up", "", () => idx > 0 && reorderSection(idx, idx - 1)));
      acts.appendChild(mkBtn("↓", "Move down", "", () => idx < page.sections.length - 1 && reorderSection(idx, idx + 1)));
      acts.appendChild(mkBtn("⧉", "Duplicate block", "", () => duplicateSection(idx)));
      if (page.sections.length > 1) {
        acts.appendChild(mkBtn("×", "Delete block", "danger", () => deleteSection(idx)));
      }

      row.append(grip, dot, meta, acts);
      row.addEventListener("click", () => {
        state.selectedSection = idx;
        renderLayersPanel();
        renderBlockInspector();
        syncArtboardSelectionHighlight();
        scrollArtboardsToSection(idx, "smooth");
      });
      container.appendChild(row);
    });
  }

  if (paletteWrap) {
    paletteWrap.hidden = !state.paletteOpen;
    if (paletteWrap.childElementCount === 0) {
      BLOCK_TEMPLATES.forEach((tpl) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "palette-card";
        btn.dataset.blockType = tpl.type;
        const st = document.createElement("strong");
        st.textContent = tpl.label;
        const sp = document.createElement("span");
        sp.textContent = tpl.type;
        btn.append(st, sp);
        btn.addEventListener("click", () => addBlock(tpl));
        paletteWrap.appendChild(btn);
      });
    }
  }
}

function reorderSection(from, to) {
  const page = activePageDoc();
  if (!page || !Array.isArray(page.sections)) return;
  const [moved] = page.sections.splice(from, 1);
  if (!moved) return;
  page.sections.splice(to, 0, moved);
  state.selectedSection = to;
  state.pendingScrollToSection = true;
  mutateFile(routeToFile(state.activeRoute), page);
}

function duplicateSection(idx) {
  const page = activePageDoc();
  if (!page || !Array.isArray(page.sections) || !page.sections[idx]) return;
  const copy = JSON.parse(JSON.stringify(page.sections[idx]));
  delete copy.id;
  page.sections.splice(idx + 1, 0, copy);
  state.selectedSection = idx + 1;
  state.pendingScrollToSection = true;
  mutateFile(routeToFile(state.activeRoute), page);
}

function deleteSection(idx) {
  const page = activePageDoc();
  if (!page || !Array.isArray(page.sections) || page.sections.length <= 1) return;
  page.sections.splice(idx, 1);
  state.selectedSection = Math.max(0, Math.min(idx, page.sections.length - 1));
  mutateFile(routeToFile(state.activeRoute), page);
}

function addBlock(tpl) {
  const page = activePageDoc();
  if (!page || !Array.isArray(page.sections)) return;
  const nextBlock = tpl.make();
  const insertAt = Math.min(state.selectedSection + 1, page.sections.length);
  page.sections.splice(insertAt, 0, nextBlock);
  state.selectedSection = insertAt;
  state.paletteOpen = false;
  state.pendingScrollToSection = true;
  mutateFile(routeToFile(state.activeRoute), page);
}

// --- Left Rail: Pages & Nav ---
function renderPagesPanel() {
  const list = document.getElementById("pages-list");
  const navWrap = document.getElementById("nav-editor");
  if (!list) return;
  list.innerHTML = "";

  listPageEntries().forEach((entry) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "page-row" + (entry.route === state.activeRoute ? " active" : "");
    const left = document.createElement("div");
    left.style.minWidth = "0";
    const p = document.createElement("div");
    p.className = "page-path";
    p.textContent = entry.route;
    const t = document.createElement("div");
    t.className = "page-title";
    t.textContent = (entry.doc && entry.doc.title) || entry.path;
    left.append(p, t);
    const count = document.createElement("span");
    count.className = "badge-mini";
    count.textContent = String((entry.doc && Array.isArray(entry.doc.sections) && entry.doc.sections.length) || 0);
    btn.append(left, count);
    btn.addEventListener("click", () => {
      state.activeRoute = entry.route;
      state.selectedSection = 0;
      renderAllPanels();
      reloadArtboards();
    });
    list.appendChild(btn);
  });

  if (navWrap) {
    navWrap.innerHTML = "";
    const nav = navDoc();
    (nav.header || []).forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = "item-card";
      const h = document.createElement("div");
      h.className = "item-card-head";
      h.innerHTML = "<span>Link " + (idx + 1) + "</span>";
      const del = document.createElement("button");
      del.type = "button";
      del.className = "mini-btn danger";
      del.textContent = "×";
      del.addEventListener("click", () => {
        nav.header.splice(idx, 1);
        mutateFile("content/nav.json", nav);
      });
      h.appendChild(del);

      const grid = document.createElement("div");
      grid.className = "row-2";
      const lbl = document.createElement("input");
      lbl.className = "input";
      lbl.value = item.label || "";
      lbl.placeholder = "Label";
      lbl.addEventListener("change", () => {
        if (!lbl.value.trim()) return;
        nav.header[idx].label = lbl.value.trim();
        mutateFile("content/nav.json", nav);
      });
      const href = document.createElement("input");
      href.className = "input";
      href.value = item.href || "/";
      href.placeholder = "/about";
      href.addEventListener("change", () => {
        if (!href.value.trim()) return;
        nav.header[idx].href = href.value.trim();
        mutateFile("content/nav.json", nav);
      });
      grid.append(lbl, href);
      row.append(h, grid);
      navWrap.appendChild(row);
    });

    const addNavBtn = document.createElement("button");
    addNavBtn.type = "button";
    addNavBtn.className = "btn-soft";
    addNavBtn.textContent = "+ Add header link";
    addNavBtn.addEventListener("click", () => {
      nav.header = nav.header || [];
      nav.header.push({ label: "Home", href: "/" });
      mutateFile("content/nav.json", nav);
    });
    navWrap.appendChild(addNavBtn);

    const ctaCard = document.createElement("div");
    ctaCard.className = "item-card";
    ctaCard.innerHTML = '<div class="item-card-head"><span>Header CTA</span></div>';
    const ctaGrid = document.createElement("div");
    ctaGrid.className = "row-2";
    const ctaLbl = document.createElement("input");
    ctaLbl.className = "input";
    ctaLbl.placeholder = "Call (555) 0100";
    ctaLbl.value = (nav.headerCta && nav.headerCta.label) || "";
    const ctaHref = document.createElement("input");
    ctaHref.className = "input";
    ctaHref.placeholder = "tel:+15550100";
    ctaHref.value = (nav.headerCta && nav.headerCta.href) || "";
    const saveHeaderCta = () => {
      const l = ctaLbl.value.trim();
      const h = ctaHref.value.trim();
      if (!l && !h) {
        delete nav.headerCta;
        mutateFile("content/nav.json", nav);
        return;
      }
      if (l && h) {
        nav.headerCta = { ...(nav.headerCta || { style: "phone" }), label: l, href: h };
        mutateFile("content/nav.json", nav);
      }
    };
    ctaLbl.addEventListener("change", saveHeaderCta);
    ctaHref.addEventListener("change", saveHeaderCta);
    ctaGrid.append(ctaLbl, ctaHref);
    ctaCard.appendChild(ctaGrid);
    navWrap.appendChild(ctaCard);
  }
}

// --- Left Rail: Media ---
function syncSidebarStates() {
  const ws = document.getElementById("workspace");
  if (ws) {
    ws.dataset.leftCollapsed = String(state.leftCollapsed);
    ws.dataset.rightCollapsed = String(state.rightCollapsed);
  }
  const leftBtn = document.getElementById("btn-toggle-left");
  const rightBtn = document.getElementById("btn-toggle-right");
  if (leftBtn) leftBtn.setAttribute("aria-pressed", String(state.leftCollapsed));
  if (rightBtn) rightBtn.setAttribute("aria-pressed", String(state.rightCollapsed));
  setTimeout(applyZoom, 200);
}

function openMediaPicker(itemIndex) {
  state.pendingMediaItemIndex = typeof itemIndex === "number" ? itemIndex : null;
  if (state.leftCollapsed) {
    state.leftCollapsed = false;
    syncSidebarStates();
  }
  const ws = document.getElementById("workspace");
  if (ws && window.innerWidth <= 1024) {
    ws.dataset.pane = "left";
    document.querySelectorAll("[data-mobile-pane]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.getAttribute("data-mobile-pane") === "left")),
    );
  }
  const mediaTab = document.querySelector('[aria-controls="panel-media"]');
  if (mediaTab instanceof HTMLElement) mediaTab.click();
  renderMediaPanel();
}

function renderMediaPanel() {
  const grid = document.getElementById("media-grid");
  const banner = document.getElementById("media-target-banner");
  if (!grid) return;

  if (banner) {
    const page = activePageDoc();
    const sec = page && Array.isArray(page.sections) ? page.sections[state.selectedSection] : null;
    if (sec && (sec.type === "hero" || sec.type === "intro" || sec.type === "values" || sec.type === "services" || sec.type === "logos")) {
      const targetName =
        typeof state.pendingMediaItemIndex === "number" && Array.isArray(sec.items) && sec.items[state.pendingMediaItemIndex]
          ? sec.type + " · " + (sec.items[state.pendingMediaItemIndex].title || sec.items[state.pendingMediaItemIndex].name || "Item " + (state.pendingMediaItemIndex + 1))
          : "Block #" + (state.selectedSection + 1) + " · " + sec.type;
      banner.hidden = false;
      banner.innerHTML = "";
      const txt = document.createElement("span");
      txt.textContent = "Target: " + targetName;
      banner.appendChild(txt);
      if (typeof state.pendingMediaItemIndex === "number") {
        const clr = document.createElement("button");
        clr.type = "button";
        clr.className = "mini-btn";
        clr.title = "Clear item target";
        clr.textContent = "×";
        clr.addEventListener("click", () => {
          state.pendingMediaItemIndex = null;
          renderMediaPanel();
        });
        banner.appendChild(clr);
      }
    } else {
      banner.hidden = true;
    }
  }

  grid.innerHTML = "";
  if (!Array.isArray(state.media) || state.media.length === 0) {
    grid.innerHTML = '<div class="box" style="grid-column:1/-1;color:var(--muted)">No uploaded photos yet. Drop an image above to upload to R2.</div>';
    return;
  }
  state.media.forEach((asset) => {
    const card = document.createElement("div");
    card.className = "media-card";
    const img = document.createElement("img");
    img.className = "media-thumb";
    img.src = "/api/studio/media/" + asset.hash + "/320.webp";
    img.alt = asset.alt || "Uploaded media";
    img.loading = "lazy";
    const info = document.createElement("div");
    info.className = "media-info";
    const dim = document.createElement("div");
    dim.className = "media-dim";
    dim.textContent = (asset.width || 0) + "×" + (asset.height || 0);
    const alt = document.createElement("div");
    alt.className = "media-alt";
    alt.textContent = asset.alt || "No alt text";
    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "btn-soft accent";
    useBtn.textContent = "Use in block";
    useBtn.addEventListener("click", () => applyMediaToSelectedBlock(asset));
    info.append(dim, alt, useBtn);
    card.append(img, info);
    grid.appendChild(card);
  });
}

function applyMediaToSelectedBlock(asset) {
  const page = activePageDoc();
  if (!page || !Array.isArray(page.sections)) return;
  const sec = page.sections[state.selectedSection];
  if (!sec) return;
  const mediaRef = {
    image: "image:" + asset.hash,
    alt: asset.alt || "Site photography",
    width: asset.width || 1200,
    height: asset.height || 800,
  };
  if (sec.type === "hero" || sec.type === "intro" || sec.type === "values") {
    sec.media = mediaRef;
    state.pendingMediaItemIndex = null;
    mutateFile(routeToFile(state.activeRoute), page);
  } else if ((sec.type === "services" || sec.type === "logos") && Array.isArray(sec.items)) {
    const idx = typeof state.pendingMediaItemIndex === "number" && sec.items[state.pendingMediaItemIndex] ? state.pendingMediaItemIndex : 0;
    if (sec.items[idx]) {
      sec.items[idx].media = mediaRef;
      state.pendingMediaItemIndex = null;
      mutateFile(routeToFile(state.activeRoute), page);
    }
  }
}

// --- Right Rail: Block Inspector ---
function makeField(labelText, control) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const lbl = document.createElement("label");
  lbl.textContent = labelText;
  wrap.append(lbl, control);
  return wrap;
}

function renderBlockInspector() {
  const root = document.getElementById("block-inspector");
  if (!root) return;
  root.innerHTML = "";

  const page = activePageDoc();
  if (!page || !Array.isArray(page.sections) || !page.sections[state.selectedSection]) {
    root.innerHTML = '<div class="box" style="color:var(--muted)">Select a block on the canvas or in Layers to inspect its properties.</div>';
    return;
  }

  const idx = state.selectedSection;
  const sec = page.sections[idx];
  const commit = (opts) => mutateFile(routeToFile(state.activeRoute), page, opts);

  // Header summary
  const topBox = document.createElement("div");
  topBox.className = "box";
  const headerLine = document.createElement("div");
  headerLine.className = "sec-title";
  headerLine.innerHTML = "<span>Block #" + (idx + 1) + " · " + sec.type + "</span>";
  topBox.appendChild(headerLine);

  // Variant
  const variants = SECTION_VARIANTS[sec.type] || [];
  if (variants.length > 0) {
    const sel = document.createElement("select");
    sel.className = "select";
    variants.forEach((v) => {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = v;
      if ((sec.variant || variants[0]) === v) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener("change", () => { sec.variant = sel.value; commit(); });
    topBox.appendChild(makeField("Variant", sel));
  }

  // Surface swatches
  const surfLabel = document.createElement("div");
  surfLabel.className = "field";
  const sl = document.createElement("label");
  sl.textContent = "Surface";
  const surfRow = document.createElement("div");
  surfRow.className = "surf-row";
  ["default", "muted", "dark", "primary", "accent"].forEach((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "surf-btn";
    b.setAttribute("aria-pressed", String((sec.surface || "default") === s));
    const d = document.createElement("span");
    d.className = "surf-dot";
    d.dataset.s = s;
    const t = document.createElement("span");
    t.textContent = s;
    b.append(d, t);
    b.addEventListener("click", () => { sec.surface = s; commit(); });
    surfRow.appendChild(b);
  });
  surfLabel.append(sl, surfRow);
  topBox.appendChild(surfLabel);

  // Spacing & Align
  const rowSA = document.createElement("div");
  rowSA.className = "row-2";
  const spacingSel = document.createElement("select");
  spacingSel.className = "select";
  ["tight", "normal", "generous"].forEach((v) => {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v;
    if ((sec.spacing || "normal") === v) o.selected = true;
    spacingSel.appendChild(o);
  });
  spacingSel.addEventListener("change", () => { sec.spacing = spacingSel.value; commit(); });

  const alignSel = document.createElement("select");
  alignSel.className = "select";
  ["left", "center"].forEach((v) => {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v;
    if ((sec.align || "left") === v) o.selected = true;
    alignSel.appendChild(o);
  });
  alignSel.addEventListener("change", () => { sec.align = alignSel.value; commit(); });
  rowSA.append(makeField("Spacing", spacingSel), makeField("Align", alignSel));
  topBox.appendChild(rowSA);
  root.appendChild(topBox);

  // Copy fields
  const copyBox = document.createElement("div");
  copyBox.className = "box";
  copyBox.innerHTML = '<div class="sec-title"><span>Content</span></div>';
  const addText = (key, label, multiline, optional, compact) => {
    const el = document.createElement(multiline ? "textarea" : "input");
    el.className = multiline ? (compact ? "textarea compact" : "textarea") : "input";
    if (multiline && compact) el.rows = 2;
    el.dataset.fieldKey = key;
    el.value = typeof sec[key] === "string" ? sec[key] : "";
    const applyValue = () => {
      const val = el.value.trim();
      if (val === "" && optional) {
        delete sec[key];
      } else if (val !== "") {
        sec[key] = val;
      }
    };
    el.addEventListener("input", () => {
      applyValue();
      mirrorFieldToArtboards(idx, key, el.value);
      const file = routeToFile(state.activeRoute);
      state.files[file] = JSON.stringify(page, null, 2) + "\\n";
      scheduleSave(false);
    });
    el.addEventListener("change", () => {
      applyValue();
      commit();
    });
    copyBox.appendChild(makeField(label, el));
  };

  addText("eyebrow", "Eyebrow", false, true);
  if (sec.type === "hero") {
    addText("headline", "Headline", true, false, true);
    addText("subheadline", "Subheadline", true, false);
    addText("announcement", "Announcement pill", false, true);
  } else {
    addText("heading", "Heading", true, false, true);
    if (sec.type === "intro" || sec.type === "cta-band") addText("body", "Body", true, sec.type === "cta-band");
    if (sec.type === "services" || sec.type === "values" || sec.type === "faq" || sec.type === "contact") addText("lead", "Lead copy", true, true);
    if (sec.type === "proof-band") addText("subtext", "Subtext", true, true);
    if (sec.type === "reviews") addText("ratingSummary", "Rating summary", false, true);
    if (sec.type === "prose") {
      addText("subtitle", "Subtitle", false, true);
      addText("markdown", "Markdown body", true, false);
    }
    if (sec.type === "contact") {
      addText("submitLabel", "Submit button label", false, true);
      addText("privacyNote", "Privacy note", true, true);
    }
  }
  root.appendChild(copyBox);

  // CTAs
  const CTA_LABELS = {
    primaryCta: "Primary button",
    secondaryCta: "Secondary button",
    cta: "Action button",
  };
  const ctaKeys = sec.type === "hero" || sec.type === "cta-band"
    ? ["primaryCta", "secondaryCta"]
    : sec.type === "proof-band"
      ? ["cta", "secondaryCta"]
      : sec.type === "intro"
        ? ["cta"]
        : [];
  if (ctaKeys.length > 0) {
    const ctaBox = document.createElement("div");
    ctaBox.className = "box";
    ctaBox.innerHTML = '<div class="sec-title"><span>Actions (CTAs)</span></div>';
    ctaKeys.forEach((ck) => {
      const val = sec[ck];
      const fieldTitle = CTA_LABELS[ck] || ck;
      const lbl = document.createElement("input");
      lbl.className = "input";
      lbl.placeholder = fieldTitle;
      lbl.value = (val && val.label) || "";
      const href = document.createElement("input");
      href.className = "input";
      href.placeholder = "/contact or tel:+1...";
      href.value = (val && val.href) || "";
      const updateCta = () => {
        const l = lbl.value.trim();
        const h = href.value.trim();
        if (!l && !h && ck !== "primaryCta") {
          delete sec[ck];
          commit();
          return;
        }
        if (l && h) {
          sec[ck] = { ...(sec[ck] || {}), label: l, href: h };
          commit();
        }
      };
      lbl.addEventListener("change", updateCta);
      href.addEventListener("change", updateCta);
      const r = document.createElement("div");
      r.className = "row-2";
      r.append(makeField(fieldTitle, lbl), makeField("Link URL", href));
      ctaBox.appendChild(r);
    });
    root.appendChild(ctaBox);
  }

  // Media editor (for hero, intro, values)
  if (sec.type === "hero" || sec.type === "intro" || sec.type === "values") {
    const mediaBox = document.createElement("div");
    mediaBox.className = "box";
    mediaBox.innerHTML = '<div class="sec-title"><span>Media</span></div>';

    const previewBox = document.createElement("div");
    previewBox.className = "media-preview-box";
    const previewSrc = sec.media && sec.media.image ? resolveMediaPreviewSrc(sec.media.image, 640) : "";
    if (previewSrc) {
      const thumb = document.createElement("img");
      thumb.src = previewSrc;
      thumb.alt = (sec.media && sec.media.alt) || "Section image preview";
      previewBox.appendChild(thumb);
    } else {
      const empty = document.createElement("div");
      empty.className = "media-preview-empty";
      empty.textContent = "No image selected";
      previewBox.appendChild(empty);
    }

    const actionsRow = document.createElement("div");
    actionsRow.className = "media-preview-actions";
    const browseBtn = document.createElement("button");
    browseBtn.type = "button";
    browseBtn.className = "btn-soft accent";
    browseBtn.textContent = previewSrc ? "Library" : "Media Library";
    browseBtn.addEventListener("click", () => openMediaPicker(null));

    const directFileIn = document.createElement("input");
    directFileIn.type = "file";
    directFileIn.accept = "image/*";
    directFileIn.hidden = true;
    const uploadBtn = document.createElement("button");
    uploadBtn.type = "button";
    uploadBtn.className = "btn-soft";
    uploadBtn.textContent = "Upload";
    uploadBtn.addEventListener("click", () => directFileIn.click());
    directFileIn.addEventListener("change", async () => {
      const file = directFileIn.files && directFileIn.files[0];
      if (!file) return;
      uploadBtn.disabled = true;
      uploadBtn.textContent = "Uploading…";
      try {
        const fd = new FormData();
        fd.append("file", file);
        const derivedAlt = (sec.media && sec.media.alt) || file.name.replace(/\\.[^.]+$/, "").replace(/[-_]+/g, " ");
        fd.append("alt", derivedAlt);
        const res = await apiJson("/api/studio/upload", { method: "POST", body: fd });
        const rec = res.record || res;
        if (rec && rec.hash) {
          state.media = [rec, ...state.media.filter((m) => m.hash !== rec.hash)];
          sec.media = {
            image: "image:" + rec.hash,
            alt: rec.alt || derivedAlt || "Site photography",
            width: rec.width || 1200,
            height: rec.height || 800,
          };
          commit();
        }
      } catch {
        uploadBtn.disabled = false;
        uploadBtn.textContent = "Upload";
      }
    });

    actionsRow.append(browseBtn, uploadBtn, directFileIn);
    if (sec.media) {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn-soft";
      clearBtn.textContent = "Remove";
      clearBtn.addEventListener("click", () => {
        delete sec.media;
        commit();
      });
      actionsRow.appendChild(clearBtn);
    }

    const altIn = document.createElement("textarea");
    altIn.className = "textarea compact";
    altIn.rows = 2;
    altIn.placeholder = "Descriptive alt text";
    altIn.value = (sec.media && sec.media.alt) || "";
    const imgIn = document.createElement("input");
    imgIn.className = "input";
    imgIn.placeholder = "image:<64-hex> or /photo.jpg";
    imgIn.value = (sec.media && sec.media.image) || "";
    const updateMedia = () => {
      const img = imgIn.value.trim();
      const alt = altIn.value.trim();
      if (!img && !alt) {
        delete sec.media;
        commit();
        return;
      }
      if (img && alt) {
        sec.media = { ...(sec.media || {}), image: img, alt };
        commit();
      }
    };
    imgIn.addEventListener("change", updateMedia);
    altIn.addEventListener("change", updateMedia);

    const refDetails = document.createElement("details");
    refDetails.className = "ref-disclosure";
    const refSum = document.createElement("summary");
    refSum.textContent = "Image reference";
    refDetails.append(refSum, imgIn);

    mediaBox.append(previewBox, actionsRow, makeField("Alt text", altIn), refDetails);
    root.appendChild(mediaBox);
  }

  // Stats array editor (proof-band, hero)
  if (Array.isArray(sec.stats)) {
    const statsBox = document.createElement("div");
    statsBox.className = "box";
    statsBox.innerHTML = '<div class="sec-title"><span>Stats (' + sec.stats.length + ")</span></div>";
    sec.stats.forEach((stat, i) => {
      const card = document.createElement("div");
      card.className = "item-card";
      const ch = document.createElement("div");
      ch.className = "item-card-head";
      ch.innerHTML = "<span>Stat " + (i + 1) + "</span>";
      if (sec.stats.length > 1) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "mini-btn danger";
        del.textContent = "×";
        del.addEventListener("click", () => { sec.stats.splice(i, 1); commit(); });
        ch.appendChild(del);
      }
      const r = document.createElement("div");
      r.className = "row-2";
      const vIn = document.createElement("input");
      vIn.className = "input";
      vIn.value = stat.value || "";
      vIn.addEventListener("change", () => { if (vIn.value.trim()) { stat.value = vIn.value.trim(); commit(); } });
      const lIn = document.createElement("input");
      lIn.className = "input";
      lIn.value = stat.label || "";
      lIn.addEventListener("change", () => { if (lIn.value.trim()) { stat.label = lIn.value.trim(); commit(); } });
      r.append(makeField("Value", vIn), makeField("Label", lIn));
      card.append(ch, r);
      statsBox.appendChild(card);
    });
    const addStatBtn = document.createElement("button");
    addStatBtn.type = "button";
    addStatBtn.className = "btn-soft";
    addStatBtn.textContent = "+ Add stat";
    addStatBtn.addEventListener("click", () => {
      sec.stats.push({ value: "100%", label: "New metric" });
      commit();
    });
    statsBox.appendChild(addStatBtn);
    root.appendChild(statsBox);
  }

  // Items / Stats array editor
  if (Array.isArray(sec.items)) {
    const itemsBox = document.createElement("div");
    itemsBox.className = "box";
    itemsBox.innerHTML = '<div class="sec-title"><span>Items (' + sec.items.length + ")</span></div>";
    sec.items.forEach((item, i) => {
      const card = document.createElement("div");
      card.className = "item-card";
      const ch = document.createElement("div");
      ch.className = "item-card-head";
      ch.innerHTML = "<span>Item " + (i + 1) + "</span>";
      if (sec.items.length > 1) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "mini-btn danger";
        del.textContent = "×";
        del.addEventListener("click", () => { sec.items.splice(i, 1); commit(); });
        ch.appendChild(del);
      }
      card.appendChild(ch);
      if (sec.type === "services" || (item.media && item.media.image)) {
        const itemMediaRow = document.createElement("div");
        itemMediaRow.className = "item-media-row";
        const itemSrc = item.media && item.media.image ? resolveMediaPreviewSrc(item.media.image, 320) : "";
        if (itemSrc) {
          const im = document.createElement("img");
          im.className = "item-media-thumb";
          im.src = itemSrc;
          im.alt = item.media.alt || item.title || "Item image";
          itemMediaRow.appendChild(im);
        }
        const meta = document.createElement("div");
        meta.className = "item-media-meta";
        const metaTxt = document.createElement("span");
        metaTxt.textContent = itemSrc ? (item.media.alt || "Photo attached") : "No photo";
        meta.appendChild(metaTxt);
        const pickBtn = document.createElement("button");
        pickBtn.type = "button";
        pickBtn.className = "btn-soft";
        pickBtn.textContent = itemSrc ? "Replace" : "Add photo";
        pickBtn.addEventListener("click", () => openMediaPicker(i));
        itemMediaRow.append(meta, pickBtn);
        card.appendChild(itemMediaRow);
      }
      const itemKeys = Object.keys(item).filter((k) => typeof item[k] === "string");
      itemKeys.slice(0, 4).forEach((k) => {
        const inp = document.createElement(k === "summary" || k === "quote" || k === "answer" || k === "description" ? "textarea" : "input");
        inp.className = inp.tagName === "TEXTAREA" ? "textarea" : "input";
        inp.value = item[k];
        inp.addEventListener("change", () => {
          if (!inp.value.trim()) return;
          item[k] = inp.value.trim();
          commit();
        });
        const prettyKey = k === "href" ? "Link URL" : k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
        card.appendChild(makeField(prettyKey, inp));
      });
      itemsBox.appendChild(card);
    });
    const addItemBtn = document.createElement("button");
    addItemBtn.type = "button";
    addItemBtn.className = "btn-soft";
    addItemBtn.textContent = "+ Add item";
    addItemBtn.addEventListener("click", () => {
      const sample = JSON.parse(JSON.stringify(sec.items[sec.items.length - 1]));
      sec.items.push(sample);
      commit();
    });
    itemsBox.appendChild(addItemBtn);
    root.appendChild(itemsBox);
  }

  // Page SEO Metadata quick box
  const seoBox = document.createElement("div");
  seoBox.className = "box";
  seoBox.innerHTML = '<div class="sec-title"><span>Page SEO</span></div>';
  const titleIn = document.createElement("input");
  titleIn.className = "input";
  titleIn.value = page.title || "";
  titleIn.addEventListener("change", () => { if (titleIn.value.trim()) { page.title = titleIn.value.trim(); commit(); } });
  const descIn = document.createElement("textarea");
  descIn.className = "textarea";
  descIn.value = page.description || "";
  descIn.addEventListener("change", () => { if (descIn.value.trim()) { page.description = descIn.value.trim(); commit(); } });
  seoBox.append(makeField("Page title", titleIn), makeField("Meta description", descIn));
  root.appendChild(seoBox);
}

// --- Right Rail: Design Token Studio ---
function renderTokensPanel() {
  const kitGrid = document.getElementById("kit-grid");
  const colorList = document.getElementById("token-colors");
  const typoWrap = document.getElementById("token-typo");
  const layoutWrap = document.getElementById("token-layout");
  const theme = themeDoc();
  const activeKitId = (theme.kit && BOOT.kits && BOOT.kits[theme.kit]) ? theme.kit : "craft-trades";
  const activeKit = (BOOT.kits && BOOT.kits[activeKitId]) || { colors: {}, typography: {}, layout: {} };

  if (kitGrid && BOOT.kits) {
    kitGrid.innerHTML = "";
    Object.values(BOOT.kits).forEach((kit) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "kit-card" + (kit.id === activeKitId ? " active" : "");
      card.dataset.kit = kit.id;
      const dots = document.createElement("div");
      dots.className = "kit-dots";
      [kit.colors.background, kit.colors.primary, kit.colors.accent, kit.colors.darkBackground].forEach((c) => {
        const i = document.createElement("i");
        i.style.background = c;
        dots.appendChild(i);
      });
      const nm = document.createElement("div");
      nm.className = "kit-name";
      nm.textContent = kit.label;
      const fn = document.createElement("div");
      fn.className = "kit-fonts";
      fn.textContent = kit.typography.headingFont + " + " + kit.typography.bodyFont;
      card.append(dots, nm, fn);
      card.addEventListener("click", () => {
        const nextTheme = {
          ...theme,
          schemaVersion: 1,
          kit: kit.id,
          colors: { ...kit.colors },
          typography: { ...kit.typography },
          layout: { ...kit.layout },
        };
        mutateFile("content/theme.json", nextTheme);
      });
      kitGrid.appendChild(card);
    });
  }

  if (colorList) {
    colorList.innerHTML = "";
    const colors = { ...(activeKit.colors || {}), ...(theme.colors || {}) };
    CORE_COLORS.forEach(({ key, label }) => {
      const rawVal = colors[key] || "oklch(0.5 0.1 250)";
      const parsed = parseToOklch(rawVal);
      const hex = oklchToHex(parsed.l, parsed.c, parsed.h);

      const card = document.createElement("div");
      card.className = "color-card";
      const head = document.createElement("div");
      head.className = "color-head";
      const swWrap = document.createElement("div");
      swWrap.className = "color-swatch-wrap";
      const nativePicker = document.createElement("input");
      nativePicker.type = "color";
      nativePicker.className = "color-native";
      nativePicker.value = hex;
      nativePicker.ariaLabel = label + " swatch";
      const nameSpan = document.createElement("span");
      nameSpan.style.fontWeight = "600";
      nameSpan.textContent = label;
      swWrap.append(nativePicker, nameSpan);

      const hexPill = document.createElement("span");
      hexPill.className = "color-hex";
      hexPill.textContent = hex.toUpperCase();
      head.append(swWrap, hexPill);

      const txt = document.createElement("input");
      txt.className = "input color-oklch";
      txt.setAttribute("aria-label", label + " OKLCH value");
      txt.value = rawVal;

      const sliders = document.createElement("div");
      sliders.className = "color-sliders";

      const updateTokenColor = (nextStr) => {
        const t = themeDoc();
        t.schemaVersion = 1;
        t.colors = { ...(t.colors || {}), [key]: nextStr };
        mutateFile("content/theme.json", t);
      };

      const mkSlider = (ch, min, max, step, val) => {
        const lb = document.createElement("span");
        lb.textContent = ch;
        const inp = document.createElement("input");
        inp.type = "range";
        inp.min = String(min);
        inp.max = String(max);
        inp.step = String(step);
        inp.value = String(val);
        const out = document.createElement("span");
        out.textContent = ch === "H" ? String(Math.round(val)) : Number(val).toFixed(2);
        sliders.append(lb, inp, out);
        return { inp, out };
      };

      const sL = mkSlider("L", 0, 1, 0.01, parsed.l);
      const sC = mkSlider("C", 0, 0.32, 0.005, parsed.c);
      const sH = mkSlider("H", 0, 360, 1, parsed.h);

      const onSlider = () => {
        const l = parseFloat(sL.inp.value);
        const c = parseFloat(sC.inp.value);
        const h = parseFloat(sH.inp.value);
        sL.out.textContent = l.toFixed(2);
        sC.out.textContent = c.toFixed(2);
        sH.out.textContent = String(Math.round(h));
        const str = fmtOklch(l, c, h);
        const nextHex = oklchToHex(l, c, h);
        txt.value = str;
        nativePicker.value = nextHex;
        hexPill.textContent = nextHex.toUpperCase();
        updateTokenColor(str);
      };

      [sL.inp, sC.inp, sH.inp].forEach((el) => el.addEventListener("change", onSlider));
      nativePicker.addEventListener("change", () => {
        const p = parseToOklch(nativePicker.value);
        updateTokenColor(fmtOklch(p.l, p.c, p.h));
      });
      txt.addEventListener("change", () => {
        if (txt.value.trim()) updateTokenColor(txt.value.trim());
      });

      card.append(head, txt, sliders);
      colorList.appendChild(card);
    });
  }

  if (typoWrap) {
    typoWrap.innerHTML = "";
    const typo = { ...(activeKit.typography || {}), ...(theme.typography || {}) };
    const setTypo = (k, v) => {
      const t = themeDoc();
      t.schemaVersion = 1;
      t.typography = { ...(t.typography || {}), [k]: v };
      mutateFile("content/theme.json", t);
    };
    const mkSel = (k, label, options, isNum) => {
      const s = document.createElement("select");
      s.className = "select";
      options.forEach((opt) => {
        const o = document.createElement("option");
        o.value = String(opt.value);
        o.textContent = opt.label;
        if (String(typo[k]) === String(opt.value)) o.selected = true;
        s.appendChild(o);
      });
      s.addEventListener("change", () => setTypo(k, isNum ? Number(s.value) : s.value));
      return makeField(label, s);
    };
    const fontOpts = (BOOT.fonts || []).map((f) => ({ value: f.id, label: f.label + " (" + f.category + ")" }));
    typoWrap.append(
      mkSel("headingFont", "Heading font", fontOpts, false),
      mkSel("bodyFont", "Body font", fontOpts, false),
      mkSel("monoFont", "Mono font", fontOpts, false),
    );
    const r1 = document.createElement("div");
    r1.className = "row-2";
    r1.append(
      mkSel("scale", "Scale", ["compact", "balanced", "editorial", "monumental"].map((v) => ({ value: v, label: v })), false),
      mkSel("headingWeight", "Weight", [400, 500, 600, 700, 800].map((v) => ({ value: v, label: String(v) })), true),
    );
    const r2 = document.createElement("div");
    r2.className = "row-2";
    r2.append(
      mkSel("headingTracking", "Tracking", ["tight", "normal", "wide"].map((v) => ({ value: v, label: v })), false),
      mkSel("headingCase", "Case", ["none", "uppercase"].map((v) => ({ value: v, label: v })), false),
    );
    typoWrap.append(
      r1,
      r2,
      mkSel("bodyLeading", "Body leading", ["snug", "normal", "relaxed"].map((v) => ({ value: v, label: v })), false),
    );
  }

  if (layoutWrap) {
    layoutWrap.innerHTML = "";
    const layout = { ...(activeKit.layout || {}), ...(theme.layout || {}) };
    const setLay = (k, v) => {
      const t = themeDoc();
      t.schemaVersion = 1;
      t.layout = { ...(t.layout || {}), [k]: v };
      mutateFile("content/theme.json", t);
    };
    const mkLay = (k, label, vals) => {
      const s = document.createElement("select");
      s.className = "select";
      vals.forEach((v) => {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = v;
        if (layout[k] === v) o.selected = true;
        s.appendChild(o);
      });
      s.addEventListener("change", () => setLay(k, s.value));
      return makeField(label, s);
    };
    const g1 = document.createElement("div");
    g1.className = "row-2";
    g1.append(
      mkLay("radius", "Radius", ["none", "sm", "md", "lg", "pill"]),
      mkLay("density", "Density", ["compact", "comfortable", "spacious"]),
    );
    const g2 = document.createElement("div");
    g2.className = "row-2";
    g2.append(
      mkLay("borderStyle", "Borders", ["hairline", "crisp", "bold", "none"]),
      mkLay("elevation", "Elevation", ["flat", "subtle", "lifted"]),
    );
    const g3 = document.createElement("div");
    g3.className = "row-2";
    g3.append(
      mkLay("headerStyle", "Header", ["sticky-cta", "editorial-split", "minimal-bar", "centered"]),
      mkLay("footerStyle", "Footer", ["columns", "editorial-statement", "compact"]),
    );
    layoutWrap.append(
      g1,
      g2,
      g3,
      mkLay("sectionRule", "Section divider", ["none", "hairline", "band-contrast"]),
    );
  }

  renderWcagBadges();
}

function renderWcagBadges() {
  const wrap = document.getElementById("wcag-badges");
  if (!wrap) return;
  wrap.innerHTML = "";
  const checks = state.inspection && Array.isArray(state.inspection.checks) ? state.inspection.checks : [];
  if (checks.length === 0) {
    wrap.innerHTML = '<div style="color:var(--muted);font-size:11.5px">Contrast ratios appear once theme tokens load.</div>';
    return;
  }
  const PAIR_LABELS = {
    "foreground on background": "Body text",
    "primaryForeground on primary": "Primary button",
    "accentForeground on accent": "Accent badge",
    "mutedForeground on muted": "Muted caption",
    "mutedForeground on background": "Muted text",
    "cardForeground on card": "Card text",
    "darkForeground on darkBackground": "Dark band text",
    "darkMuted on darkBackground": "Dark band muted",
  };
  checks.forEach((c) => {
    const row = document.createElement("div");
    row.className = "wcag-row";
    const name = document.createElement("span");
    const pretty = PAIR_LABELS[c.pair] || (c.pair.charAt(0).toUpperCase() + c.pair.slice(1));
    name.textContent = pretty;
    name.title = c.pair;
    const badge = document.createElement("span");
    badge.className = "wcag-badge " + (c.pass ? "pass" : "fail");
    const ratio = Number(c.ratio).toFixed(1) + ":1";
    badge.textContent = c.pass ? (c.aaa ? "AAA " + ratio + " ✓" : "AA " + ratio + " ✓") : "FAIL " + ratio + " ✕";
    row.append(name, badge);
    wrap.appendChild(row);
  });
}

// --- Right Rail: Health (site_check) ---
function renderHealthPanel() {
  const scoreEl = document.getElementById("health-score-num");
  const summaryEl = document.getElementById("health-summary");
  const badgeEl = document.getElementById("tab-health-badge");
  const list = document.getElementById("health-findings");
  const valBox = document.getElementById("validation-error-box");
  if (!list) return;

  const insp = state.inspection;
  const report = insp && insp.checkReport ? insp.checkReport : { score: 100, summary: { errors: 0, warnings: 0, info: 0 }, findings: [] };
  const tone = report.summary.errors > 0 ? "err" : report.score >= 85 ? "ok" : "warn";

  if (scoreEl) {
    scoreEl.innerHTML = '<span>' + report.score + '</span><span class="score-den">/100</span>';
    scoreEl.className = "score-num " + tone;
  }
  if (summaryEl) {
    summaryEl.textContent = report.summary.errors + " errors · " + report.summary.warnings + " warnings · " + report.summary.info + " info";
  }
  if (badgeEl) {
    badgeEl.textContent = String(report.score);
    badgeEl.className = "badge-mini " + tone;
  }
  if (valBox) {
    if (insp && !insp.valid) {
      valBox.hidden = false;
      valBox.innerHTML = "";
      const c = document.createElement("div");
      c.className = "finding error";
      c.innerHTML = '<div class="finding-code">BLOCKING SCHEMA / CONTRAST ERROR</div>';
      const p = document.createElement("div");
      p.className = "finding-path";
      p.textContent = (insp.errorPath || "") + (insp.jsonPath ? " → " + insp.jsonPath : "");
      const m = document.createElement("div");
      m.textContent = insp.error || "Draft has validation errors.";
      c.append(p, m);
      valBox.appendChild(c);
    } else {
      valBox.hidden = true;
    }
  }

  list.innerHTML = "";
  if (report.findings.length === 0) {
    list.innerHTML = '<div class="box" style="color:var(--ok)">All quality, SEO, and accessibility checks passed.</div>';
    return;
  }
  report.findings.forEach((f) => {
    const item = document.createElement("div");
    item.className = "finding " + f.severity;
    const code = document.createElement("div");
    code.className = "finding-code";
    code.textContent = f.severity + " · " + f.code;
    const path = document.createElement("div");
    path.className = "finding-path";
    path.textContent = f.path;
    const msg = document.createElement("div");
    msg.textContent = f.message;
    const hint = document.createElement("div");
    hint.className = "finding-hint";
    hint.textContent = f.hint;
    item.append(code, path, msg, hint);
    list.appendChild(item);
  });
}

function renderAllPanels(opts = {}) {
  renderSyncPill();
  renderLayersPanel();
  renderPagesPanel();
  renderMediaPanel();
  renderBlockInspector();
  renderTokensPanel();
  renderHealthPanel();
  if (!opts.skipCanvas) {
    syncArtboardSelectionHighlight();
  }
}

// --- Stage & Approve Modal ---
function openStageModal() {
  const modal = document.getElementById("stage-modal");
  const diffList = document.getElementById("stage-diff-list");
  const summaryInput = document.getElementById("stage-summary");
  const statusEl = document.getElementById("stage-modal-status");
  const submitBtn = document.getElementById("stage-submit-btn");
  const stagedBox = document.getElementById("staged-result");
  if (!modal || !diffList || !summaryInput || !submitBtn) return;

  const insp = state.inspection;
  const changes = (insp && insp.changes) || [];
  diffList.innerHTML = "";
  if (changes.length === 0) {
    diffList.innerHTML = '<li style="color:var(--muted)">No differences from the live site yet.</li>';
  } else {
    changes.forEach((ch) => {
      const li = document.createElement("li");
      const tag = document.createElement("span");
      tag.className = "diff-tag " + ch.change;
      tag.textContent = ch.change;
      const p = document.createElement("span");
      p.textContent = ch.path;
      li.append(tag, p);
      diffList.appendChild(li);
    });
  }

  const autoDesc = changes.length === 0
    ? "Update site in Design Studio"
    : "Studio update: " + changes.slice(0, 3).map((c) => c.path.replace(/^content\\//, "")).join(", ");
  summaryInput.value = autoDesc;

  if (stagedBox) stagedBox.hidden = true;
  if (statusEl) {
    statusEl.className = "modal-status";
    if (insp && !insp.valid) {
      statusEl.className = "modal-status err";
      statusEl.textContent = "Fix validation error before staging: " + (insp.error || "invalid draft");
    } else {
      statusEl.textContent = "";
    }
  }
  submitBtn.hidden = false;
  submitBtn.disabled = changes.length === 0 || (insp && !insp.valid);
  const approveNowBtn = document.getElementById("approve-now-btn");
  if (approveNowBtn && BOOT.demoMode) {
    approveNowBtn.textContent = "Approve & Publish (Demo)";
  }
  modal.hidden = false;
}

async function stagePreview() {
  const summaryInput = document.getElementById("stage-summary");
  const statusEl = document.getElementById("stage-modal-status");
  const submitBtn = document.getElementById("stage-submit-btn");
  const stagedBox = document.getElementById("staged-result");
  const reviewLink = document.getElementById("staged-review-link");
  const approveNowBtn = document.getElementById("approve-now-btn");
  if (!submitBtn || !statusEl) return;

  const summary = (summaryInput && summaryInput.value.trim()) || "Update site from Design Studio";
  submitBtn.disabled = true;
  statusEl.className = "modal-status";
  statusEl.textContent = "Uploading immutable preview version…";

  try {
    const plan = await apiJson("/api/studio/stage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ changes: [summary], files: state.files }),
    });
    state.stagedPlan = plan;
    statusEl.className = "modal-status ok";
    statusEl.textContent = "Immutable preview staged (plan " + plan.planId.slice(0, 8) + "…).";
    if (reviewLink) {
      reviewLink.href = "/review/" + plan.planId;
      reviewLink.textContent = "Open Review Page ↗";
    }
    if (approveNowBtn) {
      approveNowBtn.disabled = false;
      if (BOOT.demoMode) approveNowBtn.textContent = "Approve & Publish (Demo)";
    }
    submitBtn.hidden = true;
    if (stagedBox) stagedBox.hidden = false;
  } catch (err) {
    statusEl.className = "modal-status err";
    statusEl.textContent = "Could not stage preview: " + (err instanceof Error ? err.message : String(err));
    submitBtn.disabled = false;
  }
}

async function approveStagedPlanNow() {
  const statusEl = document.getElementById("stage-modal-status");
  const approveNowBtn = document.getElementById("approve-now-btn");
  if (!state.stagedPlan || !state.stagedPlan.planId) return;

  if (BOOT.demoMode) {
    if (approveNowBtn) approveNowBtn.disabled = true;
    if (statusEl) {
      statusEl.className = "modal-status";
      statusEl.textContent = "Publishing approved version (demo passkey)…";
    }
    try {
      const result = await apiJson("/api/demo/approve/" + state.stagedPlan.planId, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (statusEl) {
        statusEl.className = "modal-status ok";
        statusEl.textContent = result.status === "published" ? "Published! Your changes are live now." : "Approved (" + result.status + ").";
      }
      await fetch("/api/studio/draft", { method: "DELETE" }).catch(() => undefined);
      await loadStudioState();
    } catch (err) {
      if (statusEl) {
        statusEl.className = "modal-status err";
        statusEl.textContent = "Not approved: " + (err instanceof Error ? err.message : String(err));
      }
      if (approveNowBtn) approveNowBtn.disabled = false;
    }
    return;
  }

  if (!window.PublicKeyCredential || typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function") {
    if (statusEl) {
      statusEl.className = "modal-status err";
      statusEl.textContent = "Passkeys are unavailable in this browser. Open /review/" + state.stagedPlan.planId + " on a passkey device.";
    }
    return;
  }

  if (approveNowBtn) approveNowBtn.disabled = true;
  if (statusEl) {
    statusEl.className = "modal-status";
    statusEl.textContent = "Waiting for your passkey approval…";
  }

  try {
    const planPath = "/api/plans/" + state.stagedPlan.planId;
    const { options } = await apiJson(planPath + "/approve/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const cred = await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
    });
    if (!cred) throw new Error("Passkey prompt cancelled.");
    if (statusEl) statusEl.textContent = "Publishing approved version…";
    const result = await apiJson(planPath + "/approve/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response: cred.toJSON() }),
    });
    if (statusEl) {
      statusEl.className = "modal-status ok";
      statusEl.textContent = result.status === "published" ? "Published! Your changes are live now." : "Approved (" + result.status + ").";
    }
    await fetch("/api/studio/draft", { method: "DELETE" }).catch(() => undefined);
    await loadStudioState();
  } catch (err) {
    if (statusEl) {
      statusEl.className = "modal-status err";
      statusEl.textContent = "Not approved: " + (err instanceof Error ? err.message : String(err));
    }
    if (approveNowBtn) approveNowBtn.disabled = false;
  }
}

// --- Wiring Controls & Bootstrapping ---
function wireTabs(groupSelector) {
  document.querySelectorAll(groupSelector + " .rail-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const targetId = tab.getAttribute("aria-controls");
      tab.parentElement?.querySelectorAll(".rail-tab").forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      const rail = tab.closest(".rail");
      rail?.querySelectorAll(".rail-body").forEach((body) => {
        body.hidden = body.id !== targetId;
      });
    });
  });
}

function wireEvents() {
  wireTabs(".rail.left");
  wireTabs(".rail.right");

  // Viewport switcher
  document.querySelectorAll("[data-viewport]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.getAttribute("data-viewport") === state.viewport));
    btn.addEventListener("click", () => {
      state.viewport = btn.getAttribute("data-viewport") || "desktop";
      document.querySelectorAll("[data-viewport]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      buildArtboards();
    });
  });

  // Zoom controls
  const zoomSel = document.getElementById("zoom-select");
  const setZoom = (next) => {
    state.zoom = next;
    if (zoomSel) zoomSel.value = String(next);
    applyZoom();
  };
  if (zoomSel) zoomSel.addEventListener("change", () => setZoom(zoomSel.value));
  document.getElementById("zoom-out")?.addEventListener("click", () => {
    const cur = state.zoom === "fit" ? computeFitScale() : Number(state.zoom);
    setZoom(cur > 0.75 ? "0.75" : "0.5");
  });
  document.getElementById("zoom-in")?.addEventListener("click", () => {
    const cur = state.zoom === "fit" ? computeFitScale() : Number(state.zoom);
    setZoom(cur < 0.75 ? "0.75" : "1");
  });
  window.addEventListener("resize", () => { if (state.zoom === "fit") applyZoom(); });
  const canvasWrap = document.getElementById("canvas-viewport");
  if (canvasWrap && typeof ResizeObserver === "function") {
    new ResizeObserver(() => { if (state.zoom === "fit") applyZoom(); }).observe(canvasWrap);
  }

  // Undo / Redo / Reset
  document.getElementById("btn-undo")?.addEventListener("click", () => {
    const prev = state.undoStack.pop();
    if (!prev) return;
    state.redoStack.push(JSON.stringify(state.files));
    state.files = JSON.parse(prev);
    updateUndoButtons();
    scheduleSave(true);
    renderAllPanels();
  });
  document.getElementById("btn-redo")?.addEventListener("click", () => {
    const next = state.redoStack.pop();
    if (!next) return;
    state.undoStack.push(JSON.stringify(state.files));
    state.files = JSON.parse(next);
    updateUndoButtons();
    scheduleSave(true);
    renderAllPanels();
  });
  document.getElementById("btn-reset")?.addEventListener("click", async () => {
    await fetch("/api/studio/draft", { method: "DELETE" }).catch(() => undefined);
    state.undoStack = [];
    state.redoStack = [];
    updateUndoButtons();
    await loadStudioState();
  });

  // Add block palette toggle
  document.getElementById("btn-toggle-palette")?.addEventListener("click", () => {
    state.paletteOpen = !state.paletteOpen;
    renderLayersPanel();
  });

  // New page creator
  document.getElementById("new-page-form")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const slugIn = document.getElementById("new-page-slug");
    const titleIn = document.getElementById("new-page-title");
    if (!slugIn || !titleIn) return;
    const slug = slugIn.value.trim().replace(/^\\/+|\\/+$/g, "").toLowerCase();
    const title = titleIn.value.trim();
    if (!slug || !title) return;
    const path = "content/pages/" + slug + ".json";
    const doc = {
      schemaVersion: 1,
      title,
      description: title + " — learn more about our work, services, and how to reach our team.",
      sections: [
        {
          type: "hero",
          variant: "centered",
          surface: "dark",
          headline: title,
          subheadline: "Edit this page directly on the canvas or in the Block Inspector.",
          primaryCta: { label: "Get in touch", href: "#contact", style: "primary" },
        },
        BLOCK_TEMPLATES[8].make(),
      ],
    };
    state.activeRoute = "/" + slug;
    state.selectedSection = 0;
    slugIn.value = "";
    titleIn.value = "";
    mutateFile(path, doc);
    reloadArtboards();
  });

  // Media upload
  const dropzone = document.getElementById("media-dropzone");
  const fileInput = document.getElementById("media-file-input");
  const altInput = document.getElementById("media-alt-input");
  const uploadStatus = document.getElementById("media-upload-status");

  const uploadFile = async (file) => {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("alt", (altInput && altInput.value.trim()) || file.name.replace(/\\.[^.]+$/, "").replace(/[-_]+/g, " "));
    if (uploadStatus) uploadStatus.textContent = "Uploading " + file.name + "…";
    try {
      const res = await apiJson("/api/studio/upload", { method: "POST", body: fd });
      const rec = res.record || res;
      if (rec && rec.hash) {
        state.media = [rec, ...state.media.filter((m) => m.hash !== rec.hash)];
        renderMediaPanel();
      }
      if (uploadStatus) uploadStatus.textContent = "Uploaded to R2.";
      if (altInput) altInput.value = "";
    } catch (err) {
      if (uploadStatus) uploadStatus.textContent = "Upload failed: " + (err instanceof Error ? err.message : String(err));
    }
  };

  dropzone?.addEventListener("click", () => fileInput?.click());
  dropzone?.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
  dropzone?.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
  dropzone?.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag");
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadFile(file);
  });
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) uploadFile(file);
    fileInput.value = "";
  });

  // Stage modal
  document.getElementById("btn-stage")?.addEventListener("click", openStageModal);
  document.getElementById("stage-close-btn")?.addEventListener("click", () => {
    const m = document.getElementById("stage-modal");
    if (m) m.hidden = true;
  });
  document.getElementById("stage-submit-btn")?.addEventListener("click", stagePreview);
  document.getElementById("approve-now-btn")?.addEventListener("click", approveStagedPlanNow);

  // Mobile drawer switcher
  document.querySelectorAll("[data-mobile-pane]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pane = btn.getAttribute("data-mobile-pane") || "canvas";
      const ws = document.getElementById("workspace");
      if (ws) ws.dataset.pane = pane;
      document.querySelectorAll("[data-mobile-pane]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    });
  });

  // Sidebar collapse toggles
  document.getElementById("btn-toggle-left")?.addEventListener("click", () => {
    state.leftCollapsed = !state.leftCollapsed;
    syncSidebarStates();
  });
  document.getElementById("btn-toggle-right")?.addEventListener("click", () => {
    state.rightCollapsed = !state.rightCollapsed;
    syncSidebarStates();
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (ev) => {
    const inField = document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "TEXTAREA" || document.activeElement.isContentEditable);
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z") {
      if (inField) return;
      ev.preventDefault();
      if (ev.shiftKey) document.getElementById("btn-redo")?.click();
      else document.getElementById("btn-undo")?.click();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "\\\\") {
      ev.preventDefault();
      const collapseBoth = !(state.leftCollapsed && state.rightCollapsed);
      state.leftCollapsed = collapseBoth;
      state.rightCollapsed = collapseBoth;
      syncSidebarStates();
      return;
    }
    if (!inField && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (ev.key === "[") {
        state.leftCollapsed = !state.leftCollapsed;
        syncSidebarStates();
      } else if (ev.key === "]") {
        state.rightCollapsed = !state.rightCollapsed;
        syncSidebarStates();
      }
    }
  });
}

async function loadStudioState() {
  try {
    const stateUrl = BOOT.planId
      ? "/api/studio/state?planId=" + encodeURIComponent(BOOT.planId)
      : "/api/studio/state";
    const data = await apiJson(stateUrl);
    state.baseRelease = typeof data.baseRelease === "number" ? data.baseRelease : 0;
    state.liveFiles = data.liveFiles || data.files || {};
    state.files = { ...(data.draftFiles || data.files || state.liveFiles) };
    state.inspection = data.inspection || null;
    state.media = Array.isArray(data.media) ? data.media : [];
    const pages = listPageEntries();
    if (pages.length > 0 && !pages.some((p) => p.route === state.activeRoute)) {
      state.activeRoute = pages[0].route;
    }
    renderAllPanels();
    buildArtboards();
  } catch (err) {
    const lbl = document.getElementById("sync-label");
    if (lbl) lbl.textContent = "Offline: " + (err instanceof Error ? err.message : String(err));
  }
}

wireEvents();
loadStudioState();
`;
}

export function renderStudioAppPage(opts: {
  readonly siteName: string;
  readonly productionUrl: string;
  readonly planId?: string;
  readonly demoMode?: boolean;
}): string {
  const bootstrap = {
    siteName: opts.siteName,
    productionUrl: opts.productionUrl,
    planId: opts.planId ?? null,
    demoMode: opts.demoMode === true,
    kits: ART_DIRECTION_KITS,
    fonts: Object.values(CURATED_FONTS).map((font) => ({
      id: font.id,
      label: font.label,
      category: font.category,
    })),
  };

  const demoBadge = opts.demoMode === true ? `<span class="demo-pill">Demo</span>` : "";
  const planBanner =
    opts.planId === undefined
      ? ""
      : `<div class="plan-banner"><span>Staged plan ready for review: <strong>${escapeHtml(opts.planId.slice(0, 12))}…</strong></span><a class="btn-soft accent" href="/review/${escapeHtml(opts.planId)}">Open /review/${escapeHtml(opts.planId)}</a></div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(opts.siteName)} — Lesto Design Studio</title>
<style>${renderStudioAppStyles()}</style>
</head>
<body>
<div class="app">
  <header class="topbar" role="banner">
    <div class="tb-left">
      <button id="btn-toggle-left" class="icon-btn panel-toggle" type="button" title="Toggle left panel ([)" aria-label="Toggle left panel" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg></button>
      <div class="tb-brand">${STUDIO_MARK_SVG}<span>Studio</span></div>
      <span class="site-tag" title="${escapeHtml(opts.siteName)}">${escapeHtml(opts.siteName)}</span>
      ${demoBadge}
    </div>

    <div class="tb-center">
      <div class="seg" role="group" aria-label="Viewport switcher">
        <button type="button" data-viewport="mobile" aria-pressed="false">Mobile 390</button>
        <button type="button" data-viewport="desktop" aria-pressed="true">Desktop 1440</button>
        <button type="button" data-viewport="dual" aria-pressed="false">Dual</button>
      </div>
      <div class="zoom-group" role="group" aria-label="Canvas zoom">
        <button id="zoom-out" type="button" aria-label="Zoom out">−</button>
        <select id="zoom-select" aria-label="Zoom level">
          <option value="fit" selected>Fit</option>
          <option value="0.5">50%</option>
          <option value="0.75">75%</option>
          <option value="1">100%</option>
        </select>
        <button id="zoom-in" type="button" aria-label="Zoom in">+</button>
      </div>
    </div>

    <div class="tb-right">
      <div id="sync-pill" class="sync-pill" data-tone="ok" role="status" aria-live="polite">
        <span class="sync-dot"></span>
        <span id="sync-label">Synced with live</span>
      </div>
      <button id="btn-undo" class="icon-btn" type="button" title="Undo (⌘Z)" aria-label="Undo" disabled><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg></button>
      <button id="btn-redo" class="icon-btn" type="button" title="Redo (⇧⌘Z)" aria-label="Redo" disabled><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg></button>
      <button id="btn-reset" class="icon-btn" type="button" title="Discard draft and sync with live">Reset</button>
      <button id="btn-stage" class="cta-primary" type="button">Stage Preview &amp; Approve</button>
      <button id="btn-toggle-right" class="icon-btn panel-toggle" type="button" title="Toggle inspector (])" aria-label="Toggle inspector" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="15" y1="3" x2="15" y2="21"/></svg></button>
    </div>
  </header>

  <div id="workspace" class="workspace" data-pane="canvas">
    <aside class="rail left" aria-label="Document outline">
      <div class="rail-tabs" role="tablist">
        <button class="rail-tab" type="button" role="tab" aria-selected="true" aria-controls="panel-layers">Layers</button>
        <button class="rail-tab" type="button" role="tab" aria-selected="false" aria-controls="panel-pages">Pages</button>
        <button class="rail-tab" type="button" role="tab" aria-selected="false" aria-controls="panel-media">Media</button>
      </div>

      <section id="panel-layers" class="rail-body" role="tabpanel">
        <div class="sec-title">
          <span>Sections</span>
          <span id="layers-route-badge" class="badge-mini">/</span>
        </div>
        <div id="layers-list" class="layer-list"></div>
        <button id="btn-toggle-palette" class="btn-soft accent" type="button">+ Add Block</button>
        <div id="block-palette" class="palette-grid" hidden></div>
      </section>

      <section id="panel-pages" class="rail-body" role="tabpanel" hidden>
        <div class="sec-title"><span>Pages</span></div>
        <div id="pages-list" class="layer-list"></div>
        <form id="new-page-form" class="box">
          <div class="sec-title"><span>+ New Page</span></div>
          <div class="field">
            <label for="new-page-slug">Route slug</label>
            <input id="new-page-slug" class="input" placeholder="about or services/commercial" required>
          </div>
          <div class="field">
            <label for="new-page-title">Page title</label>
            <input id="new-page-title" class="input" placeholder="About Us" required>
          </div>
          <button class="btn-soft accent" type="submit">Create page</button>
        </form>
        <div class="sec-title"><span>Navigation (nav.json)</span></div>
        <div id="nav-editor" class="layer-list"></div>
      </section>

      <section id="panel-media" class="rail-body" role="tabpanel" hidden>
        <div id="media-target-banner" class="media-target-banner" hidden></div>
        <div class="sec-title"><span>Upload Photo</span></div>
        <div class="field">
          <label for="media-alt-input">Alt text description</label>
          <input id="media-alt-input" class="input" placeholder="Describe what is in the photo">
        </div>
        <div id="media-dropzone" class="dropzone">
          <div>Drop image here or click to upload</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px">Stored in R2 as AVIF + WebP</div>
          <input id="media-file-input" type="file" accept="image/*" hidden>
        </div>
        <div id="media-upload-status" style="font-size:11px;color:var(--muted)"></div>
        <div class="sec-title"><span>Library</span></div>
        <div id="media-grid" class="media-grid"></div>
      </section>
    </aside>

    <main id="canvas-viewport" class="canvas-wrap" aria-label="Visual artboard canvas">
      ${planBanner}
      <div id="artboard-sizer" class="artboard-sizer">
        <div id="artboard-stage" class="artboard-stage"></div>
      </div>
      <div class="canvas-hint">Click any section to inspect · Double-click text on the artboard to edit inline</div>
    </main>

    <aside class="rail right" aria-label="Inspector">
      <div class="rail-tabs" role="tablist">
        <button class="rail-tab" type="button" role="tab" aria-selected="true" aria-controls="panel-block">Block</button>
        <button class="rail-tab" type="button" role="tab" aria-selected="false" aria-controls="panel-tokens">Tokens</button>
        <button class="rail-tab" type="button" role="tab" aria-selected="false" aria-controls="panel-health">Health <span id="tab-health-badge" class="badge-mini ok">100</span></button>
      </div>

      <section id="panel-block" class="rail-body" role="tabpanel">
        <div id="block-inspector" style="display:flex;flex-direction:column;gap:10px"></div>
      </section>

      <section id="panel-tokens" class="rail-body" role="tabpanel" hidden>
        <div class="sec-title"><span>Art-Direction Kits</span></div>
        <div id="kit-grid" class="kit-grid"></div>

        <div class="sec-title"><span>WCAG AA Contrast</span></div>
        <div id="wcag-badges" class="wcag-grid"></div>

        <div class="sec-title"><span>OKLCH Colour Palette</span></div>
        <div id="token-colors" class="layer-list"></div>

        <div class="sec-title"><span>Typography</span></div>
        <div id="token-typo" class="box"></div>

        <div class="sec-title"><span>Layout &amp; Architecture</span></div>
        <div id="token-layout" class="box"></div>
      </section>

      <section id="panel-health" class="rail-body" role="tabpanel" hidden>
        <div class="health-score">
          <div>
            <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Site Health</div>
            <div id="health-summary" style="font-size:11.5px;color:var(--fg-2);margin-top:2px">0 errors · 0 warnings</div>
          </div>
          <div id="health-score-num" class="score-num ok"><span>100</span><span class="score-den">/100</span></div>
        </div>
        <div id="validation-error-box" hidden></div>
        <div class="sec-title"><span>Audit Findings</span></div>
        <div id="health-findings" class="layer-list"></div>
      </section>
    </aside>
  </div>

  <nav class="mobile-nav" aria-label="Studio workspace views">
    <button type="button" data-mobile-pane="left" aria-pressed="false">Layers</button>
    <button type="button" data-mobile-pane="canvas" aria-pressed="true">Canvas</button>
    <button type="button" data-mobile-pane="right" aria-pressed="false">Inspector</button>
  </nav>
</div>

<div id="stage-modal" class="modal-backdrop" hidden role="dialog" aria-modal="true" aria-labelledby="stage-modal-title">
  <div class="modal">
    <h2 id="stage-modal-title">Stage Preview &amp; Approve</h2>
    <p style="margin:0;color:var(--muted);font-size:12.5px">Your draft will be uploaded as an immutable Cloudflare Worker preview version. Nothing changes on <strong>${escapeHtml(opts.productionUrl)}</strong> until you approve with your passkey.</p>
    <ul id="stage-diff-list" class="diff-list"></ul>
    <div class="field">
      <label for="stage-summary">Change description</label>
      <input id="stage-summary" class="input" placeholder="Describe this update">
    </div>
    <p id="stage-modal-status" class="modal-status" role="status" aria-live="polite"></p>
    <div id="staged-result" class="box" hidden>
      <div class="sec-title"><span>Preview Ready</span></div>
      <a id="staged-review-link" class="btn-soft accent" href="#" target="_blank" rel="noopener">Open /review</a>
      <button id="approve-now-btn" class="cta-primary" type="button" style="justify-content:center">Approve with Passkey now</button>
    </div>
    <div class="modal-actions">
      <button id="stage-close-btn" class="btn-soft" type="button">Close</button>
      <button id="stage-submit-btn" class="cta-primary" type="button">Stage Immutable Preview</button>
    </div>
  </div>
</div>

<script id="studio-bootstrap" type="application/json">${serializeBootstrapJson(bootstrap)}</script>
<script type="module">${renderStudioClientScript()}</script>
</body>
</html>`;
}
