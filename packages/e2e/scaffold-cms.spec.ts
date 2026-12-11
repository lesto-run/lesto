import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { run } from "./dev-harness";
import { linkWorkspaceInto } from "./link-workspace";

/**
 * The `cms` template's first minutes, short of Cloudflare: `create-lesto --template cms` writes the project, it
 * type-checks against the in-repo `@lesto/cms`, and wrangler bundles the Worker the way `bun run deploy` does.
 * The live half (setup against a real account, the passkey, the AI connector) needs a Cloudflare login and stays a
 * manual run of the README's five steps.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CREATE_LESTO_BIN = join(REPO_ROOT, "packages", "create-lesto", "src", "bin.ts");
const APP_NAME = "scaffold-cms-site";

test.describe.configure({ mode: "serial" });

let workspace: string;
let appDir: string;

test.beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "lesto-scaffold-cms-"));
  appDir = join(workspace, APP_NAME);
  await run(
    "bun",
    [CREATE_LESTO_BIN, APP_NAME, "--template", "cms", "--local", "--no-install", "--no-git"],
    workspace,
  );
  await linkWorkspaceInto(appDir, REPO_ROOT);
});

test.afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

test("the scaffolded cms project type-checks against @lesto/cms", async () => {
  await run("bunx", ["tsc", "--noEmit"], appDir);
});

test("wrangler bundles the scaffolded Worker with its two text modules", async () => {
  const dist = join(appDir, "dist");
  await run(
    "bunx",
    [
      "wrangler",
      "deploy",
      "--dry-run",
      "--outdir",
      dist,
      "--config",
      join(appDir, "wrangler.jsonc"),
    ],
    appDir,
  );
  const bundle = await readFile(join(dist, "worker.js"), "utf8");
  expect(bundle).toContain("createCmsWorker");
  expect(await readFile(join(dist, "content.txt"), "utf8")).toContain('"noindex":"true"');
});
