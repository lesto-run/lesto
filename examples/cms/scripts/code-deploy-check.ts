// Live check: a code deploy (scripts/deploy.ts) makes a new live version that carries the live content byte for byte,
// which is the condition for planning to adopt it. Usage: SETUP_SECRET=... node scripts/code-deploy-check.ts <evidence.jsonl>
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { readFileSync } from "node:fs";

import { parseWranglerConfig } from "@lesto/cms/cli";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [evidencePath = ""] = process.argv.slice(2);
const origin = parseWranglerConfig(readFileSync(process.env.WRANGLER_CONFIG ?? join(ROOT, "wrangler.jsonc"), "utf8")).vars.SITE_ORIGIN;

async function liveContent(): Promise<{ status: number; versionId?: string; contentJson?: string }> {
  const response = await fetch(`${origin}/admin/live-content`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.SETUP_SECRET ?? ""}`, "content-type": "application/json" },
    body: "{}",
  });
  return { status: response.status, ...((await response.json()) as { versionId?: string; contentJson?: string }) };
}

const before = await liveContent();
const started = Date.now();
execFileSync("bun", ["scripts/deploy.ts"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"], env: process.env });
let after = await liveContent();
while ((after.status !== 200 || after.versionId === before.versionId) && Date.now() - started < 120_000) {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  after = await liveContent();
}
const ok = before.status === 200 && after.status === 200 && after.versionId !== before.versionId && after.contentJson === before.contentJson;
const line = {
  step: "a code deploy makes a new live version with the live content unchanged (so planning adopts it)",
  ok,
  before: before.versionId,
  after: after.versionId,
  sameContent: after.contentJson === before.contentJson,
  contentBytes: before.contentJson?.length,
  ms: Date.now() - started,
};
appendFileSync(evidencePath, `${JSON.stringify(line)}\n`);
console.log(`${ok ? "PASS" : "FAIL"} ${JSON.stringify(line)}`);
process.exit(ok ? 0 : 1);
