import assert from "node:assert/strict";
import { test } from "vitest";

import { CODE_DEPLOY_FREEZE_MS, DISCARD_PUBLISHING_AFTER_MS } from "../src/config";
import { SiteControl } from "../src/core";
import { Refusal } from "../src/refusal";
import { SoftAuthenticator } from "../src/soft-authenticator";
import {
  approve,
  FakeCloudflare,
  MemoryStorage,
  NOT_LIVE,
  ORIGIN,
  post,
  PREVIEW_SECRET,
  RP_ID,
  servedBy,
  setUpSite,
  SITE_MD,
} from "./fakes";

function refusedWith(code: string) {
  return (error: unknown) => error instanceof Refusal && error.code === code;
}

const LESSON = "content/posts/check-your-filter.md";

test("bootstrap puts the first version live once", async () => {
  const { control, cloudflare } = await setUpSite();
  assert.equal(cloudflare.deploys.length, 1);
  assert.equal(cloudflare.live, cloudflare.uploads[0]?.versionId);
  await assert.rejects(control.bootstrap({}), refusedWith("ALREADY_SET_UP"));
});

test("a failed first upload tells the operator why and deploys nothing", async () => {
  const cloudflare = new FakeCloudflare();
  const control = new SiteControl({
    storage: new MemoryStorage(),
    cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: PREVIEW_SECRET,
    running: NOT_LIVE,
  });
  cloudflare.failNextUpload = true;
  await assert.rejects(
    control.bootstrap({ "content/site/site.md": SITE_MD }),
    (error: unknown) =>
      error instanceof Refusal &&
      error.code === "UPLOAD_FAILED" &&
      /Authentication error/.test(String(error.details.reason)),
  );
  assert.equal(cloudflare.deploys.length, 0);
  assert.equal(
    (await control.bootstrap({ "content/site/site.md": SITE_MD })).versionId,
    cloudflare.live,
  );
});

test("a plan uploads a preview version and never changes the live site", async () => {
  const { control, cloudflare } = await setUpSite();
  const liveBefore = cloudflare.live;
  const plan = await control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("Check your filter") },
  });
  assert.equal(plan.status, "planned");
  assert.deepEqual(plan.files, [{ path: LESSON, change: "added" }]);
  assert.equal(cloudflare.uploads.length, 2);
  assert.equal(cloudflare.live, liveBefore);
  assert.equal(cloudflare.deploys.length, 1);
  assert.match(plan.reviewUrl, new RegExp(`^${ORIGIN}/review/[0-9a-f]{32}$`));
});

test("a plan refuses files outside the content rules and broken content", async () => {
  const { control } = await setUpSite();
  for (const path of [
    "worker.js",
    "content/posts/../x.md",
    "content/posts/Upper.md",
    "content/posts/a/b.md",
    "content/other.md",
  ]) {
    await assert.rejects(
      control.changePlan({ changes: ["x"], files: { [path]: post("X") } }),
      refusedWith("PATH_NOT_EDITABLE"),
      path,
    );
  }
  await assert.rejects(
    control.changePlan({ changes: ["x"], files: { [LESSON]: "no fields" } }),
    refusedWith("BAD_CONTENT"),
  );
  await assert.rejects(
    control.changePlan({ changes: ["x"], files: { [LESSON]: "---\ntitle: X\n---\n" } }),
    refusedWith("BAD_CONTENT"),
  );
  await assert.rejects(
    control.changePlan({ changes: ["x"], files: { "content/site/site.md": null } }),
    refusedWith("BAD_CONTENT"),
  );
  await assert.rejects(
    control.changePlan({ changes: ["x"], files: {} }),
    refusedWith("NO_CHANGES"),
  );
});

test("one plan waits at a time", async () => {
  const { control } = await setUpSite();
  await control.changePlan({ changes: ["Add a lesson"], files: { [LESSON]: post("One") } });
  await assert.rejects(
    control.changePlan({ changes: ["Another"], files: { "content/posts/two.md": post("Two") } }),
    refusedWith("PLAN_PENDING"),
  );
});

test("the owner's Approve tap with the pinned passkey puts the exact version live", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("Check your filter") },
  });
  const planVersion = harness.cloudflare.uploads[1]?.versionId;
  const result = await approve(harness, plan.planId);
  assert.equal(result.status, "published");
  assert.equal(harness.cloudflare.live, planVersion);
  assert.deepEqual(harness.cloudflare.deploys.slice(1), [planVersion]);
  const read = await harness.control.readSite(LESSON);
  assert.ok("content" in read && read.content.includes("Check your filter"));
});

test("a passkey that is not pinned cannot approve, and nothing deploys", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  await assert.rejects(
    approve(harness, plan.planId, new SoftAuthenticator()),
    refusedWith("CREDENTIAL_NOT_PINNED"),
  );
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("an approval without user verification is refused, and nothing deploys", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const { options } = await harness.control.approveOptions(plan.planId);
  const response = harness.owner.assert({
    challenge: options.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
    userVerified: false,
  });
  await assert.rejects(
    harness.control.approveAndPublish(plan.planId, response),
    refusedWith("ASSERTION_INVALID"),
  );
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("a challenge works once", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "before-live";
  const { options } = await harness.control.approveOptions(plan.planId);
  const answer = harness.owner.assert({
    challenge: options.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
  });
  assert.equal((await harness.control.approveAndPublish(plan.planId, answer)).status, "publishing");
  await assert.rejects(
    harness.control.approveAndPublish(plan.planId, answer),
    refusedWith("CHALLENGE_UNKNOWN"),
  );
});

test("an answer to one plan's challenge cannot approve another plan", async () => {
  const harness = await setUpSite();
  const first = await harness.control.changePlan({
    changes: ["First"],
    files: { [LESSON]: post("First") },
  });
  const { options } = await harness.control.approveOptions(first.planId);
  const answerForFirst = harness.owner.assert({
    challenge: options.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
  });
  await assert.rejects(
    harness.control.approveAndPublish("f".repeat(32), answerForFirst),
    refusedWith("PLAN_NOT_FOUND"),
  );
  await harness.control.discardPlan(first.planId);
  const second = await harness.control.changePlan({
    changes: ["Second"],
    files: { [LESSON]: post("Second") },
  });
  await assert.rejects(
    harness.control.approveAndPublish(second.planId, answerForFirst),
    refusedWith("CHALLENGE_MISMATCH"),
  );
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("many passkey requests from strangers do not push out the owner's approval challenge", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const { options } = await harness.control.approveOptions(plan.planId);
  for (let request = 0; request < 50; request += 1) await harness.control.addPasskeyAssertOptions();
  const answer = harness.owner.assert({
    challenge: options.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
  });
  assert.equal((await harness.control.approveAndPublish(plan.planId, answer)).status, "published");
});

test("reading the site never publishes, and points the AI at plan_status while a publish is unfinished", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "after-live";
  assert.equal((await approve(harness, plan.planId)).status, "publishing");
  const deploys = harness.cloudflare.deploys.length;
  await assert.rejects(
    harness.control.readSite(LESSON),
    (error: unknown) =>
      error instanceof Refusal &&
      error.code === "PLAN_PENDING" &&
      /plan_status/.test(error.message),
  );
  assert.equal(harness.cloudflare.deploys.length, deploys);
  await harness.control.planStatus(plan.planId);
  const read = await harness.control.readSite(LESSON);
  assert.ok("content" in read && read.content.includes("title: X"));
});

test("a plan stuck publishing can be dropped while nothing of it is live, once its deploy can no longer land", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock);
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "before-live";
  await approve(harness, plan.planId);
  await assert.rejects(
    harness.control.discardPlan(plan.planId),
    refusedWith("PLAN_NOT_PUBLISHABLE"),
  );
  clock += DISCARD_PUBLISHING_AFTER_MS;
  assert.equal((await harness.control.discardPlan(plan.planId)).status, "discarded");
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("an answer signed for another site origin is refused", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const { options } = await harness.control.approveOptions(plan.planId);
  const answer = harness.owner.assert({
    challenge: options.challenge,
    origin: "https://evil.example",
    rpId: RP_ID,
  });
  await assert.rejects(
    harness.control.approveAndPublish(plan.planId, answer),
    refusedWith("ASSERTION_INVALID"),
  );
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("if the live site changed outside the tool, approval is refused", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.live = "someone-deployed-by-hand";
  await assert.rejects(approve(harness, plan.planId), refusedWith("LIVE_DRIFTED"));
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("a deploy that fails is finished later without a second approval", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "before-live";
  const first = await approve(harness, plan.planId);
  assert.equal(first.status, "publishing");
  assert.match(first.publishError ?? "", /network dropped/);
  const later = await harness.control.planStatus(plan.planId);
  assert.equal(later.status, "published");
  assert.equal(harness.cloudflare.live, harness.cloudflare.uploads[1]?.versionId);
});

test("a deploy whose response was lost is recorded without deploying again", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "after-live";
  assert.equal((await approve(harness, plan.planId)).status, "publishing");
  const deploysBefore = harness.cloudflare.deploys.length;
  await assert.rejects(
    harness.control.changePlan({
      changes: ["Another"],
      files: { "content/posts/two.md": post("Two") },
    }),
    refusedWith("PLAN_PENDING"),
  );
  assert.equal((await harness.control.planStatus(plan.planId)).status, "published");
  assert.equal(harness.cloudflare.deploys.length, deploysBefore);
  assert.equal(
    (
      await harness.control.changePlan({
        changes: ["Another"],
        files: { "content/posts/two.md": post("Two") },
      })
    ).status,
    "planned",
  );
});

test("a retry does not overwrite a live site that changed after the approval", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock);
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "before-live";
  assert.equal((await approve(harness, plan.planId)).status, "publishing");
  harness.cloudflare.live = "emergency-fix-deployed-by-hand";
  assert.equal((await harness.control.planStatus(plan.planId)).status, "publishing");
  clock += DISCARD_PUBLISHING_AFTER_MS;
  const later = await harness.control.planStatus(plan.planId);
  assert.equal(later.status, "discarded");
  assert.match(later.publishError ?? "", /changed outside this tool/);
  assert.equal(harness.cloudflare.live, "emergency-fix-deployed-by-hand");
  assert.equal(harness.cloudflare.deploys.length, 1);
});

test("undo puts back the earlier content, and an undo of an undo goes further back", async () => {
  const harness = await setUpSite();
  const first = await harness.control.changePlan({
    changes: ["Lesson one"],
    files: { "content/posts/one.md": post("One") },
  });
  await approve(harness, first.planId);
  const second = await harness.control.changePlan({
    changes: ["Lesson two"],
    files: { "content/posts/two.md": post("Two") },
  });
  await approve(harness, second.planId);

  const undo = await harness.control.undoLastChange();
  assert.deepEqual(undo.files, [{ path: "content/posts/two.md", change: "deleted" }]);
  await approve(harness, undo.planId);
  assert.deepEqual((await harness.control.readSite()) as { files: string[] }, {
    files: ["content/posts/one.md", "content/posts/welcome.md", "content/site/site.md"],
  });

  const undoAgain = await harness.control.undoLastChange();
  assert.deepEqual(undoAgain.files, [{ path: "content/posts/one.md", change: "deleted" }]);
});

test("undo after a new change on top of an undo never brings back removed content", async () => {
  const harness = await setUpSite();
  const publish = async (files: Record<string, string>) =>
    approve(harness, (await harness.control.changePlan({ changes: ["change"], files })).planId);
  const undo = async () => approve(harness, (await harness.control.undoLastChange()).planId);
  await publish({ "content/posts/a.md": post("A") });
  await undo();
  await publish({ "content/posts/b.md": post("B") });
  await undo();
  await assert.rejects(harness.control.undoLastChange(), refusedWith("NO_PREVIOUS_VERSION"));
  assert.deepEqual(((await harness.control.readSite()) as { files: string[] }).files, [
    "content/posts/welcome.md",
    "content/site/site.md",
  ]);
});

test("the first passkey is pinned only through the setup link, once", async () => {
  const storage = new MemoryStorage();
  const cloudflare = new FakeCloudflare();
  const control = new SiteControl({
    storage,
    cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: PREVIEW_SECRET,
    running: NOT_LIVE,
  });
  await control.bootstrap({ "content/site/site.md": SITE_MD });
  const { setupUrl } = await control.issueSetupToken();
  const token = new URL(setupUrl).hash.slice(1);
  const owner = new SoftAuthenticator();

  await assert.rejects(control.setupOptions("wrong-token"), refusedWith("SETUP_TOKEN_INVALID"));
  const { options } = await control.setupOptions(token);
  const pinned = await control.setupVerify(
    token,
    owner.register({ challenge: options.challenge, origin: ORIGIN, rpId: RP_ID }),
    "owner phone",
  );
  assert.equal(pinned.pinned, owner.credentialId);

  await assert.rejects(control.setupOptions(token), refusedWith("SETUP_TOKEN_INVALID"));
  await assert.rejects(control.issueSetupToken(), refusedWith("ALREADY_PINNED"));

  const plan = await control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const approval = await control.approveOptions(plan.planId);
  const published = await control.approveAndPublish(
    plan.planId,
    owner.assert({ challenge: approval.options.challenge, origin: ORIGIN, rpId: RP_ID }),
  );
  assert.equal(published.status, "published");
});

test("another passkey can be added only with a fresh answer from a pinned passkey", async () => {
  const harness = await setUpSite();
  const laptop = new SoftAuthenticator();
  await assert.rejects(
    harness.control.addPasskeyRegisterOptions(undefined),
    refusedWith("PINNED_ASSERTION_REQUIRED"),
  );
  await assert.rejects(
    harness.control.addPasskeyRegisterOptions("made-up-grant"),
    refusedWith("PINNED_ASSERTION_REQUIRED"),
  );

  const rogueAssert = await harness.control.addPasskeyAssertOptions();
  const rogue = laptop.assert({
    challenge: rogueAssert.options.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
  });
  await assert.rejects(
    harness.control.addPasskeyAssertVerify(rogue),
    refusedWith("CREDENTIAL_NOT_PINNED"),
  );

  const ownerAssert = await harness.control.addPasskeyAssertOptions();
  const { grantId } = await harness.control.addPasskeyAssertVerify(
    harness.owner.assert({ challenge: ownerAssert.options.challenge, origin: ORIGIN, rpId: RP_ID }),
  );
  const register = await harness.control.addPasskeyRegisterOptions(grantId);
  await harness.control.addPasskeyRegisterVerify(
    grantId,
    laptop.register({ challenge: register.options.challenge, origin: ORIGIN, rpId: RP_ID }),
    "laptop",
  );
  await assert.rejects(
    harness.control.addPasskeyRegisterOptions(grantId),
    refusedWith("PINNED_ASSERTION_REQUIRED"),
  );

  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  assert.equal((await approve(harness, plan.planId, laptop)).status, "published");
});

test("a passkey reset needs a short window set with the Cloudflare login", async () => {
  const harness = await setUpSite();
  const tenMinutes = Date.now() + 10 * 60_000;
  await assert.rejects(harness.control.resetPasskeys(Number.NaN), refusedWith("RESET_NOT_ALLOWED"));
  await assert.rejects(
    harness.control.resetPasskeys(Date.now() - 1),
    refusedWith("RESET_NOT_ALLOWED"),
  );
  await assert.rejects(
    harness.control.resetPasskeys(Date.now() + 2 * 60 * 60_000),
    refusedWith("RESET_NOT_ALLOWED"),
  );
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const signInHandle = "s".repeat(43);
  const { options } = await harness.control.consentOptions(signInHandle, "203.0.113.7");
  const answerBeforeReset = harness.owner.assert({
    challenge: options.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
  });
  assert.deepEqual(await harness.control.resetPasskeys(tenMinutes), {
    removed: 1,
    discardedPlans: 1,
  });
  await assert.rejects(
    harness.control.verifyConsentPasskey(signInHandle, answerBeforeReset),
    refusedWith("CHALLENGE_UNKNOWN"),
  );
  assert.equal((await harness.store.load()).passkeyResets.length, 1);
  assert.equal((await harness.control.planStatus(plan.planId)).status, "discarded");
  await assert.rejects(harness.control.resetPasskeys(tenMinutes), refusedWith("RESET_NOT_ALLOWED"));
});

test("a passkey reset removes every pinned passkey and reopens the setup link", async () => {
  const harness = await setUpSite();
  assert.deepEqual(await harness.control.resetPasskeys(Date.now() + 10 * 60_000), {
    removed: 1,
    discardedPlans: 0,
  });
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  await assert.rejects(approve(harness, plan.planId), refusedWith("NOT_SET_UP"));

  const phone = new SoftAuthenticator();
  const token = new URL((await harness.control.issueSetupToken()).setupUrl).hash.slice(1);
  const { options } = await harness.control.setupOptions(token);
  await harness.control.setupVerify(
    token,
    phone.register({ challenge: options.challenge, origin: ORIGIN, rpId: RP_ID }),
    "phone",
  );

  await assert.rejects(
    approve(harness, plan.planId, harness.owner),
    refusedWith("CREDENTIAL_NOT_PINNED"),
  );
  assert.equal(harness.cloudflare.deploys.length, 1);
  assert.equal((await approve(harness, plan.planId, phone)).status, "published");
});

test("a discarded plan frees the queue and leaves the live site alone", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  await harness.control.discardPlan(plan.planId);
  await assert.rejects(approve(harness, plan.planId), refusedWith("PLAN_NOT_PUBLISHABLE"));
  assert.equal(harness.cloudflare.deploys.length, 1);
  assert.equal(
    (await harness.control.changePlan({ changes: ["Again"], files: { [LESSON]: post("Y") } }))
      .status,
    "planned",
  );
});

// A secret change or a code deploy makes a new live version of the one site Worker.
const SECRET_CHANGE = "secret-change-version";

test("a new live version that runs the released content unchanged becomes the release, and planning goes on", async () => {
  const harness = await setUpSite();
  const releasedContent = harness.cloudflare.uploads[0]?.contentJson ?? "";
  harness.cloudflare.live = SECRET_CHANGE;
  const onNewVersion = servedBy(harness, {
    versionId: SECRET_CHANGE,
    contentJson: releasedContent,
  });
  const plan = await onNewVersion.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const state = await harness.store.load();
  assert.deepEqual(state.releases.map((release) => [release.kind, release.versionId]).at(-1), [
    "adopt",
    SECRET_CHANGE,
  ]);
  assert.equal(state.plans[plan.planId]?.baseVersionId, SECRET_CHANGE);
  assert.equal((await approve(onNewVersion, plan.planId)).status, "published");
});

test("a new live version with other content is drift, even when it is the running version", async () => {
  const harness = await setUpSite();
  harness.cloudflare.live = SECRET_CHANGE;
  const onNewVersion = servedBy(harness, {
    versionId: SECRET_CHANGE,
    contentJson: '{"site":{},"posts":{}}',
  });
  await assert.rejects(
    onNewVersion.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("LIVE_DRIFTED"),
  );
  assert.equal((await harness.store.load()).releases.length, 1);
});

test("a new live version is not adopted by a request that another version served", async () => {
  const harness = await setUpSite();
  const releasedContent = harness.cloudflare.uploads[0]?.contentJson ?? "";
  harness.cloudflare.live = SECRET_CHANGE;
  const onOldVersion = servedBy(harness, {
    versionId: harness.cloudflare.uploads[0]?.versionId ?? "",
    contentJson: releasedContent,
  });
  await assert.rejects(
    onOldVersion.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("LIVE_DRIFTED"),
  );
});

const FIRST_VERSION = "00000001-0000-4000-8000-000000000000";
const ON_LIVE = { versionId: FIRST_VERSION, contentJson: "" };

test("during a code deploy an approval is refused and nothing deploys; a freeze that ends with no deploy lets it publish", async () => {
  const harness = await setUpSite(Date.now, ON_LIVE);
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  const { freezeToken } = await harness.control.beginCodeDeploy();
  await assert.rejects(approve(harness, plan.planId), refusedWith("BUSY"));
  assert.equal(harness.cloudflare.deploys.length, 1);
  await harness.control.endCodeDeploy(freezeToken);
  assert.equal((await approve(harness, plan.planId)).status, "published");
});

test("during a code deploy no plan or undo uploads a version", async () => {
  const harness = await setUpSite(Date.now, ON_LIVE);
  await harness.control.beginCodeDeploy();
  await assert.rejects(
    harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("BUSY"),
  );
  await assert.rejects(harness.control.undoLastChange(), refusedWith("BUSY"));
  assert.equal(harness.cloudflare.uploads.length, 1);
});

test("a code deploy cannot start while an approved plan is still publishing", async () => {
  const harness = await setUpSite(Date.now, ON_LIVE);
  const plan = await harness.control.changePlan({
    changes: ["Add a lesson"],
    files: { [LESSON]: post("X") },
  });
  harness.cloudflare.failNextDeploy = "before-live";
  assert.equal((await approve(harness, plan.planId)).status, "publishing");
  await assert.rejects(harness.control.beginCodeDeploy(), refusedWith("PLAN_PENDING"));
});

test("a code deploy freeze that was never ended stops blocking after its window", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock, ON_LIVE);
  await harness.control.beginCodeDeploy();
  await assert.rejects(
    harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } }),
    refusedWith("BUSY"),
  );
  clock += CODE_DEPLOY_FREEZE_MS + 1;
  assert.equal(
    (await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } })).status,
    "planned",
  );
});

test("undo after an adopted version still goes back to before the last change", async () => {
  const harness = await setUpSite();
  const first = await harness.control.changePlan({
    changes: ["Lesson one"],
    files: { "content/posts/one.md": post("One") },
  });
  await approve(harness, first.planId);
  const releasedContent = harness.cloudflare.uploads.at(-1)?.contentJson ?? "";
  harness.cloudflare.live = SECRET_CHANGE;
  const onNewVersion = servedBy(harness, {
    versionId: SECRET_CHANGE,
    contentJson: releasedContent,
  });
  const undo = await onNewVersion.control.undoLastChange();
  assert.deepEqual(undo.files, [{ path: "content/posts/one.md", change: "deleted" }]);
});
