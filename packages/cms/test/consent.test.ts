import assert from "node:assert/strict";
import { test } from "vitest";

import { MAX_LIVE_CONSENT_CHALLENGES } from "../src/config";
import { Refusal } from "../src/refusal";
import { SoftAuthenticator } from "../src/soft-authenticator";
import { ORIGIN, RP_ID, setUpSite, type Harness } from "./fakes";

const HANDLE = "h".repeat(43);

function refusedWith(code: string) {
  return (error: unknown) => error instanceof Refusal && error.code === code;
}

async function answer(
  harness: Harness,
  handle: string,
  authenticator: SoftAuthenticator = harness.owner,
) {
  const { options } = await harness.control.consentOptions(handle, "203.0.113.7");
  return authenticator.assert({ challenge: options.challenge, origin: ORIGIN, rpId: RP_ID });
}

test("an AI app's sign-in needs the owner's pinned passkey, and each answer works once", async () => {
  const harness = await setUpSite();
  const owner = await answer(harness, HANDLE);
  assert.deepEqual(await harness.control.verifyConsentPasskey(HANDLE, owner), { generation: 0 });
  await assert.rejects(
    harness.control.verifyConsentPasskey(HANDLE, owner),
    refusedWith("CHALLENGE_UNKNOWN"),
  );
});

test("a sign-in handle passes the passkey check once, and a used one asks for no passkey", async () => {
  const harness = await setUpSite();
  assert.deepEqual(
    await harness.control.verifyConsentPasskey(HANDLE, await answer(harness, HANDLE)),
    { generation: 0 },
  );
  await assert.rejects(
    harness.control.consentOptions(HANDLE, "203.0.113.7"),
    refusedWith("CONSENT_UNKNOWN"),
  );
});

test("a passkey that is not pinned cannot sign an AI app in", async () => {
  const harness = await setUpSite();
  await assert.rejects(
    harness.control.verifyConsentPasskey(
      HANDLE,
      await answer(harness, HANDLE, new SoftAuthenticator()),
    ),
    refusedWith("CREDENTIAL_NOT_PINNED"),
  );
});

test("an answer for one sign-in cannot finish another", async () => {
  const harness = await setUpSite();
  const forFirst = await answer(harness, HANDLE);
  await assert.rejects(
    harness.control.verifyConsentPasskey("x".repeat(43), forFirst),
    refusedWith("CHALLENGE_MISMATCH"),
  );
});

test("a flood of sign-in challenges from many networks keeps only the newest ones, and the newest still works", async () => {
  const harness = await setUpSite();
  for (let n = 0; n < MAX_LIVE_CONSENT_CHALLENGES + 10; n += 1)
    await harness.control.consentOptions(
      `flood-${String(n).padStart(37, "0")}`,
      `10.0.${n >> 8}.${n & 255}`,
    );
  const owner = await answer(harness, HANDLE);
  const consentChallenges = (await harness.store.load()).challenges.filter(
    (stored) => stored.purpose === "oauth-consent",
  );
  assert.equal(consentChallenges.length, MAX_LIVE_CONSENT_CHALLENGES);
  assert.deepEqual(await harness.control.verifyConsentPasskey(HANDLE, owner), { generation: 0 });
});

test("a connection approved before a passkey reset is no longer admitted after it", async () => {
  const harness = await setUpSite();
  const { generation } = await harness.control.verifyConsentPasskey(
    HANDLE,
    await answer(harness, HANDLE),
  );
  assert.equal(await harness.control.admitsGeneration(generation), true);
  await harness.control.resetPasskeys(Date.now() + 10 * 60_000);
  assert.equal(await harness.control.admitsGeneration(generation), false);
  assert.equal(await harness.control.admitsGeneration(generation + 1), true);
});

test("a flood of sign-in requests from one network cannot evict the owner's challenge", async () => {
  const harness = await setUpSite();
  const { options } = await harness.control.consentOptions(HANDLE, "203.0.113.7");
  for (let n = 0; n < 50; n += 1)
    await harness.control.consentOptions(`flood-${String(n).padStart(37, "0")}`, "198.51.100.9");
  const owner = harness.owner.assert({ challenge: options.challenge, origin: ORIGIN, rpId: RP_ID });
  assert.deepEqual(await harness.control.verifyConsentPasskey(HANDLE, owner), { generation: 0 });
});
