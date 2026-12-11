import assert from "node:assert/strict";
import { test } from "vitest";

import { LOCK_LEASE_MS } from "../src/config";
import { SiteControl } from "../src/core";
import { D1Site, LeaseLostError, readSettings } from "../src/d1";
import { Refusal } from "../src/refusal";
import { FakeCloudflare, NOT_LIVE, ORIGIN, PREVIEW_SECRET, SITE_MD, WELCOME_MD } from "./fakes";
import { SqliteD1 } from "./sqlite-d1";

const noop = (): void => {};

test("stored values round-trip through D1", async () => {
  const site = new D1Site(new SqliteD1().asD1());
  await site.lock(() => site.storage.put("state", { releases: [{ versionId: "v1" }], plans: {} }));
  assert.deepEqual(await site.storage.get("state"), { releases: [{ versionId: "v1" }], plans: {} });
  assert.equal(await site.storage.get("missing"), undefined);
});

test("settings come from D1, and a setting nobody set reads as null", async () => {
  const fake = new SqliteD1();
  assert.equal((await readSettings(fake.asD1())).SETUP_SECRET_SHA256, null);
  fake.db
    .prepare(
      "INSERT INTO settings (name, value) VALUES ('SETUP_SECRET_SHA256', 'one'), ('SETUP_SECRET', 'raw'), ('NOT_A_SETTING', 'x')",
    )
    .run();
  const settings = await readSettings(fake.asD1());
  assert.deepEqual(settings, {
    CF_API_TOKEN: null,
    SETUP_SECRET_SHA256: "one",
    PREVIEW_SECRET: null,
    PASSKEY_RESET_UNTIL: null,
  });
});

test("a write without the lease is refused", async () => {
  const site = new D1Site(new SqliteD1().asD1());
  await assert.rejects(site.storage.put("state", {}), LeaseLostError);
});

test("operations from two isolates never overlap", async () => {
  const db = new SqliteD1().asD1();
  const first = new D1Site(db);
  const second = new D1Site(db);
  const events: string[] = [];
  const work = (name: string) => async () => {
    events.push(`${name} start`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    events.push(`${name} end`);
  };
  await Promise.all([first.lock(work("a")), second.lock(work("b"))]);
  assert.equal(events.length, 4);
  assert.equal(events[0]?.split(" ")[0], events[1]?.split(" ")[0]);
  assert.equal(events[2]?.split(" ")[0], events[3]?.split(" ")[0]);
});

test("a holder whose lease expired and was taken cannot write", async () => {
  const db = new SqliteD1().asD1();
  let clock = 1_000_000;
  const slow = new D1Site(db, () => clock);
  const fast = new D1Site(db, () => clock);
  let resumeSlow: () => void = noop;
  const slowWrite = slow.lock(async () => {
    await new Promise<void>((resolve) => {
      resumeSlow = resolve;
    });
    await slow.storage.put("state", "from the slow holder");
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  clock += LOCK_LEASE_MS + 1;
  await fast.lock(() => fast.storage.put("state", "from the new holder"));
  resumeSlow();
  await assert.rejects(slowWrite, LeaseLostError);
  assert.equal(await fast.storage.get("state"), "from the new holder");
});

test("a waiter gives up with BUSY when the lease stays held", async () => {
  const db = new SqliteD1().asD1();
  let clock = 1_000_000;
  const holder = new D1Site(db, () => clock);
  const waiter = new D1Site(db, () => (clock += 20_000));
  let release: () => void = noop;
  const held = holder.lock(() => new Promise<void>((resolve) => (release = resolve)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(
    waiter.lock(async () => "never"),
    (error: unknown) => error instanceof Refusal && error.code === "BUSY",
  );
  release();
  await held;
});

test("the control plane runs on D1 storage and lock", async () => {
  const site = new D1Site(new SqliteD1().asD1());
  const cloudflare = new FakeCloudflare();
  const control = new SiteControl({
    storage: site.storage,
    lock: site.lock,
    cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: PREVIEW_SECRET,
    running: NOT_LIVE,
  });
  await control.bootstrap({
    "content/site/site.md": SITE_MD,
    "content/posts/welcome.md": WELCOME_MD,
  });
  assert.deepEqual(await control.readSite(), {
    files: ["content/posts/welcome.md", "content/site/site.md"],
  });
  assert.equal(cloudflare.live, cloudflare.uploads[0]?.versionId);
});
