import { createHmac, timingSafeEqual } from "node:crypto";

import { createCloudflareEmailTransport, type CloudflareEmailBinding } from "@lesto/mail";

import { ensureSchema } from "./d1";
import { randomToken, sha256Hex } from "./passkey";

export const LEAD_MIN_SUBMIT_MS = 2_000;
export const LEAD_TOKEN_MAX_AGE_MS = 2 * 60 * 60_000;
export const LEAD_RATE_LIMIT_MAX = 5;
export const LEAD_RATE_LIMIT_WINDOW_MS = 60 * 60_000;

const DEFAULT_RETURN_TO = "/contact";
const MAX_NAME_LENGTH = 120;
const MAX_EMAIL_LENGTH = 254;
const MAX_PHONE_LENGTH = 40;
const MAX_SERVICE_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 4_000;
const MAX_META_VALUE_LENGTH = 200;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 500;
const IPV6_NETWORK_GROUPS = 4;

export type LeadTokenStatus = "ok" | "too-fast" | "expired" | "invalid";

export interface LeadRecord {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly service: string;
  readonly message: string;
  readonly meta: Record<string, string>;
  readonly createdAt: string;
}

export interface LeadServiceDeps {
  readonly db: D1Database;
  readonly secret: string;
  readonly ownerEmail?: string;
  readonly siteName: string;
  readonly fromEmail?: string;
  readonly emailBinding?: CloudflareEmailBinding;
  readonly now?: () => number;
}

interface LeadRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly service: string;
  readonly message: string;
  readonly meta_json: string;
  readonly created_at: string;
}

interface RateLimitRow {
  readonly attempts_json: string;
}

/**
 * Sign a form-render timestamp so submissions can verify minimum human fill time
 * and reject forged or stale tokens without storing per-render state.
 */
export function signLeadToken(secret: string, issuedAt: number): string {
  const ts = String(Math.trunc(issuedAt));
  const sig = createHmac("sha256", secret).update(ts).digest("base64url");
  return `${ts}.${sig}`;
}

/**
 * Verify a signed lead form token against the current timestamp.
 */
export function verifyLeadToken(
  secret: string,
  token: string,
  now: number,
  minSubmitMs: number = LEAD_MIN_SUBMIT_MS,
): LeadTokenStatus {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return "invalid";

  const tsStr = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(tsStr) || sig === "") return "invalid";

  const issuedAt = Number(tsStr);
  if (!Number.isSafeInteger(issuedAt)) return "invalid";

  const expected = createHmac("sha256", secret).update(tsStr).digest();
  const presented = Buffer.from(sig, "base64url");
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected) ||
    presented.toString("base64url") !== sig
  ) {
    return "invalid";
  }

  const elapsed = now - issuedAt;
  if (elapsed < 0) return "invalid";
  if (elapsed < minSubmitMs) return "too-fast";
  if (elapsed > LEAD_TOKEN_MAX_AGE_MS) return "expired";
  return "ok";
}

// Same IPv6 /64 network bucketing as `./core#clientKey`, kept local to avoid circular imports.
function leadClientKey(address: string): string {
  const trimmed = address.trim();
  if (!trimmed.includes(":")) return trimmed;
  const [head = "", tail = ""] = trimmed.toLowerCase().split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const missing = Math.max(0, 8 - left.length - right.length);
  const groups = trimmed.includes("::")
    ? [...left, ...Array<string>(missing).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, IPV6_NETWORK_GROUPS)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

function hasHeaderControls(value: string): boolean {
  return value.includes("\r") || value.includes("\n") || value.includes("\0");
}

function sanitizeReturnTo(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return DEFAULT_RETURN_TO;
  const trimmed = raw.trim();
  if (
    trimmed === "" ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    hasHeaderControls(trimmed)
  ) {
    return DEFAULT_RETURN_TO;
  }

  try {
    const parsed = new URL(trimmed, "https://return.invalid");
    if (parsed.origin !== "https://return.invalid") return DEFAULT_RETURN_TO;
    return parsed.pathname.startsWith("/") && !parsed.pathname.startsWith("//")
      ? parsed.pathname
      : DEFAULT_RETURN_TO;
  } catch {
    return DEFAULT_RETURN_TO;
  }
}

function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp !== null && cfIp.trim() !== "") return cfIp.trim();

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null && forwarded.trim() !== "") {
    const first = forwarded.split(",")[0]?.trim();
    if (first !== undefined && first !== "") return first;
  }

  return "unknown";
}

function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json");
}

function clampField(value: string | null | undefined, maxLength: number): string {
  return (value ?? "").trim().slice(0, maxLength);
}

function isValidEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return false;
  if (hasHeaderControls(email) || /\s/.test(email)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isHeaderSafe(value: string): boolean {
  return !hasHeaderControls(value);
}

function stripHeaderControls(value: string): string {
  return value.replaceAll("\r", " ").replaceAll("\n", " ").replaceAll("\0", " ").trim();
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function redirectResponse(returnTo: string, query: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: `${returnTo}?${query}#contact-status`,
      "cache-control": "no-store",
    },
  });
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

async function parseFormFields(request: Request): Promise<Map<string, string> | null> {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(await request.text());
    const out = new Map<string, string>();
    for (const [key, value] of params.entries()) {
      out.set(key, value);
    }
    return out;
  }

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const out = new Map<string, string>();
    for (const [key, value] of formData.entries()) {
      if (typeof value === "string") {
        out.set(key, value);
      }
    }
    return out;
  }

  return null;
}

function parseAttempts(raw: string | undefined, cutoff: number): number[] {
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value) && value > cutoff,
    );
  } catch {
    return [];
  }
}

function parseMetaJson(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function buildLeadEmailHtml(siteName: string, lead: LeadRecord): string {
  const metaRows = Object.entries(lead.meta)
    .map(
      ([key, value]) =>
        `<tr><th align="left" style="padding:4px 12px 4px 0;color:#555">${escapeHtml(key)}</th><td style="padding:4px 0">${escapeHtml(value)}</td></tr>`,
    )
    .join("");

  return `<!doctype html><html lang="en"><body style="font-family:system-ui,-apple-system,sans-serif;color:#1b1b1b;line-height:1.5">
<h2 style="margin:0 0 12px">New inquiry on ${escapeHtml(siteName)}</h2>
<table style="border-collapse:collapse;margin-bottom:16px">
<tr><th align="left" style="padding:4px 12px 4px 0;color:#555">Name</th><td style="padding:4px 0">${escapeHtml(lead.name)}</td></tr>
<tr><th align="left" style="padding:4px 12px 4px 0;color:#555">Email</th><td style="padding:4px 0">${escapeHtml(lead.email)}</td></tr>
${lead.phone === "" ? "" : `<tr><th align="left" style="padding:4px 12px 4px 0;color:#555">Phone</th><td style="padding:4px 0">${escapeHtml(lead.phone)}</td></tr>`}
${lead.service === "" ? "" : `<tr><th align="left" style="padding:4px 12px 4px 0;color:#555">Service</th><td style="padding:4px 0">${escapeHtml(lead.service)}</td></tr>`}
${metaRows}
</table>
<p style="margin:0 0 6px;font-weight:600">Message</p>
<p style="margin:0;white-space:pre-wrap">${escapeHtml(lead.message)}</p>
<p style="margin:16px 0 0;color:#666;font-size:12px">Lead ID: ${escapeHtml(lead.id)} · Received: ${escapeHtml(lead.createdAt)}</p>
</body></html>`;
}

function buildLeadEmailText(siteName: string, lead: LeadRecord): string {
  const lines = [`New inquiry on ${siteName}`, "", `Name: ${lead.name}`, `Email: ${lead.email}`];
  if (lead.phone !== "") lines.push(`Phone: ${lead.phone}`);
  if (lead.service !== "") lines.push(`Service: ${lead.service}`);
  for (const [key, value] of Object.entries(lead.meta)) {
    lines.push(`${key}: ${value}`);
  }
  lines.push(
    "",
    "Message:",
    lead.message,
    "",
    `Lead ID: ${lead.id}`,
    `Received: ${lead.createdAt}`,
  );
  return lines.join("\n");
}

export class LeadService {
  private readonly db: D1Database;
  private readonly secret: string;
  private readonly ownerEmail: string | undefined;
  private readonly siteName: string;
  private readonly fromEmail: string | undefined;
  private readonly emailBinding: CloudflareEmailBinding | undefined;
  private readonly now: () => number;

  constructor(deps: LeadServiceDeps) {
    this.db = deps.db;
    this.secret = deps.secret;
    this.ownerEmail = deps.ownerEmail;
    this.siteName = deps.siteName;
    this.fromEmail = deps.fromEmail;
    this.emailBinding = deps.emailBinding;
    this.now = deps.now ?? Date.now;
  }

  issueToken(): string {
    return signLeadToken(this.secret, this.now());
  }

  async handleSubmit(request: Request): Promise<Response> {
    await ensureSchema(this.db);

    const fields = await parseFormFields(request);
    if (fields === null) {
      return jsonResponse(400, {
        refused: "BAD_REQUEST",
        message: "Expected application/x-www-form-urlencoded or multipart/form-data.",
      });
    }

    const returnTo = sanitizeReturnTo(fields.get("returnTo"));
    const isJson = wantsJson(request);

    // 1. Silent honeypot: bots that fill hidden `company_website` get a fake success redirect.
    const honeypot = (fields.get("company_website") ?? "").trim();
    if (honeypot !== "") {
      return redirectResponse(returnTo, "submitted=1");
    }

    // 2. Signed render-time token: rejects sub-2s bots, expired forms, and forged tokens.
    const now = this.now();
    const leadToken = fields.get("_lt") ?? "";
    const tokenStatus = verifyLeadToken(this.secret, leadToken, now);
    if (tokenStatus !== "ok") {
      if (isJson) {
        return jsonResponse(400, {
          refused: "BAD_REQUEST",
          reason: tokenStatus,
          message: "Form submission timing check failed.",
        });
      }
      return redirectResponse(returnTo, "error=timing");
    }

    // 3. Per-client-network rate limit in D1 (IPv4 address or IPv6 /64).
    const ip = extractClientIp(request);
    const client = leadClientKey(ip);
    const cutoff = now - LEAD_RATE_LIMIT_WINDOW_MS;
    const rateRow = await this.db
      .prepare("SELECT attempts_json FROM lead_rate_limits WHERE client_key = ?1")
      .bind(client)
      .first<RateLimitRow>();
    const recent = parseAttempts(rateRow?.attempts_json, cutoff);

    if (recent.length >= LEAD_RATE_LIMIT_MAX) {
      if (isJson) {
        return jsonResponse(429, {
          refused: "RATE_LIMITED",
          message: "Too many submissions from this network. Please try again later.",
        });
      }
      return redirectResponse(returnTo, "error=rate_limit");
    }

    const updatedAttempts = [...recent, now];
    await this.db
      .prepare(
        `INSERT INTO lead_rate_limits (client_key, attempts_json) VALUES (?1, ?2)
         ON CONFLICT (client_key) DO UPDATE SET attempts_json = excluded.attempts_json`,
      )
      .bind(client, JSON.stringify(updatedAttempts))
      .run();

    // 4. Validate and normalize fields.
    const name = clampField(fields.get("name"), MAX_NAME_LENGTH);
    const email = clampField(fields.get("email"), MAX_EMAIL_LENGTH);
    const message = clampField(fields.get("message"), MAX_MESSAGE_LENGTH);
    const phone = clampField(fields.get("phone"), MAX_PHONE_LENGTH);
    const service = clampField(fields.get("service"), MAX_SERVICE_LENGTH);

    if (name === "" || !isValidEmail(email) || message === "") {
      if (isJson) {
        return jsonResponse(400, {
          refused: "BAD_REQUEST",
          reason: "missing",
          message: "Name, valid email, and message are required.",
        });
      }
      return redirectResponse(returnTo, "error=missing");
    }

    const meta: Record<string, string> = {};
    const propertyType = clampField(fields.get("propertyType"), MAX_META_VALUE_LENGTH);
    const timeline = clampField(fields.get("timeline"), MAX_META_VALUE_LENGTH);
    if (propertyType !== "") meta.propertyType = propertyType;
    if (timeline !== "") meta.timeline = timeline;

    // 5. Persist lead in D1 (storing only a SHA-256 hash of the IP, never raw IP).
    const id = randomToken(16, "hex");
    const ipHash = sha256Hex(ip);
    const createdAt = new Date(now).toISOString();

    await this.db
      .prepare(
        `INSERT INTO leads (id, name, email, phone, service, message, meta_json, ip_hash, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(id, name, email, phone, service, message, JSON.stringify(meta), ipHash, createdAt)
      .run();

    const record: LeadRecord = {
      id,
      name,
      email,
      phone,
      service,
      message,
      meta,
      createdAt,
    };

    // 6. Notify site owner via @lesto/mail Cloudflare Email Sending (non-fatal on transport error).
    await this.notifyOwner(record);

    return redirectResponse(returnTo, "submitted=1");
  }

  async listLeads(limit: number = DEFAULT_LIST_LIMIT): Promise<LeadRecord[]> {
    await ensureSchema(this.db);
    const bounded = Math.max(1, Math.min(MAX_LIST_LIMIT, Math.trunc(limit)));

    const { results } = await this.db
      .prepare(
        "SELECT id, name, email, phone, service, message, meta_json, created_at FROM leads ORDER BY created_at DESC LIMIT ?1",
      )
      .bind(bounded)
      .all<LeadRow>();

    return results.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      service: row.service,
      message: row.message,
      meta: parseMetaJson(row.meta_json),
      createdAt: row.created_at,
    }));
  }

  private async notifyOwner(lead: LeadRecord): Promise<void> {
    if (
      this.emailBinding === undefined ||
      this.ownerEmail === undefined ||
      this.ownerEmail.trim() === ""
    ) {
      return;
    }

    const safeSite = stripHeaderControls(this.siteName);
    const safeName = stripHeaderControls(lead.name);
    const defaultFrom =
      this.fromEmail ?? `${safeSite.replaceAll(/[<>"]/g, "") || "Site"} <noreply@site.invalid>`;

    const transport = createCloudflareEmailTransport({
      binding: this.emailBinding,
      defaultFrom,
    });

    const headers = isHeaderSafe(lead.email) ? { "Reply-To": lead.email } : undefined;

    try {
      await transport.send({
        to: this.ownerEmail.trim(),
        subject: `New lead from ${safeName} — ${safeSite}`,
        html: buildLeadEmailHtml(this.siteName, lead),
        text: buildLeadEmailText(this.siteName, lead),
        ...(headers === undefined ? {} : { headers }),
        messageId: `<lead-${lead.id}@lesto.cms>`,
      });
    } catch {
      // Email transport failure must never lose an already-persisted lead in D1.
    }
  }
}
