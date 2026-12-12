import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "vitest";

import { d1Query } from "../src/cli/d1-query";
import { deploy } from "../src/cli/deploy";
import { storedSetting } from "../src/cli/settings";
import { setup, SetupRefused, tokenLink } from "../src/cli/setup";
import { sha256Hex } from "../src/passkey";
import { BLIND_TOKEN, FakeAccount, SCOPED_TOKEN, WIDE_TOKEN } from "./cli-fakes";

const OPTIONS = { businessName: "Anaheim Heating", allowAccountWideToken: false };

function refused(pattern: RegExp) {
  return (error: unknown) => error instanceof SetupRefused && pattern.test(error.message);
}

test("setup takes an empty account to a live noindex site, a passkey setup link and a recovery code", async () => {
  const account = new FakeAccount();
  account.answers = [SCOPED_TOKEN];
  const result = await setup(account.deps(), OPTIONS);
  assert.equal(result.kind, "done");
  if (result.kind !== "done") return;
  const config = account.config();
  assert.equal(config.account_id, "acc123");
  assert.equal(config.d1_databases[0]?.database_id, "d1-1");
  assert.equal(config.kv_namespaces[0]?.id, "kv-1");
  assert.match(config.vars.SITE_SUBDOMAIN, /^anaheim-heating-/);
  assert.equal(
    config.vars.SITE_ORIGIN,
    `https://my-site.${config.vars.SITE_SUBDOMAIN}.workers.dev`,
  );
  assert.equal(result.origin, config.vars.SITE_ORIGIN);
  assert.equal(result.setupUrl, `${config.vars.SITE_ORIGIN}/setup#token`);
  assert.ok(account.files.get("/site/wrangler.jsonc")?.startsWith("// One Worker per site."));
  assert.deepEqual(account.created, [
    "d1 my-site",
    "kv my-site-oauth",
    `subdomain ${config.vars.SITE_SUBDOMAIN}`,
    "worker my-site",
  ]);
  const settings = account.settings();
  assert.equal(settings.get("SETUP_SECRET_SHA256"), sha256Hex(result.recoveryCode));
  assert.equal(settings.get("CF_API_TOKEN"), SCOPED_TOKEN);
  assert.ok((settings.get("PREVIEW_SECRET") ?? "").length > 10);
  const files = (account.bootstraps[0] as { files: Record<string, string> }).files;
  assert.match(
    files["content/site/site.md"] ?? "",
    /^---\nname: Anaheim Heating\n[\s\S]*noindex: true\n---\n\nAsk your AI to add your hours/,
  );
  assert.match(files["content/posts/welcome.md"] ?? "", /published: 2026-12-11/);
});

test("setup uses the account's workers.dev subdomain when it has one", async () => {
  const account = new FakeAccount();
  account.subdomain = "owner-sub";
  account.answers = [SCOPED_TOKEN];
  const result = await setup(account.deps(), OPTIONS);
  assert.equal(result.origin, "https://my-site.owner-sub.workers.dev");
  assert.ok(!account.created.some((line) => line.startsWith("subdomain")));
});

test("setup refuses a login with more than one account, before it creates anything", async () => {
  const account = new FakeAccount();
  account.accounts = [...account.accounts, { id: "other", name: "Other" }];
  await assert.rejects(setup(account.deps(), OPTIONS), refused(/sees 2 Cloudflare accounts/));
  assert.deepEqual(account.created, []);
});

test("setup never overwrites a Worker, D1 database or KV namespace it did not create", async () => {
  const worker = new FakeAccount();
  worker.workers.set("my-site", { d1Id: "someone-elses", deployed: true });
  await assert.rejects(
    setup(worker.deps(), OPTIONS),
    refused(/Worker named my-site already exists/),
  );
  assert.deepEqual(worker.created, []);

  const database = new FakeAccount();
  database.databases.set("theirs", { name: "my-site", db: new DatabaseSync(":memory:") });
  await assert.rejects(setup(database.deps(), OPTIONS), refused(/D1 database named my-site/));
  assert.deepEqual(database.created, []);

  const namespace = new FakeAccount();
  namespace.namespaces.set("theirs", "my-site-oauth");
  await assert.rejects(
    setup(namespace.deps(), OPTIONS),
    refused(/KV namespace named my-site-oauth/),
  );
  assert.deepEqual(namespace.created, []);
});

test("a rerun after a stopped setup finishes it and creates nothing twice", async () => {
  const account = new FakeAccount();
  account.answers = ["not-a-token", "still-not", "nope"];
  await assert.rejects(setup(account.deps(), OPTIONS), refused(/No working API token yet/));
  assert.deepEqual(account.created.length, 4);
  assert.equal(account.bootstraps.length, 0);

  account.answers = [SCOPED_TOKEN];
  const result = await setup(account.deps(), OPTIONS);
  assert.equal(result.kind, "done");
  assert.equal(account.created.length, 4);
  assert.equal(account.bootstraps.length, 1);
});

test("a rerun after the bootstrap but before the passkey prints a new link and a new recovery code", async () => {
  const account = new FakeAccount();
  account.answers = [SCOPED_TOKEN];
  const first = await setup(account.deps(), OPTIONS);
  const second = await setup(account.deps(), OPTIONS);
  assert.equal(second.kind, "done");
  if (first.kind !== "done" || second.kind !== "done") return;
  assert.notEqual(second.recoveryCode, first.recoveryCode);
  assert.equal(account.settings().get("SETUP_SECRET_SHA256"), sha256Hex(second.recoveryCode));
  assert.equal(account.created.length, 4);
});

test("a rerun on a site whose owner pinned a passkey changes nothing", async () => {
  const account = new FakeAccount();
  account.answers = [SCOPED_TOKEN];
  await setup(account.deps(), OPTIONS);
  account.pinPasskey();
  const before = account.settings().get("SETUP_SECRET_SHA256");
  const again = await setup(account.deps(), OPTIONS);
  assert.equal(again.kind, "already-set-up");
  assert.equal(account.settings().get("SETUP_SECRET_SHA256"), before);
  assert.match(account.logs.at(-1) ?? "", /\/recover/);
});

test("an account-wide token is refused unless the developer accepts the wider scope", async () => {
  const account = new FakeAccount();
  account.answers = [WIDE_TOKEN, WIDE_TOKEN, WIDE_TOKEN];
  await assert.rejects(setup(account.deps(), OPTIONS), refused(/No working API token yet/));
  assert.ok(account.logs.some((line) => /every Worker in the account/.test(line)));

  const accepted = new FakeAccount();
  accepted.answers = [WIDE_TOKEN];
  await setup(accepted.deps(), { ...OPTIONS, allowAccountWideToken: true });
  assert.equal(accepted.settings().get("CF_API_TOKEN"), WIDE_TOKEN);
});

test("an empty answer stops setup at the token step, and the Worker is already deployed for the token to name", async () => {
  const account = new FakeAccount();
  account.answers = [""];
  await assert.rejects(setup(account.deps(), OPTIONS), refused(/Worker my-site is deployed/));
  assert.deepEqual(account.created.at(-1), "worker my-site");
  assert.equal(account.answers.length, 0);
});

test("a token that cannot reach this Worker is refused with the reason", async () => {
  const account = new FakeAccount();
  account.answers = [BLIND_TOKEN, SCOPED_TOKEN];
  await setup(account.deps(), OPTIONS);
  assert.ok(account.logs.some((line) => /cannot see the Worker my-site/.test(line)));
  assert.equal(account.settings().get("CF_API_TOKEN"), SCOPED_TOKEN);
});

test("setup refuses a business name that would break the site file", async () => {
  const account = new FakeAccount();
  await assert.rejects(
    setup(account.deps(), { ...OPTIONS, businessName: "Two\nlines" }),
    refused(/one line/),
  );
  await assert.rejects(
    setup(account.deps(), { ...OPTIONS, businessName: "  " }),
    refused(/one line/),
  );
});

test("the token link prefills Workers Scripts edit and names the token after the site", () => {
  const link = new URL(tokenLink("my-site"));
  assert.equal(link.origin, "https://dash.cloudflare.com");
  assert.equal(link.searchParams.get("to"), "/:account/api-tokens");
  assert.deepEqual(JSON.parse(link.searchParams.get("permissionGroupKeys") ?? ""), [
    { key: "workers_scripts", type: "edit" },
  ]);
  assert.equal(link.searchParams.get("name"), "my-site site");
});

test("a first deploy refuses when the site already answers", async () => {
  const account = new FakeAccount();
  account.answers = [SCOPED_TOKEN];
  await setup(account.deps(), OPTIONS);
  await assert.rejects(
    deploy(account.deps(), { first: true, setupSecret: "" }),
    /already runs this site/,
  );
});

test("a deploy refuses uncommitted code, but not setup's own wrangler.jsonc", async () => {
  const account = new FakeAccount();
  account.dirtyFiles = ["wrangler.jsonc"];
  account.answers = [SCOPED_TOKEN];
  assert.equal((await setup(account.deps(), OPTIONS)).kind, "done");
  account.dirtyFiles = ["src/worker.ts"];
  await assert.rejects(deploy(account.deps(), { first: false, setupSecret: "x" }), /Commit first/);
});

test("a D1 statement that failed inside a successful request is an error", async () => {
  const account = new FakeAccount();
  account.answers = [SCOPED_TOKEN];
  await setup(account.deps(), OPTIONS);
  account.failStatementWith = "no such table: settingz";
  await assert.rejects(
    d1Query(account.deps(), "/site/wrangler.jsonc", "SELECT * FROM settingz"),
    /no such table: settingz/,
  );
});

test("a setting with whitespace at either end is refused", () => {
  assert.throws(() => storedSetting("CF_API_TOKEN", "abc "), /whitespace/);
  assert.throws(() => storedSetting("CF_API_TOKEN", " abc"), /whitespace/);
  assert.throws(() => storedSetting("NOPE", "abc"), /Usage/);
  assert.deepEqual(storedSetting("SETUP_SECRET", "abc"), {
    name: "SETUP_SECRET_SHA256",
    value: sha256Hex("abc"),
  });
});

test("a failed read of the Worker stops setup instead of reading as no Worker", async () => {
  const account = new FakeAccount();
  account.workers.set("my-site", { d1Id: "someone-elses", deployed: true });
  account.settingsFailsWith500 = true;
  await assert.rejects(setup(account.deps(), OPTIONS), /Reading the Worker my-site failed/);
  assert.deepEqual(account.created, []);
});

test("a scope probe that fails is never read as a scoped token", async () => {
  const account = new FakeAccount();
  account.scopeProbeFailsWith500 = true;
  account.answers = [SCOPED_TOKEN];
  await assert.rejects(setup(account.deps(), OPTIONS), refused(/No working API token yet/));
  assert.ok(account.logs.some((line) => /could not tell whether this token/i.test(line)));
  assert.equal(account.settings().get("CF_API_TOKEN"), undefined);
});
