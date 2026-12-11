// Deploys new code to the one site Worker without changing what the site says: inside a code-deploy freeze (no plan
// uploads, no approval publishes), bundle, write the self copy, take the live content from the live version, deploy.
// It refuses until D1 holds CF_API_TOKEN, SETUP_SECRET and PREVIEW_SECRET (npm run secret), and it deletes old Worker
// secrets with those names, so a site that kept them as Worker secrets migrates in one deploy.
// Usage: SETUP_SECRET=... bun scripts/deploy.ts    (a site that is already set up)
//        bun scripts/deploy.ts --first             (a new Worker: ships the placeholder content)
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CONTENT_MODULE, REQUIRED_SETTINGS, SETTINGS_TABLE_SQL, sha256Hex } from "@lesto/cms/ops";
import { d1Query } from "./d1-api";
import { readWranglerConfig } from "./wrangler-config";

const LEGACY_WORKER_SECRETS = ["CF_API_TOKEN", "SETUP_SECRET", "PREVIEW_SECRET", "PASSKEY_RESET_UNTIL"];
const LEGACY_RAW_SETUP_SECRET_ROW = "SETUP_SECRET";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = process.env.WRANGLER_CONFIG ?? join(ROOT, "wrangler.jsonc");
const DIST = join(ROOT, "dist");
const isFirstDeploy = process.argv.includes("--first");

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

async function admin(path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${readWranglerConfig(CONFIG).vars.SITE_ORIGIN}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.SETUP_SECRET ?? ""}`, "content-type": "application/json" },
    body: "{}",
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (response.status !== 200) throw new Error(`${path} failed (${response.status}): ${JSON.stringify(body)}`);
  return body;
}

const head = run("git", ["rev-parse", "--short", "HEAD"]).trim();
const dirty = run("git", ["status", "--porcelain", "--", "."]).trim();
if (dirty !== "") throw new Error(`Commit first: the deploy message names ${head}, but these files changed:\n${dirty}`);
const message = `${head} ${isFirstDeploy ? "first deploy" : "code deploy"}`;

await d1Query(CONFIG, SETTINGS_TABLE_SQL);
const stored = new Map((await d1Query<{ name: string; value: string }>(CONFIG, "SELECT name, value FROM settings")).map((row) => [row.name, row.value]));
const missing = REQUIRED_SETTINGS.filter((name) => !stored.has(name));
if (missing.length > 0) throw new Error(`Set these first with npm run secret -- <NAME> (SETUP_SECRET for SETUP_SECRET_SHA256): ${missing.join(", ")}`);
if (!isFirstDeploy && sha256Hex(process.env.SETUP_SECRET ?? "") !== stored.get("SETUP_SECRET_SHA256")) {
  throw new Error("SETUP_SECRET does not match the one stored in D1; the freeze could not be ended after the deploy.");
}

function legacyWorkerSecrets(): string[] {
  try {
    const listed = JSON.parse(run("npx", ["wrangler", "secret", "list", "--config", CONFIG])) as { name: string }[];
    return listed.map((secret) => secret.name).filter((name) => LEGACY_WORKER_SECRETS.includes(name));
  } catch (error) {
    const workerMayNotExistYet = isFirstDeploy;
    if (workerMayNotExistYet) return [];
    throw error;
  }
}

// Runs right after the deploy: the old code that read these is gone, and the version just deployed is the latest,
// which is when wrangler allows a secret change.
async function deployThenDropLegacySecrets(): Promise<void> {
  const legacy = legacyWorkerSecrets();
  console.log(run("npx", ["wrangler", "deploy", join(DIST, "worker.js"), "--no-bundle", "--config", CONFIG, "--message", message]));
  await d1Query(CONFIG, "DELETE FROM settings WHERE name = ?1", [LEGACY_RAW_SETUP_SECRET_ROW]);
  for (const name of legacy) {
    execFileSync("npx", ["wrangler", "secret", "delete", name, "--config", CONFIG], { cwd: ROOT, input: "y\n", stdio: ["pipe", "ignore", "inherit"] });
    console.log(`deleted the old Worker secret ${name}; it now lives in D1`);
  }
}

run("npx", ["wrangler", "deploy", "--config", CONFIG, "--dry-run", "--outdir", DIST, "--message", message]);
console.log(run("bun", ["scripts/self-copy.ts", DIST, CONFIG]).trim());

if (isFirstDeploy) {
  await deployThenDropLegacySecrets();
} else {
  const frozen = await admin("/admin/code-deploy/begin");
  try {
    writeFileSync(join(DIST, CONTENT_MODULE), String(frozen.contentJson));
    console.log(`frozen until ${frozen.until}; carrying the live content of version ${frozen.versionId}`);
    await deployThenDropLegacySecrets();
  } finally {
    await admin("/admin/code-deploy/end");
    console.log("freeze ended");
  }
}
