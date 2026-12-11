import assert from "node:assert/strict";
import { test } from "vitest";

import { RECOVERY_ATTEMPTS_PER_WINDOW, RECOVERY_WINDOW_MS } from "../src/config";
import { sha256Hex } from "../src/passkey";
import { Refusal } from "../src/refusal";
import { SoftAuthenticator } from "../src/soft-authenticator";
import { approve, ORIGIN, post, RECOVERY_CODE, RP_ID, setUpSite } from "./fakes";

function refusedWith(code: string) {
  return (error: unknown) => error instanceof Refusal && error.code === code;
}

const LESSON = "content/posts/check-your-filter.md";

test("the recovery code alone resets every passkey, drops the waiting plan and disconnects AI apps", async () => {
  const harness = await setUpSite();
  const plan = await harness.control.changePlan({ changes: ["x"], files: { [LESSON]: post("X") } });
  const recovered = await harness.control.recoverWithCode(RECOVERY_CODE);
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
  const { recoveryCode } = await harness.control.recoverWithCode(RECOVERY_CODE);
  assert.notEqual(recoveryCode, RECOVERY_CODE);
  assert.equal(harness.recoveryCode.sha256, sha256Hex(recoveryCode));
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE),
    refusedWith("RECOVERY_CODE_INVALID"),
  );
  assert.ok((await harness.control.recoverWithCode(recoveryCode)).recoveryCode.length > 20);
});

test("a wrong recovery code changes nothing", async () => {
  const harness = await setUpSite();
  await assert.rejects(
    harness.control.recoverWithCode(`${RECOVERY_CODE}x`),
    refusedWith("RECOVERY_CODE_INVALID"),
  );
  await assert.rejects(harness.control.recoverWithCode(""), refusedWith("RECOVERY_CODE_INVALID"));
  const state = await harness.store.load();
  assert.equal(state.credentials.length, 1);
  assert.equal(state.passkeyResets.length, 0);
  assert.equal(harness.recoveryCode.sha256, sha256Hex(RECOVERY_CODE));
});

test("recovery attempts are rate-limited, and the right code is refused too until the window passes", async () => {
  let clock = Date.now();
  const harness = await setUpSite(() => clock);
  for (let attempt = 0; attempt < RECOVERY_ATTEMPTS_PER_WINDOW; attempt += 1) {
    await assert.rejects(
      harness.control.recoverWithCode("guess"),
      refusedWith("RECOVERY_CODE_INVALID"),
    );
  }
  await assert.rejects(harness.control.recoverWithCode(RECOVERY_CODE), refusedWith("RATE_LIMITED"));
  assert.equal((await harness.store.load()).credentials.length, 1);
  clock += RECOVERY_WINDOW_MS;
  assert.equal((await harness.control.recoverWithCode(RECOVERY_CODE)).removed, 1);
});

test("a recovery whose code was replaced in between is refused", async () => {
  const harness = await setUpSite();
  harness.recoveryCode.replace = async () => false;
  await assert.rejects(
    harness.control.recoverWithCode(RECOVERY_CODE),
    (error: unknown) =>
      refusedWith("RECOVERY_CODE_INVALID")(error) &&
      /just used/.test(String((error as Error).message)),
  );
});
