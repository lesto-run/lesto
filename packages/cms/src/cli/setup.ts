import { RECOVERY_CODE_BYTES } from "../config";
import { deploy, siteAlreadyAnswers } from "./deploy";
import { d1Query } from "./d1-query";
import type { CliDeps } from "./deps";
import { cfCall, cfResult, reasons, wranglerToken } from "./rest";
import { putSetting, readStoredSettings } from "./settings";
import {
  isPlaceholder,
  readWranglerConfig,
  writeWranglerConfig,
  type WranglerConfig,
} from "./wrangler-config";

const BUSINESS_NAME = /^[^\r\n]{1,80}$/;
// workers.dev labels are at most 63 characters, and a preview host adds "<8 hex>-" in front of the Worker name.
const WORKER_NAME = /^[a-z0-9][a-z0-9-]{0,53}$/;
const SUBDOMAIN_NOT_REGISTERED = 10007;
const SCRIPT_NOT_FOUND = 10007;
const MISSING_WORKER_SUFFIX = "scope-probe-does-not-exist";
const NO_ACCESS_STATUS = 403;
const PREVIEW_SECRET_BYTES = 32;
const TOKEN_ATTEMPTS = 3;
const SITE_WAIT_MS = 90_000;
const SITE_POLL_MS = 2_000;

export interface SetupOptions {
  readonly businessName: string;
  readonly allowAccountWideToken: boolean;
}

export type SetupResult =
  | {
      readonly kind: "done";
      readonly origin: string;
      readonly setupUrl: string;
      readonly recoveryCode: string;
    }
  | { readonly kind: "already-set-up"; readonly origin: string };

interface Account {
  readonly id: string;
  readonly name: string;
}

interface Resources {
  readonly accountId: string;
  readonly oauth: string;
  readonly workerExists: boolean;
}

export class SetupRefused extends Error {}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function tokenLink(workerName: string): string {
  const keys = encodeURIComponent(JSON.stringify([{ key: "workers_scripts", type: "edit" }]));
  return `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${keys}&name=${encodeURIComponent(`${workerName} site`)}`;
}

export function tokenSteps(workerName: string): string[] {
  return [
    "Make one API token for this site. The site uses it to publish the changes the owner approves.",
    `1. Open ${tokenLink(workerName)}`,
    `2. Keep the Workers Scripts permission. Under its resources, choose "Specified Workers", pick ${workerName}, and give it the Editor role.`,
    "3. Create the token, copy it, and paste it here. It is stored in the site's D1 database, not on this computer.",
  ];
}

export function siteMarkdown(businessName: string): string {
  return `---\nname: ${businessName}\ntagline: Welcome to ${businessName}.\nseoTitle: ${businessName}\nseoDescription: ${businessName} — the new website is on its way.\nnoindex: true\n---\n\nAsk your AI to add your hours, prices, phone number and address here.\n`;
}

export function welcomeMarkdown(businessName: string, today: string): string {
  return `---\ntitle: Welcome\nsummary: The new website of ${businessName}.\npublished: ${today}\n---\n\nThis site is new. Ask your AI to change it.\n`;
}

async function oneAccount(deps: CliDeps, oauth: string, config: WranglerConfig): Promise<Account> {
  const accounts = await cfResult<readonly Account[]>(deps.fetch, oauth, "GET", "/accounts");
  if (accounts.length !== 1) {
    throw new SetupRefused(
      `Your wrangler login sees ${accounts.length} Cloudflare accounts (${accounts.map((account) => account.name).join(", ")}). Log in with a login that has exactly one account: npx wrangler logout, then npx wrangler login.`,
    );
  }
  const account = accounts[0] as Account;
  if (!isPlaceholder(config.account_id) && config.account_id !== account.id)
    throw new SetupRefused(
      `wrangler.jsonc names account ${config.account_id}, but your login is for ${account.id}.`,
    );
  return account;
}

// Finds out what exists, and refuses before creating anything when a name is taken by something this project did not create.
async function preflight(
  deps: CliDeps,
  oauth: string,
  accountId: string,
  config: WranglerConfig,
): Promise<Resources> {
  const base = `/accounts/${accountId}`;
  const d1 = config.d1_databases[0];
  const kv = config.kv_namespaces[0];
  if (d1 === undefined || kv === undefined)
    throw new SetupRefused("wrangler.jsonc needs one D1 database and one KV namespace.");
  if (isPlaceholder(d1.database_id)) {
    const sameName = await cfResult<readonly { name: string }[]>(
      deps.fetch,
      oauth,
      "GET",
      `${base}/d1/database?name=${encodeURIComponent(d1.database_name)}`,
    );
    if (sameName.some((database) => database.name === d1.database_name))
      throw new SetupRefused(
        `A D1 database named ${d1.database_name} already exists in this account. Choose another site name; setup never reuses it.`,
      );
  } else {
    const found = await cfCall(deps.fetch, oauth, "GET", `${base}/d1/database/${d1.database_id}`);
    if (!found.success)
      throw new SetupRefused(
        `wrangler.jsonc names D1 database ${d1.database_id}, which this account does not have (${reasons(found)}).`,
      );
  }
  const namespaces = await listKvNamespaces(deps, oauth, accountId);
  if (isPlaceholder(kv.id)) {
    if (namespaces.some((namespace) => namespace.title === kvTitle(config)))
      throw new SetupRefused(
        `A KV namespace named ${kvTitle(config)} already exists in this account. Choose another site name; setup never reuses it.`,
      );
  } else if (!namespaces.some((namespace) => namespace.id === kv.id)) {
    throw new SetupRefused(
      `wrangler.jsonc names KV namespace ${kv.id}, which this account does not have.`,
    );
  }
  const settings = await cfCall<{ bindings?: readonly { type: string; id?: string }[] }>(
    deps.fetch,
    oauth,
    "GET",
    `${base}/workers/scripts/${config.name}/settings`,
  );
  const workerIsMissing = settings.errors.some((error) => error.code === SCRIPT_NOT_FOUND);
  if (!settings.success && !workerIsMissing)
    throw new Error(
      `Reading the Worker ${config.name} failed: ${reasons(settings)}. Run setup again.`,
    );
  const workerExists = settings.success;
  const boundToOurDatabase = (settings.result?.bindings ?? []).some(
    (binding) => binding.type === "d1" && binding.id === d1.database_id,
  );
  if (workerExists && (isPlaceholder(d1.database_id) || !boundToOurDatabase))
    throw new SetupRefused(
      `A Worker named ${config.name} already exists in this account and is not this site. Choose another site name; setup never overwrites it.`,
    );
  return { accountId, oauth, workerExists };
}

function kvTitle(config: WranglerConfig): string {
  return `${config.name}-oauth`;
}

async function listKvNamespaces(
  deps: CliDeps,
  oauth: string,
  accountId: string,
): Promise<{ id: string; title: string }[]> {
  const found: { id: string; title: string }[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await cfResult<readonly { id: string; title: string }[]>(
      deps.fetch,
      oauth,
      "GET",
      `/accounts/${accountId}/storage/kv/namespaces?per_page=100&page=${page}`,
    );
    found.push(...batch);
    if (batch.length < 100) return found;
  }
}

async function workersSubdomain(
  deps: CliDeps,
  oauth: string,
  accountId: string,
  businessName: string,
): Promise<string> {
  const path = `/accounts/${accountId}/workers/subdomain`;
  const current = await cfCall<{ subdomain?: string | null }>(deps.fetch, oauth, "GET", path);
  const existing = current.result?.subdomain;
  if (current.success && typeof existing === "string" && existing !== "") return existing;
  const notRegistered =
    current.success || current.errors.some((error) => error.code === SUBDOMAIN_NOT_REGISTERED);
  if (!notRegistered)
    throw new Error(`Reading the workers.dev subdomain failed: ${reasons(current)}`);
  const candidate = `${slug(businessName) || "site"}-${deps
    .randomToken(3)
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, "0")}`;
  const created = await cfResult<{ subdomain: string }>(deps.fetch, oauth, "PUT", path, {
    subdomain: candidate,
  });
  deps.log(`Registered the workers.dev subdomain ${created.subdomain} for this account.`);
  return created.subdomain;
}

async function createMissing(
  deps: CliDeps,
  resources: Resources,
  config: WranglerConfig,
): Promise<WranglerConfig> {
  const base = `/accounts/${resources.accountId}`;
  let next = config;
  const d1 = config.d1_databases[0];
  if (d1 !== undefined && isPlaceholder(d1.database_id)) {
    const created = await cfResult<{ uuid: string }>(
      deps.fetch,
      resources.oauth,
      "POST",
      `${base}/d1/database`,
      { name: d1.database_name },
    );
    next = { ...next, d1_databases: [{ ...d1, database_id: created.uuid }] };
    writeWranglerConfig(deps, deps.configPath, next);
    deps.log(`Created D1 database ${d1.database_name}.`);
  }
  const kv = config.kv_namespaces[0];
  if (kv !== undefined && isPlaceholder(kv.id)) {
    const created = await cfResult<{ id: string }>(
      deps.fetch,
      resources.oauth,
      "POST",
      `${base}/storage/kv/namespaces`,
      { title: kvTitle(config) },
    );
    next = { ...next, kv_namespaces: [{ ...kv, id: created.id }] };
    writeWranglerConfig(deps, deps.configPath, next);
    deps.log(`Created KV namespace ${kvTitle(config)}.`);
  }
  return next;
}

async function hasPinnedPasskey(deps: CliDeps): Promise<boolean> {
  const tables = await d1Query<{ name: string }>(
    deps,
    deps.configPath,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1",
    ["kv"],
  );
  if (tables.length === 0) return false;
  const rows = await d1Query<{ value: string }>(
    deps,
    deps.configPath,
    "SELECT value FROM kv WHERE key = ?1",
    ["state"],
  );
  const state =
    rows[0] === undefined ? {} : (JSON.parse(rows[0].value) as { credentials?: unknown[] });
  return (state.credentials?.length ?? 0) > 0;
}

export interface TokenCheck {
  readonly ok: boolean;
  readonly reason: string;
  readonly accountWide: boolean;
}

// The site token must be live and able to deploy this Worker; a token that can also list every Worker is account-wide.
export async function checkSiteToken(
  deps: Pick<CliDeps, "fetch">,
  token: string,
  accountId: string,
  workerName: string,
): Promise<TokenCheck> {
  const accountVerify = await cfCall<{ status?: string }>(
    deps.fetch,
    token,
    "GET",
    `/accounts/${accountId}/tokens/verify`,
  );
  const verified = accountVerify.success
    ? accountVerify
    : await cfCall<{ status?: string }>(deps.fetch, token, "GET", "/user/tokens/verify");
  if (!verified.success || verified.result?.status !== "active")
    return {
      ok: false,
      reason: `Cloudflare does not accept this token (${reasons(verified)}).`,
      accountWide: false,
    };
  const deployments = await cfCall(
    deps.fetch,
    token,
    "GET",
    `/accounts/${accountId}/workers/scripts/${workerName}/deployments`,
  );
  if (!deployments.success)
    return {
      ok: false,
      reason: `This token cannot see the Worker ${workerName} (${reasons(deployments)}). Give it Workers Scripts edit on that Worker.`,
      accountWide: false,
    };
  // Measured 2026-12-11: for a Worker that does not exist, a per-Worker token gets 403 ("No access") and an
  // account-wide token gets 404 code 10007. A scoped token's script list is filtered, so listing proves nothing.
  const missingWorker = await cfCall(
    deps.fetch,
    token,
    "GET",
    `/accounts/${accountId}/workers/scripts/${workerName}-${MISSING_WORKER_SUFFIX}/deployments`,
  );
  const accountWide = missingWorker.errors.some((error) => error.code === SCRIPT_NOT_FOUND);
  const scoped = missingWorker.status === NO_ACCESS_STATUS;
  if (!accountWide && !scoped)
    return {
      ok: false,
      reason: `Could not tell whether this token is scoped to one Worker (${reasons(missingWorker)}). Try again.`,
      accountWide: false,
    };
  return { ok: true, reason: "", accountWide };
}

async function siteToken(
  deps: CliDeps,
  options: SetupOptions,
  accountId: string,
  workerName: string,
  stored: string | undefined,
): Promise<void> {
  if (stored !== undefined && (await checkSiteToken(deps, stored, accountId, workerName)).ok) {
    deps.log("The site's API token is already set and works.");
    return;
  }
  for (const line of tokenSteps(workerName)) deps.log(line);
  for (let attempt = 1; attempt <= TOKEN_ATTEMPTS; attempt += 1) {
    const token = (await deps.prompt("API token (Enter alone to stop): ")).trim();
    if (token === "") break;
    const check = await checkSiteToken(deps, token, accountId, workerName);
    if (check.ok && check.accountWide && !options.allowAccountWideToken) {
      deps.log(
        `This token can change every Worker in the account. Make one for ${workerName} only (step 2), or rerun with --account-wide-token to accept the wider scope.`,
      );
      continue;
    }
    if (check.ok) {
      await putSetting(deps, deps.configPath, "CF_API_TOKEN", token);
      deps.log(
        check.accountWide
          ? "Stored the token (account-wide, as you chose)."
          : `Stored the token (scoped to ${workerName}).`,
      );
      return;
    }
    deps.log(check.reason);
  }
  throw new SetupRefused(
    `No working API token yet. Make one (the link above), then run bun run setup again; it continues from here. The Worker ${workerName} is deployed, so the token can name it.`,
  );
}

async function waitForSite(deps: CliDeps, origin: string): Promise<void> {
  const deadline = deps.now() + SITE_WAIT_MS;
  while (!(await siteAlreadyAnswers(deps, origin))) {
    if (deps.now() >= deadline)
      throw new Error(
        `${origin} did not answer within ${SITE_WAIT_MS / 1000} s. Run bun run setup again.`,
      );
    await deps.sleep(SITE_POLL_MS);
  }
}

async function postAdmin(
  deps: CliDeps,
  origin: string,
  path: string,
  secret: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await deps.fetch(`${origin}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

// From an empty Cloudflare account (with the developer's wrangler login) to a live, noindex site with a passkey setup
// link. Each run finishes what an earlier run left; it never creates a second copy of anything.
export async function setup(deps: CliDeps, options: SetupOptions): Promise<SetupResult> {
  const businessName = options.businessName.trim();
  if (!BUSINESS_NAME.test(businessName))
    throw new SetupRefused(
      'Usage: bun run setup "Business Name" (one line, at most 80 characters).',
    );
  let config = readWranglerConfig(deps, deps.configPath);
  if (!WORKER_NAME.test(config.name))
    throw new SetupRefused(
      `The Worker name ${config.name} in wrangler.jsonc must be lowercase letters, digits and dashes, at most 54 characters.`,
    );
  const oauth = wranglerToken(deps.exec);
  const account = await oneAccount(deps, oauth, config);
  const resources = await preflight(deps, oauth, account.id, config);
  config = await createMissing(deps, resources, config);
  const subdomain = await workersSubdomain(deps, oauth, account.id, businessName);
  const origin = `https://${config.name}.${subdomain}.workers.dev`;
  config = {
    ...config,
    account_id: account.id,
    vars: {
      ...config.vars,
      SITE_ORIGIN: origin,
      CF_ACCOUNT_ID: account.id,
      SITE_WORKER_NAME: config.name,
      SITE_SUBDOMAIN: subdomain,
    },
  };
  writeWranglerConfig(deps, deps.configPath, config);

  if (await hasPinnedPasskey(deps)) {
    deps.log(
      `This site is set up already: ${origin}. Lost the passkey? Open ${origin}/recover with the recovery code.`,
    );
    return { kind: "already-set-up", origin };
  }
  const recoveryCode = deps.randomToken(RECOVERY_CODE_BYTES);
  await putSetting(deps, deps.configPath, "SETUP_SECRET", recoveryCode);
  const stored = await readStoredSettings(deps, deps.configPath);
  if (!stored.has("PREVIEW_SECRET"))
    await putSetting(
      deps,
      deps.configPath,
      "PREVIEW_SECRET",
      deps.randomToken(PREVIEW_SECRET_BYTES),
    );
  if (!resources.workerExists) await deploy(deps, { first: true, setupSecret: recoveryCode });
  await siteToken(deps, options, account.id, config.name, stored.get("CF_API_TOKEN"));
  await waitForSite(deps, origin);

  const today = new Date(deps.now()).toISOString().slice(0, 10);
  const boot = await postAdmin(deps, origin, "/admin/bootstrap", recoveryCode, {
    files: {
      "content/site/site.md": siteMarkdown(businessName),
      "content/posts/welcome.md": welcomeMarkdown(businessName, today),
    },
  });
  if (boot.status !== 200 && boot.json.refused !== "ALREADY_SET_UP")
    throw new Error(
      `The first version did not go live (${boot.status}): ${JSON.stringify(boot.json)}`,
    );
  const link = await postAdmin(deps, origin, "/admin/setup-link", recoveryCode, {});
  if (link.status !== 200)
    throw new Error(
      `The passkey setup link was refused (${link.status}): ${JSON.stringify(link.json)}`,
    );
  return { kind: "done", origin, setupUrl: String(link.json.setupUrl), recoveryCode };
}
