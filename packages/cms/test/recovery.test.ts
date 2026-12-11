import assert from "node:assert/strict";
import { test } from "vitest";

import { RECOVERY_ATTEMPTS_PER_WINDOW, RECOVERY_WINDOW_MS } from "../src/config";
import { sha256Hex } from "../src/passkey";
import { Refusal } from "../src/refusal";
import { SoftAuthenticator } from "../src/soft-authenticator";
import { clientKey, SiteControl } from "../src/core";
import { approve, NOT_LIVE, ORIGIN, post, RECOVERY_CODE, RP_ID, setUpSite } from "./fakes";

function refusedWith(code: string) {
  return (error: unknown) => error instanceof Refusal && error.code === code;
}

const LESSON = "content/posts/check-your-filter.md";
const OWNER = "203.0.113.7";
const STRANGER = "198.51.100.9";

test("the recovery code alone resets every passkey, drops the waiting plan and disconnects AI apps", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  const recovered = await harness.control.recoverWithCode(RECOVERY_CODE, OWNER);
  assert.deepEqual([recovered.removed, recovered.discardedPlans], [1, 1]);
  const state = await harness.store.load();
  assert.equal(state.credentials.length, 0);
  assert.equal(state.plans[plan.planId]?.status, "discarded");
  assert.equal(await harness.control.admitsGeneration(0), false);
  assert.equal(await harness.control.admitsGeneration(1), true);

  const phone = new SoftAuthenticator();
  const token = new URL(recovered.setupUrl).hash.slice(1);
  const { options } = await harness.control.setupOptions(token);
  await harness.control.setupVerify(
    token,
    phone.register({ challenge: options.challenge, origin: ORIGIN, rpId: RP_ID }),
    "new phone",
  );
  const next = await harness.control.changePlan({ changes: ["y"], files: { [LESSON]: post("Y") } });
  await assert.rejects(approve(harness, next.planId), refusedWith("CREDENTIAL_NOT_PINNED"));
  assert.equal((await approve(harness, next.planId, phone)).status, "published");
});

test("a recovery code works once: it is replaced by the new code it returns", async () => {
  const harness = await setUpSite();
  const { recoveryCode } = await harness.control.recoverWithCode(RECOVERY_CODE, OWNER);
  assert.notEqual(recoveryCode, RECOVERY_CODE);
  assert.equal(harness.recoveryCode.sha256, sha256Hex(recoveryCode));
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE, OWNER),
    refusedWith("RECOVERY_CODE_INVALID"),
  );
  assert.ok((await harness.control.recoverWithCode(recoveryCode, OWNER)).recoveryCode.length > 20);
});

test("a wrong recovery code changes nothing", async () => {
  const harness = await setUpSite();
  await assert.rejects(
    harness.control.recoverWithCode(`${RECOVERY_CODE}x`, OWNER),
    refusedWith("RECOVERY_CODE_INVALID"),
  );
  await assert.rejects(
    harness.control.recoverWithCode("", OWNER),
    refusedWith("RECOVERY_CODE_INVALID"),
  );
  const state = await harness.store.load();
  assert.equal(state.credentials.length, 1);
  assert.equal(state.passkeyResets.length, 0);
  assert.equal(harness.recoveryCode.sha256, sha256Hex(RECOVERY_CODE));
});

test("guesses from other clients never use up the owner's recovery attempts", async () => {
  const harness = await setUpSite();
  for (let attempt = 0; attempt < RECOVERY_ATTEMPTS_PER_WINDOW; attempt += 1) {
    await assert.rejects(
      harness.control.recoverWithCode("guess", STRANGER),
      refusedWith("RECOVERY_CODE_INVALID"),
    );
  }
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE, STRANGER),
    refusedWith("RATE_LIMITED"),
  );
  assert.equal((await harness.control.recoverWithCode(RECOVERY_CODE, OWNER)).removed, 1);
});

test("one client's recovery attempts are rate-limited, and its right code is refused too until the window passes", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock);
  for (let attempt = 0; attempt < RECOVERY_ATTEMPTS_PER_WINDOW; attempt += 1) {
    await assert.rejects(
      harness.control.recoverWithCode("guess", OWNER),
      refusedWith("RECOVERY_CODE_INVALID"),
    );
  }
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE, OWNER),
    refusedWith("RATE_LIMITED"),
  );
  assert.equal((await harness.store.load()).credentials.length, 1);
  clock += RECOVERY_WINDOW_MS;
  assert.equal((await harness.control.recoverWithCode(RECOVERY_CODE, OWNER)).removed, 1);
});

test("a recovery whose code was replaced in between is refused", async () => {
  const harness = await setUpSite();
  harness.recoveryCode.replace = async () => false;
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE, OWNER),
    (error: unknown) =>
      refusedWith("RECOVERY_CODE_INVALID")(error) &&
      /just used/.test(String((error as Error).message)),
  );
});

test("addresses in one IPv6 /64 share one recovery budget", async () => {
  assert.equal(clientKey("2001:db8:1:2::1"), clientKey("2001:0db8:0001:0002:ffff:0:0:9"));
  assert.notEqual(clientKey("2001:db8:1:2::1"), clientKey("2001:db8:1:3::1"));
  assert.equal(clientKey("203.0.113.7"), "203.0.113.7");
  const harness = await setUpSite();
  for (let attempt = 0; attempt < RECOVERY_ATTEMPTS_PER_WINDOW; attempt += 1) {
    await assert.rejects(
      harness.control.recoverWithCode("guess", `2001:db8:1:2::${attempt + 1}`),
      refusedWith("RECOVERY_CODE_INVALID"),
    );
  }
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE, "2001:db8:1:2::99"),
    refusedWith("RATE_LIMITED"),
  );
});

test("a stored attempt list of an older shape does not break recovery", async () => {
  const harness = await setUpSite();
  const state = await harness.store.load();
  await harness.store.save({
    ...state,
    recoveryAttempts: [1, 2, 3] as unknown as Record<string, number[]>,
  });
  assert.equal((await harness.control.recoverWithCode(RECOVERY_CODE, OWNER)).removed, 1);
});

test("a second recovery that read the old code before the first finished changes nothing", async () => {
  const harness = await setUpSite();
  const staleHash = harness.recoveryCode.sha256;
  const first = await harness.control.recoverWithCode(RECOVERY_CODE, OWNER);
  const raced = new SiteControl({
    storage: harness.storage,
    cloudflare: harness.cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: "preview-secret-for-tests",
    running: NOT_LIVE,
    recoveryCode: {
      sha256: staleHash,
      replace: (expected, next) => harness.recoveryCode.replace(expected, next),
    },
  });
  await assert.rejects(
    raced.recoverWithCode(RECOVERY_CODE, OWNER),
    refusedWith("RECOVERY_CODE_INVALID"),
  );
  assert.equal((await harness.store.load()).passkeyResets.length, 1);
  const token = new URL(first.setupUrl).hash.slice(1);
  assert.ok((await harness.control.setupOptions(token)).options.challenge.length > 10);
});
