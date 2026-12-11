import {
  AuthorizationError,
  OAuthProvider,
  type AuthRequest,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";

import { createSite, type Site } from "./site/render";
import { cloudflareApi } from "./cloudflare";
import { OAUTH_USER_ID } from "./config";
import type { FileEdits } from "./content";
import { SiteControl } from "./core";
import { isPreviewHost } from "./site/preview-gate";
import { D1Site, readSettings, replaceSetting, type Settings } from "./d1";
import { gateRefusal, gateRequestOf, MCP_PATH } from "./gate";
import { handleMcp } from "./mcp";
import {
  addPasskeyPage,
  consentPage,
  errorPage,
  recoverPage,
  reviewPage,
  setupPage,
} from "./pages";
import { Refusal } from "./refusal";

/** What a CMS Worker was deployed with: its site content and a copy of its own built modules. */
export interface CmsBundle {
  readonly contentText: string;
  readonly selfModulesText: string;
}

export interface CmsEnv {
  readonly DB: D1Database;
  readonly OAUTH_KV: KVNamespace;
  readonly OAUTH_PROVIDER: OAuthHelpers;
  readonly CF_VERSION_METADATA: WorkerVersionMetadata;
  readonly SITE_ORIGIN: string;
  readonly CF_ACCOUNT_ID: string;
  readonly SITE_WORKER_NAME: string;
  readonly SITE_SUBDOMAIN: string;
}

const AUTHORIZE_PATH = "/authorize";
const PASSKEY_RESET_PATH = "/admin/passkeys/reset";
const REVOKE_APPS_PATH = "/admin/apps/revoke";
const RECOVER_PATH = "/recover";
const RECOVER_API_PATH = "/api/recover";
const OAUTH_SCOPE = "site";
const MAX_BODY_BYTES = 1_000_000;
const PLAN_ID = "([0-9a-f]{32})";
const CONSENT_HANDLE = "([A-Za-z0-9_-]{43})";
const CONSENT_VERIFY = new RegExp(`^/api/oauth/${CONSENT_HANDLE}/verify$`);
// Paths the control plane owns on the site origin; every other path, and every other host, is the site.
const CONTROL_PATH_PREFIXES = [
  MCP_PATH,
  AUTHORIZE_PATH,
  "/oauth/",
  "/.well-known/oauth-",
  "/admin/",
  "/api/",
  "/review/",
  "/setup",
  "/passkeys/",
  RECOVER_PATH,
];
const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const STATUS_FOR: Partial<Record<Refusal["code"], number>> = {
  PLAN_NOT_FOUND: 404,
  CONSENT_UNKNOWN: 400,
  BAD_REQUEST: 400,
  NOT_SET_UP: 409,
  PLAN_PENDING: 409,
  BUSY: 503,
  RATE_LIMITED: 429,
  RECOVERY_CODE_INVALID: 403,
};

// One CMS Worker per script: the example entry calls createCmsWorker once with the bundle it was deployed with.
let configured: { readonly bundle: CmsBundle; readonly site: Site } | null = null;

function configuration(): { readonly bundle: CmsBundle; readonly site: Site } {
  if (configured === null)
    throw new Error("createCmsWorker was not called before the first request.");
  return configured;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

function refusalResponse(error: unknown): Response {
  if (error instanceof Refusal) return json(STATUS_FOR[error.code] ?? 403, error.toJSON());
  console.error(error);
  return json(500, {
    refused: "INTERNAL_ERROR",
    message: "Something went wrong. Reload to see what is live.",
  });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES)
    throw new Refusal("BAD_REQUEST", "The request body is too large.");
  if (text === "") return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new Refusal("BAD_REQUEST", "The request body is not a JSON object.");
  }
}

function stringField(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  return typeof value === "string" ? value : undefined;
}

function workersDevHost(env: CmsEnv): string {
  return `${env.SITE_WORKER_NAME}.${env.SITE_SUBDOMAIN}.workers.dev`;
}

function controlFor(env: CmsEnv, settings: Settings): SiteControl {
  if (!settings.PREVIEW_SECRET)
    throw new Error("PREVIEW_SECRET is not set: run bun run secret -- PREVIEW_SECRET");
  if (!settings.CF_API_TOKEN)
    throw new Error("CF_API_TOKEN is not set: run bun run secret -- CF_API_TOKEN");
  const d1 = new D1Site(env.DB);
  return new SiteControl({
    storage: d1.storage,
    lock: d1.lock,
    cloudflare: cloudflareApi({
      accountId: env.CF_ACCOUNT_ID,
      apiToken: settings.CF_API_TOKEN,
      workerName: env.SITE_WORKER_NAME,
      subdomain: env.SITE_SUBDOMAIN,
      selfModulesText: configuration().bundle.selfModulesText,
    }),
    origin: env.SITE_ORIGIN,
    productionUrl: env.SITE_ORIGIN,
    previewSecret: settings.PREVIEW_SECRET,
    recoveryCode: {
      sha256: settings.SETUP_SECRET_SHA256,
      replace: (expected, next) => replaceSetting(env.DB, "SETUP_SECRET_SHA256", expected, next),
    },
    running: {
      versionId: env.CF_VERSION_METADATA.id,
      contentJson: configuration().bundle.contentText,
    },
  });
}

type Handler = (
  request: Request,
  control: SiteControl,
  match: RegExpMatchArray,
  settings: Settings,
) => Promise<Response>;

const ROUTES: readonly { method: string; pattern: RegExp; handler: Handler }[] = [
  {
    method: "POST",
    pattern: /^\/admin\/bootstrap$/,
    handler: async (request, control) =>
      json(200, await control.bootstrap(((await readJson(request)).files ?? {}) as FileEdits)),
  },
  {
    method: "POST",
    pattern: /^\/admin\/setup-link$/,
    handler: async (_request, control) => json(200, await control.issueSetupToken()),
  },
  {
    method: "POST",
    pattern: /^\/admin\/live-content$/,
    handler: async (_request, control) => json(200, await control.liveContent()),
  },
  {
    method: "POST",
    pattern: /^\/admin\/code-deploy\/begin$/,
    handler: async (_request, control) => json(200, await control.beginCodeDeploy()),
  },
  {
    method: "POST",
    pattern: /^\/admin\/code-deploy\/end$/,
    handler: async (request, control) =>
      json(
        200,
        await control.endCodeDeploy(stringField(await readJson(request), "freezeToken") ?? ""),
      ),
  },
  {
    method: "POST",
    pattern: new RegExp(`^${PASSKEY_RESET_PATH}$`),
    handler: async (_request, control, _match, settings) =>
      json(200, await control.resetPasskeys(Date.parse(settings.PASSKEY_RESET_UNTIL ?? ""))),
  },
  {
    method: "GET",
    pattern: new RegExp(`^/review/${PLAN_ID}$`),
    handler: async (_request, control, match) => {
      const { view, edits, previewLink } = await control.review(match[1] ?? "");
      return new Response(reviewPage(view, edits, previewLink), { headers: PAGE_HEADERS });
    },
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/plans/${PLAN_ID}/approve/options$`),
    handler: async (_request, control, match) =>
      json(200, await control.approveOptions(match[1] ?? "")),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/plans/${PLAN_ID}/approve/verify$`),
    handler: async (request, control, match) =>
      json(
        200,
        await control.approveAndPublish(match[1] ?? "", (await readJson(request)).response),
      ),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/plans/${PLAN_ID}/publish/retry$`),
    handler: async (_request, control, match) =>
      json(200, await control.retryPublish(match[1] ?? "")),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/oauth/${CONSENT_HANDLE}/options$`),
    handler: async (request, control, match) =>
      json(
        200,
        await control.consentOptions(
          match[1] ?? "",
          request.headers.get("cf-connecting-ip") ?? "unknown",
        ),
      ),
  },
  {
    method: "GET",
    pattern: /^\/setup$/,
    handler: async () => new Response(setupPage(), { headers: PAGE_HEADERS }),
  },
  {
    method: "POST",
    pattern: /^\/api\/setup\/options$/,
    handler: async (request, control) =>
      json(200, await control.setupOptions(stringField(await readJson(request), "token") ?? "")),
  },
  {
    method: "POST",
    pattern: /^\/api\/setup\/verify$/,
    handler: async (request, control) => {
      const body = await readJson(request);
      return json(
        200,
        await control.setupVerify(
          stringField(body, "token") ?? "",
          body.response,
          stringField(body, "label") ?? "owner passkey",
        ),
      );
    },
  },
  {
    method: "GET",
    pattern: new RegExp(`^${RECOVER_PATH}$`),
    handler: async () => new Response(recoverPage(), { headers: PAGE_HEADERS }),
  },
  {
    method: "GET",
    pattern: /^\/passkeys\/add$/,
    handler: async () => new Response(addPasskeyPage(), { headers: PAGE_HEADERS }),
  },
  {
    method: "POST",
    pattern: /^\/api\/passkeys\/add\/assert\/options$/,
    handler: async (_request, control) => json(200, await control.addPasskeyAssertOptions()),
  },
  {
    method: "POST",
    pattern: /^\/api\/passkeys\/add\/assert\/verify$/,
    handler: async (request, control) =>
      json(200, await control.addPasskeyAssertVerify((await readJson(request)).response)),
  },
  {
    method: "POST",
    pattern: /^\/api\/passkeys\/add\/register\/options$/,
    handler: async (request, control) =>
      json(
        200,
        await control.addPasskeyRegisterOptions(stringField(await readJson(request), "grantId")),
      ),
  },
  {
    method: "POST",
    pattern: /^\/api\/passkeys\/add\/register\/verify$/,
    handler: async (request, control) => {
      const body = await readJson(request);
      return json(
        200,
        await control.addPasskeyRegisterVerify(
          stringField(body, "grantId"),
          body.response,
          stringField(body, "label") ?? "owner passkey",
        ),
      );
    },
  },
];

function gateRefusalResponse(request: Request, env: CmsEnv, settings: Settings): Response | null {
  const refusal = gateRefusal(gateRequestOf(request), {
    origin: env.SITE_ORIGIN,
    setupSecretSha256: settings.SETUP_SECRET_SHA256,
  });
  return refusal === null
    ? null
    : json(refusal.status, { refused: refusal.code, message: refusal.message });
}

async function controlRoutes(request: Request, env: CmsEnv): Promise<Response> {
  const settings = await readSettings(env.DB);
  const refused = gateRefusalResponse(request, env, settings);
  if (refused !== null) return refused;
  const pathname = new URL(request.url).pathname;
  const route = ROUTES.find(
    (candidate) => candidate.method === request.method && candidate.pattern.test(pathname),
  );
  if (route === undefined) return json(404, { refused: "NOT_FOUND", message: "No such route." });
  try {
    return await route.handler(
      request,
      controlFor(env, settings),
      pathname.match(route.pattern) ?? ([] as unknown as RegExpMatchArray),
      settings,
    );
  } catch (error) {
    return refusalResponse(error);
  }
}

async function mcp(request: Request, env: CmsEnv, grantGeneration: number): Promise<Response> {
  let control: SiteControl;
  let admitted: boolean;
  try {
    control = controlFor(env, await readSettings(env.DB));
    admitted = await control.admitsGeneration(grantGeneration);
  } catch (error) {
    return refusalResponse(error);
  }
  if (!admitted) {
    const resourceMetadata = `${env.SITE_ORIGIN}/.well-known/oauth-protected-resource${MCP_PATH}`;
    return new Response(
      JSON.stringify({
        error: "invalid_token",
        error_description: "This connection was made before a passkey reset. Connect again.",
      }),
      {
        status: 401,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "www-authenticate": `Bearer realm="OAuth", resource_metadata="${resourceMetadata}", error="invalid_token", scope="${OAUTH_SCOPE}"`,
        },
      },
    );
  }
  return handleMcp(request, control);
}

async function authorizePage(request: Request, env: CmsEnv): Promise<Response> {
  let authRequest: AuthRequest;
  try {
    authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return new Response(errorPage("This sign-in link does not work", reason), {
      status: 400,
      headers: PAGE_HEADERS,
    });
  }
  const description = await env.OAUTH_PROVIDER.describeConsent(authRequest);
  const transaction = await env.OAUTH_PROVIDER.beginConsent(authRequest);
  const headers = new Headers(PAGE_HEADERS);
  for (const [name, value] of transaction.headers)
    if (name === "set-cookie" || name === "x-frame-options") headers.append(name, value);
  return new Response(consentPage({ handle: transaction.handle, ...description }), { headers });
}

async function finishConsent(
  request: Request,
  env: CmsEnv,
  settings: Settings,
  handle: string,
): Promise<Response> {
  const body = await readJson(request);
  const response =
    typeof body.response === "object" && body.response !== null
      ? (body.response as Record<string, unknown>)
      : null;
  const verified = await controlFor(env, settings).verifyConsentPasskey(handle, response);
  let approved: Awaited<ReturnType<OAuthHelpers["approveConsent"]>>;
  try {
    approved = await env.OAUTH_PROVIDER.approveConsent(request, handle, { scope: [OAUTH_SCOPE] });
  } catch (error) {
    if (!(error instanceof AuthorizationError)) throw error;
    throw new Refusal(
      "CONSENT_UNKNOWN",
      "This sign-in request expired, was already used, or was started in another browser. Start connecting again from your AI app.",
    );
  }
  const props: GrantProps = { generation: verified.generation };
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: approved.request,
    userId: OAUTH_USER_ID,
    metadata: { clientId: approved.request.clientId },
    scope: approved.request.scope,
    props,
  });
  const signedIn = json(200, { redirectTo });
  for (const [name, value] of approved.headers)
    if (name === "set-cookie") signedIn.headers.append(name, value);
  return signedIn;
}

async function revokeAllGrants(env: CmsEnv): Promise<number> {
  let revoked = 0;
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(
      OAUTH_USER_ID,
      cursor === undefined ? {} : { cursor },
    );
    for (const grant of page.items) {
      await env.OAUTH_PROVIDER.revokeGrant(grant.id, OAUTH_USER_ID);
      revoked += 1;
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
  return revoked;
}

async function resetPasskeysAndDisconnectApps(request: Request, env: CmsEnv): Promise<Response> {
  const reset = await controlRoutes(request, env);
  if (!reset.ok) return reset;
  const result = (await reset.json()) as Record<string, unknown>;
  try {
    return json(200, { ...result, revokedAppGrants: await revokeAllGrants(env) });
  } catch (error) {
    return json(502, {
      ...result,
      refused: "APPS_STILL_CONNECTED",
      message: `Passkeys were reset, but disconnecting AI apps failed: ${error instanceof Error ? error.message : String(error)}. Call ${REVOKE_APPS_PATH} again.`,
    });
  }
}

async function recoverAndDisconnectApps(request: Request, env: CmsEnv): Promise<Response> {
  const settings = await readSettings(env.DB);
  const refused = gateRefusalResponse(request, env, settings);
  if (refused !== null) return refused;
  let recovered: Awaited<ReturnType<SiteControl["recoverWithCode"]>>;
  try {
    const code = stringField(await readJson(request), "code") ?? "";
    const client = request.headers.get("cf-connecting-ip") ?? "unknown";
    recovered = await controlFor(env, settings).recoverWithCode(code.trim(), client);
  } catch (error) {
    return refusalResponse(error);
  }
  try {
    return json(200, { ...recovered, revokedAppGrants: await revokeAllGrants(env) });
  } catch (error) {
    console.error(error);
    return json(200, { ...recovered, revokedAppGrants: null });
  }
}

async function disconnectApps(request: Request, env: CmsEnv): Promise<Response> {
  const refused = gateRefusalResponse(request, env, await readSettings(env.DB));
  if (refused !== null) return refused;
  return json(200, { revokedAppGrants: await revokeAllGrants(env) });
}

const defaultHandler = {
  async fetch(request: Request, env: CmsEnv): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname === PASSKEY_RESET_PATH)
      return resetPasskeysAndDisconnectApps(request, env);
    if (request.method === "POST" && pathname === REVOKE_APPS_PATH)
      return disconnectApps(request, env);
    if (request.method === "POST" && pathname === RECOVER_API_PATH)
      return recoverAndDisconnectApps(request, env);
    const consentVerify = pathname.match(CONSENT_VERIFY);
    const isAuthorize = request.method === "GET" && pathname === AUTHORIZE_PATH;
    if (!isAuthorize && !(request.method === "POST" && consentVerify !== null))
      return controlRoutes(request, env);
    const settings = await readSettings(env.DB);
    const refused = gateRefusalResponse(request, env, settings);
    if (refused !== null) return refused;
    try {
      return isAuthorize
        ? await authorizePage(request, env)
        : await finishConsent(request, env, settings, consentVerify?.[1] ?? "");
    } catch (error) {
      if (!isAuthorize) return refusalResponse(error);
      console.error(error);
      return new Response(
        errorPage("This sign-in link does not work", "Start connecting again from your AI app."),
        { status: 500, headers: PAGE_HEADERS },
      );
    }
  },
};

interface GrantProps {
  readonly generation: number;
}

const GENERATION_BEFORE_ANY_RESET = 0;

const apiHandler = {
  fetch(request: Request, env: CmsEnv, ctx: ExecutionContext): Promise<Response> {
    const props = (ctx as ExecutionContext & { props?: Partial<GrantProps> }).props;
    return mcp(request, env, props?.generation ?? GENERATION_BEFORE_ANY_RESET);
  },
};

let provider: { origin: string; instance: OAuthProvider<CmsEnv> } | null = null;

function providerFor(origin: string): OAuthProvider<CmsEnv> {
  if (provider?.origin !== origin) {
    provider = {
      origin,
      instance: new OAuthProvider<CmsEnv>({
        apiRoute: MCP_PATH,
        apiHandler,
        defaultHandler,
        authorizeEndpoint: AUTHORIZE_PATH,
        tokenEndpoint: "/oauth/token",
        clientRegistrationEndpoint: "/oauth/register",
        scopesSupported: [OAUTH_SCOPE],
        requiredScopes: [OAUTH_SCOPE],
        clientIdMetadataDocumentEnabled: true,
        resourceMetadata: { resource: `${origin}${MCP_PATH}`, resource_name: "Owner site" },
      }),
    };
  }
  return provider.instance;
}

function isControlRequest(url: URL, env: CmsEnv): boolean {
  return (
    url.origin === env.SITE_ORIGIN &&
    CONTROL_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
  );
}

async function serveSite(request: Request, env: CmsEnv, url: URL): Promise<Response> {
  const siteHost = workersDevHost(env);
  const previewSecret = isPreviewHost(url.hostname, siteHost)
    ? ((await readSettings(env.DB)).PREVIEW_SECRET ?? "")
    : "";
  return configuration().site.fetch(request, {
    SITE_HOST: siteHost,
    PREVIEW_SECRET: previewSecret,
    CF_VERSION_METADATA: env.CF_VERSION_METADATA,
  });
}

const handler = {
  fetch(request: Request, env: CmsEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!isControlRequest(url, env)) return serveSite(request, env, url);
    return providerFor(env.SITE_ORIGIN).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<CmsEnv>;

/** The site operations for this request, built like the MCP tools' own; for routes mounted around the CMS handler. */
export async function siteControl(env: CmsEnv): Promise<SiteControl> {
  return controlFor(env, await readSettings(env.DB));
}

/** The Worker entry: `export default createCmsWorker({ contentText, selfModulesText })` with both imported as text modules. */
export function createCmsWorker(bundle: CmsBundle): ExportedHandler<CmsEnv> {
  configured = { bundle, site: createSite(bundle.contentText) };
  return handler;
}
