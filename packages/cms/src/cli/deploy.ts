import { join } from "node:path";

import { CONTENT_MODULE, SELF_MODULES } from "../cloudflare";
import { REQUIRED_SETTINGS, type SettingName } from "../d1";
import { sha256Hex } from "../passkey";
import { d1Query } from "./d1-query";
import type { CliDeps } from "./deps";
import { selfCode } from "./self-copy";
import { readStoredSettings } from "./settings";
import { readWranglerConfig } from "./wrangler-config";

const LEGACY_WORKER_SECRETS = [
  "CF_API_TOKEN",
  "SETUP_SECRET",
  "PREVIEW_SECRET",
  "PASSKEY_RESET_UNTIL",
];
const LEGACY_RAW_SETUP_SECRET_ROW = "SETUP_SECRET";
// A per-Worker API token can only be made once the Worker exists, so the first deploy runs without it.
export const FIRST_DEPLOY_SETTINGS: readonly SettingName[] = [
  "SETUP_SECRET_SHA256",
  "PREVIEW_SECRET",
];
const SETUP_WRITES = new Set(["wrangler.jsonc"]);

export interface DeployOptions {
  readonly first: boolean;
  readonly setupSecret: string;
}

function gitHead(deps: CliDeps): string | null {
  try {
    return deps.exec("git", ["rev-parse", "--short", "HEAD"]).trim();
  } catch {
    return null;
  }
}

// The deploy message names the commit, so only setup's own wrangler.jsonc write may differ from it.
function uncommittedChanges(deps: CliDeps): string[] {
  return deps
    .exec("git", ["status", "--porcelain", "--", "."])
    .split("\n")
    .filter((line) => line.trim() !== "")
    .filter((line) => !SETUP_WRITES.has(line.slice(3).trim().split("/").at(-1) ?? ""));
}

async function admin(
  deps: CliDeps,
  origin: string,
  path: string,
  setupSecret: string,
  body: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await deps.fetch(`${origin}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${setupSecret}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as Record<string, unknown>;
  if (response.status !== 200)
    throw new Error(`${path} failed (${response.status}): ${JSON.stringify(answer)}`);
  return answer;
}

// A site that is already deployed answers its admin route with JSON (a refusal without the secret).
export async function siteAlreadyAnswers(
  deps: Pick<CliDeps, "fetch">,
  origin: string,
): Promise<boolean> {
  try {
    const response = await deps.fetch(`${origin}/admin/live-content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const answer = (await response.json()) as Record<string, unknown>;
    return "refused" in answer || "versionId" in answer;
  } catch {
    return false;
  }
}

function legacyWorkerSecrets(deps: CliDeps, configPath: string, first: boolean): string[] {
  try {
    const listed = JSON.parse(
      deps.exec("npx", ["wrangler", "secret", "list", "--config", configPath]),
    ) as { name: string }[];
    return listed
      .map((secret) => secret.name)
      .filter((name) => LEGACY_WORKER_SECRETS.includes(name));
  } catch (error) {
    const workerMayNotExistYet = first;
    if (workerMayNotExistYet) return [];
    throw error;
  }
}

// Deploys new code without changing what the site says: inside a code-deploy freeze (no plan uploads, no approval
// publishes), bundle, write the self copy, carry the live content, deploy.
export async function deploy(deps: CliDeps, options: DeployOptions): Promise<void> {
  const configPath = deps.configPath;
  const config = readWranglerConfig(deps, configPath);
  const origin = config.vars.SITE_ORIGIN;
  const head = gitHead(deps);
  if (head !== null) {
    const dirty = uncommittedChanges(deps);
    if (dirty.length > 0)
      throw new Error(
        `Commit first: the deploy message names ${head}, but these files changed:\n${dirty.join("\n")}`,
      );
  }
  const message = `${head ?? "uncommitted"} ${options.first ? "first deploy" : "code deploy"}`;

  const stored = await readStoredSettings(deps, configPath);
  const needed = options.first ? FIRST_DEPLOY_SETTINGS : REQUIRED_SETTINGS;
  const missing = needed.filter((name) => !stored.has(name));
  if (missing.length > 0)
    throw new Error(
      `Set these first with bun run secret -- <NAME> (SETUP_SECRET for SETUP_SECRET_SHA256): ${missing.join(", ")}`,
    );
  if (options.first && (await siteAlreadyAnswers(deps, origin)))
    throw new Error(
      `${origin} already runs this site. A first deploy would replace its content; use bun run deploy.`,
    );
  if (!options.first && sha256Hex(options.setupSecret) !== stored.get("SETUP_SECRET_SHA256"))
    throw new Error(
      "SETUP_SECRET does not match the one stored in D1; the freeze could not be ended after the deploy.",
    );

  const dist = join(deps.root, "dist");
  deps.exec("npx", [
    "wrangler",
    "deploy",
    "--config",
    configPath,
    "--dry-run",
    "--outdir",
    dist,
    "--message",
    message,
  ]);
  const self = selfCode(config, dist, deps.listDir(dist), (path) => deps.readText(path) ?? "");
  deps.writeText(join(dist, SELF_MODULES), JSON.stringify(self));
  deps.log(`wrote ${SELF_MODULES}: ${self.modules.map((module) => module.name).join(", ")}`);

  // Runs right after the deploy: the old code that read these is gone, and the version just deployed is the latest,
  // which is when wrangler allows a secret change.
  const deployThenDropLegacySecrets = async () => {
    const legacy = legacyWorkerSecrets(deps, configPath, options.first);
    deps.log(
      deps.exec("npx", [
        "wrangler",
        "deploy",
        join(dist, "worker.js"),
        "--no-bundle",
        "--config",
        configPath,
        "--message",
        message,
      ]),
    );
    await d1Query(deps, configPath, "DELETE FROM settings WHERE name = ?1", [
      LEGACY_RAW_SETUP_SECRET_ROW,
    ]);
    for (const name of legacy) {
      deps.exec("npx", ["wrangler", "secret", "delete", name, "--config", configPath], {
        input: "y\n",
      });
      deps.log(`deleted the old Worker secret ${name}; it now lives in D1`);
    }
  };

  if (options.first) {
    await deployThenDropLegacySecrets();
    return;
  }
  const frozen = await admin(deps, origin, "/admin/code-deploy/begin", options.setupSecret);
  try {
    deps.writeText(join(dist, CONTENT_MODULE), String(frozen.contentJson));
    deps.log(
      `frozen until ${String(frozen.until)}; carrying the live content of version ${String(frozen.versionId)}`,
    );
    await deployThenDropLegacySecrets();
  } finally {
    await admin(deps, origin, "/admin/code-deploy/end", options.setupSecret, {
      freezeToken: frozen.freezeToken,
    });
    deps.log("freeze ended");
  }
}
