import assert from "node:assert/strict";
import { test } from "vitest";

import { cloudflareApi } from "../src/cloudflare";
import {
  CLOUDFLARE_CALL_TIMEOUT_MS,
  CODE_DEPLOY_FREEZE_MS,
  DISCARD_PUBLISHING_AFTER_MS,
  LOCK_LEASE_MS,
  MAX_CLOUDFLARE_CALLS_PER_OPERATION,
  PUBLISH_CONFIRM_PAUSE_MS,
  PUBLISH_CONFIRM_READS,
} from "../src/config";
import { siteContent } from "../src/content";
import type { Lock } from "../src/core";
import { sha256Hex } from "../src/passkey";
import { Refusal } from "../src/refusal";
import { approve, post, servedBy, setUpSite, SITE_MD, WELCOME_MD } from "./fakes";

function refusedWith(code: string) {
  return (error: unknown) => error instanceof Refusal && error.code === code;
}

const LESSON = "content/posts/check-your-filter.md";
const FIRST_VERSION = "00000001-0000-4000-8000-000000000000";
const ON_LIVE = { versionId: FIRST_VERSION, contentJson: "" };
const NEW_LIVE = "secret-change-version";

test("a /deployments read that lags the deploy is read again before the publish is reported unfinished", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  harness.cloudflare.staleReadsAfterDeploy = PUBLISH_CONFIRM_READS - 1;
  const approved = await approve(harness, plan.planId);
  assert.equal(approved.status, "published");
  assert.equal(harness.cloudflare.deploys.length, 2);
  assert.deepEqual(harness.sleeps, Array(PUBLISH_CONFIRM_READS - 1).fill(PUBLISH_CONFIRM_PAUSE_MS));
});

test("a publish still unconfirmed after every read stays publishing and deploys nothing more", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  harness.cloudflare.staleReadsAfterDeploy = PUBLISH_CONFIRM_READS;
  const approved = await approve(harness, plan.planId);
  assert.equal(approved.status, "publishing");
  assert.match(approved.publishError ?? "", /not show the approved version/);
  assert.equal((await harness.control.planStatus(plan.planId)).status, "published");
  assert.equal(harness.cloudflare.deploys.length, 2);
});

test("the worst-case approve stays inside the call budget, and the budget fits inside the lease", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  harness.cloudflare.staleReadsAfterDeploy = PUBLISH_CONFIRM_READS;
  harness.cloudflare.calls = 0;
  await approve(harness, plan.planId);
  assert.ok(
    harness.cloudflare.calls <= MAX_CLOUDFLARE_CALLS_PER_OPERATION,
    `${harness.cloudflare.calls} calls`,
  );
  const worstCaseMs =
    MAX_CLOUDFLARE_CALLS_PER_OPERATION * CLOUDFLARE_CALL_TIMEOUT_MS +
    (PUBLISH_CONFIRM_READS - 1) * PUBLISH_CONFIRM_PAUSE_MS;
  assert.ok(worstCaseMs < LOCK_LEASE_MS, `${worstCaseMs} ms`);
});

test("a Cloudflare call that stalls is given up after the call timeout", async () => {
  let signal: AbortSignal | undefined;
  const api = cloudflareApi({
    accountId: "a",
    apiToken: "t",
    workerName: "w",
    subdomain: "s",
    selfModulesText: "{}",
    timeoutMs: 20,
    fetch: (_input, init) =>
      new Promise((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener("abort", () => reject(signal?.reason));
      }),
  });
  const started = Date.now();
  await assert.rejects(
    api.liveVersionId(),
    (error: unknown) => error instanceof DOMException && error.name === "TimeoutError",
  );
  assert.ok(Date.now() - started < 1_000);
  assert.ok(signal?.aborted);
});

test("an approved plan whose deploy may still land is never dropped by a drifted read; after the window it is", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock);
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  harness.cloudflare.failNextDeploy = "before-live";
  await approve(harness, plan.planId);
  harness.cloudflare.live = "someone-else";
  const early = await harness.control.planStatus(plan.planId);
  assert.equal(early.status, "publishing");
  clock += DISCARD_PUBLISHING_AFTER_MS;
  assert.equal((await harness.control.planStatus(plan.planId)).status, "discarded");
});

test("adoption compares the stored hash of the uploaded bytes, not JSON derived again from the files", async () => {
  const harness = await setUpSite();
  const state = await harness.store.load();
  const files = { "content/site/site.md": SITE_MD, "content/posts/welcome.md": WELCOME_MD };
  const derived = JSON.stringify(siteContent(files));
  const uploadedByAnOlderParser = derived.replace('"posts"', '"pages":{},"posts"');
  state.releases[0] = { ...state.releases[0]!, contentSha256: sha256Hex(uploadedByAnOlderParser) };
  await harness.store.save(state);
  harness.cloudflare.live = NEW_LIVE;

  const runsDerived = servedBy(harness, { versionId: NEW_LIVE, contentJson: derived });
  await assert.rejects(
    runsDerived.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("LIVE_DRIFTED"),
  );
  const runsUploaded = servedBy(harness, {
    versionId: NEW_LIVE,
    contentJson: uploadedByAnOlderParser,
  });
  const plan = await runsUploaded.control.changePlan({
    changes: ["x"],
    files: { [LESSON]: post("X") },
  });
  const adopted = (await harness.store.load()).releases.at(-1);
  assert.equal(adopted?.kind, "adopt");
  assert.equal(adopted?.contentSha256, sha256Hex(uploadedByAnOlderParser));
  assert.equal(plan.status, "planned");
});

test("every release records the hash of the bytes it uploaded", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  await approve(harness, plan.planId);
  const releases = (await harness.store.load()).releases;
  assert.deepEqual(
    releases.map((release) => release.contentSha256),
    harness.cloudflare.uploads.map((upload) => sha256Hex(upload.contentJson)),
  );
});

test("a code deploy cannot begin while another holds the freeze", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock, ON_LIVE);
  await harness.control.beginCodeDeploy();
  await assert.rejects(harness.control.beginCodeDeploy(), refusedWith("BUSY"));
  clock += CODE_DEPLOY_FREEZE_MS + 1;
  assert.ok((await harness.control.beginCodeDeploy()).freezeToken.length > 20);
});

test("only the token that began a freeze ends it", async () => {
  const harness = await setUpSite(Date.now, ON_LIVE);
  const { freezeToken } = await harness.control.beginCodeDeploy();
  await assert.rejects(harness.control.endCodeDeploy(""), refusedWith("FREEZE_TOKEN_INVALID"));
  await assert.rejects(
    harness.control.endCodeDeploy(`${freezeToken}x`),
    refusedWith("FREEZE_TOKEN_INVALID"),
  );
  await assert.rejects(
    harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("BUSY"),
  );
  await harness.control.endCodeDeploy(freezeToken);
  assert.equal(
    (await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } })).status,
    "planned",
  );
});

const leaseHeld: Lock = async () => {
  throw new Refusal("BUSY", "held");
};

test("reads that write nothing do not wait for the global lease", async () => {
  const harness = await setUpSite(Date.now, ON_LIVE, { lock: leaseHeld });
  assert.ok("files" in (await harness.control.readSite()));
  assert.equal(await harness.control.admitsGeneration(0), true);
  const state = await harness.store.load();
  assert.equal(state.releases.length, 1);
  await assert.rejects(
    harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("BUSY"),
  );
});

test("a freeze begun by code from before the freeze token can be ended, so an upgrade deploy finishes", async () => {
  const harness = await setUpSite(Date.now, ON_LIVE);
  const state = await harness.store.load();
  await harness.store.save({ ...state, codeDeploy: { until: Date.now() + CODE_DEPLOY_FREEZE_MS } });
  assert.deepEqual(await harness.control.endCodeDeploy(""), { ended: true });
  assert.equal((await harness.store.load()).codeDeploy, null);
});

test("a publish retried long after the approval guards the drop window from that retry, not from the approval", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock);
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  harness.cloudflare.failNextDeploy = "before-live";
  await approve(harness, plan.planId);
  clock += DISCARD_PUBLISHING_AFTER_MS + 60_000;
  harness.cloudflare.failNextDeploy = "before-live";
  assert.equal((await harness.control.planStatus(plan.planId)).status, "publishing");
  await assert.rejects(
    harness.control.discardPlan(plan.planId),
    refusedWith("PLAN_NOT_PUBLISHABLE"),
  );
  clock += DISCARD_PUBLISHING_AFTER_MS;
  assert.equal((await harness.control.discardPlan(plan.planId)).status, "discarded");
});
