export const CHALLENGE_TTL_MS = 2 * 60_000;
export const SETUP_TOKEN_TTL_MS = 30 * 60_000;
export const ADD_PASSKEY_GRANT_TTL_MS = 2 * 60_000;
export const MAX_PASSKEY_RESET_WINDOW_MS = 60 * 60_000;
export const PREVIEW_LINK_TTL_MS = 30 * 60_000;
// Sign-in challenges are budgeted per client network, so one network's flood evicts only its own; the global cap
// bounds the stored state.
export const MAX_CONSENT_CHALLENGES_PER_CLIENT = 5;
export const MAX_LIVE_CONSENT_CHALLENGES = 200;
export const CONSENT_HANDLE_TTL_MS = 10 * 60_000;
export const OAUTH_USER_ID = "site-owner";
export const LOCK_LEASE_MS = 60_000;
export const LOCK_WAIT_MS = 15_000;
export const LOCK_POLL_MS = 100;
export const CODE_DEPLOY_FREEZE_MS = 10 * 60_000;

export const EDITABLE_ROOT = "content/";
export const EDITABLE_EXTENSION = ".md";
export const JSON_EXTENSION = ".json";
export const POSTS_DIR = "content/posts/";
export const PAGES_DIR = "content/pages/";
export const SITE_FILE = "content/site/site.md";
export const BUSINESS_FILE = "content/business.json";
export const THEME_FILE = "content/theme.json";
export const NAV_FILE = "content/nav.json";
export const MAX_FILE_BYTES = 200_000;
export const MAX_PAGE_DEPTH = 3;

export const CONTROL_PATH_PREFIXES: readonly string[] = [
  "/mcp",
  "/authorize",
  "/oauth/",
  "/.well-known/oauth-",
  "/admin/",
  "/api/",
  "/review/",
  "/setup",
  "/passkeys/",
  "/recover",
  "/studio",
  "/upload/",
];

// First path segments reserved by the control plane or built-in site routes; page routes cannot collide with these.
export const RESERVED_ROUTE_SEGMENTS: ReadonlySet<string> = new Set([
  "mcp",
  "authorize",
  "oauth",
  ".well-known",
  "admin",
  "api",
  "review",
  "setup",
  "passkeys",
  "recover",
  "studio",
  "upload",
  "posts",
  "media",
  "fonts",
  "leads",
  "sitemap.xml",
  "robots.txt",
  "og.svg",
  "_speculation.json",
]);

export const MAX_VERSION_MESSAGE_CHARS = 100;
export const PLAN_ID_BYTES = 16;
export const RP_NAME = "Owner site";

// Every Cloudflare call ends well inside the D1 lease, so a stalled call cannot outlive the lease that fences it.
export const CLOUDFLARE_CALL_TIMEOUT_MS = 6_000;
// The most Cloudflare calls one locked operation makes (approve: two live reads, deploy, confirm reads).
export const MAX_CLOUDFLARE_CALLS_PER_OPERATION = 8;
// Cloudflare's /deployments read can lag the deploy call by a moment.
export const PUBLISH_CONFIRM_READS = 4;
export const PUBLISH_CONFIRM_PAUSE_MS = 750;
// An approved plan's deploy may still land after our call gave up; only after this long can it be dropped.
export const DISCARD_PUBLISHING_AFTER_MS = 5 * 60_000;

export const RECOVERY_ATTEMPTS_PER_WINDOW = 5;
export const RECOVERY_WINDOW_MS = 60 * 60_000;
export const MAX_RECOVERY_CLIENTS = 200;
export const RECOVERY_CODE_BYTES = 32;
export const FREEZE_TOKEN_BYTES = 32;
