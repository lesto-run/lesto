import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";

import { CHALLENGE_TTL_MS, RP_NAME } from "./config";
import { Refusal } from "./refusal";
import type { ChallengePurpose, PinnedCredential, State, StoredChallenge } from "./state";

export interface PasskeyContext {
  readonly origin: string;
  readonly rpId: string;
  readonly now: number;
}

const OWNER_USER_ID = new TextEncoder().encode("site-owner");
const OWNER_USER_NAME = "site owner";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function randomToken(bytes: number, encoding: "hex" | "base64url"): string {
  return randomBytes(bytes).toString(encoding);
}

export function tokenMatchesHash(token: string, hash: string | null): boolean {
  if (hash === null) return false;
  const presented = Buffer.from(sha256Hex(token), "hex");
  const expected = Buffer.from(hash, "hex");
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

export function dropExpired(state: State, now: number): void {
  state.challenges = state.challenges.filter((challenge) => challenge.expiresAt > now);
  state.addPasskeyGrants = state.addPasskeyGrants.filter(
    (grant) => grant.expiresAt > now && !grant.used,
  );
}

export function storeChallenge(
  state: State,
  context: PasskeyContext,
  challenge: string,
  purpose: ChallengePurpose,
  binding: Partial<Pick<StoredChallenge, "planId" | "versionId" | "grantId" | "consentId">>,
): void {
  dropExpired(state, context.now);
  const planId = binding.planId ?? null;
  const grantId = binding.grantId ?? null;
  const consentId = binding.consentId ?? null;
  const isSameSlot = (stored: StoredChallenge) =>
    stored.purpose === purpose &&
    stored.planId === planId &&
    stored.grantId === grantId &&
    (stored.consentId ?? null) === consentId;
  state.challenges = state.challenges.filter((stored) => !isSameSlot(stored));
  state.challenges.push({
    challenge,
    purpose,
    planId,
    versionId: binding.versionId ?? null,
    grantId,
    consentId,
    expiresAt: context.now + CHALLENGE_TTL_MS,
  });
}

function challengeOf(clientDataJSON: string): string {
  let parsed: { challenge?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8")) as {
      challenge?: unknown;
    };
  } catch {
    throw new Refusal("CHALLENGE_UNKNOWN", "The response carries no readable challenge.");
  }
  if (typeof parsed.challenge !== "string")
    throw new Refusal("CHALLENGE_UNKNOWN", "The response carries no challenge.");
  return parsed.challenge;
}

export function consumeChallenge(
  state: State,
  context: PasskeyContext,
  clientDataJSON: unknown,
  purpose: ChallengePurpose,
): StoredChallenge {
  if (typeof clientDataJSON !== "string")
    throw new Refusal("CHALLENGE_UNKNOWN", "The response carries no challenge.");
  const challenge = challengeOf(clientDataJSON);
  const index = state.challenges.findIndex((candidate) => candidate.challenge === challenge);
  const stored = state.challenges[index];
  if (index < 0 || stored === undefined)
    throw new Refusal("CHALLENGE_UNKNOWN", "This challenge is unknown or was already used.");
  state.challenges.splice(index, 1);
  if (stored.expiresAt <= context.now)
    throw new Refusal("CHALLENGE_EXPIRED", "The challenge expired. Start again.");
  if (stored.purpose !== purpose)
    throw new Refusal("CHALLENGE_MISMATCH", "This challenge was issued for another action.");
  return stored;
}

function pinnedAllowList(
  state: State,
): { id: string; transports?: AuthenticatorTransportFuture[] }[] {
  return state.credentials.map((credential) => ({
    id: credential.id,
    transports: [...credential.transports] as AuthenticatorTransportFuture[],
  }));
}

type AuthenticatorTransportFuture =
  | "ble"
  | "cable"
  | "hybrid"
  | "internal"
  | "nfc"
  | "smart-card"
  | "usb";

export function authenticationOptions(
  state: State,
  context: PasskeyContext,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  if (state.credentials.length === 0) throw new Refusal("NOT_SET_UP", "No passkey is pinned yet.");
  return generateAuthenticationOptions({
    rpID: context.rpId,
    allowCredentials: pinnedAllowList(state),
    userVerification: "required",
  });
}

export async function verifyPinnedAssertion(
  state: State,
  context: PasskeyContext,
  response: AuthenticationResponseJSON,
  stored: StoredChallenge,
): Promise<PinnedCredential> {
  const credential = state.credentials.find((candidate) => candidate.id === response.id);
  if (credential === undefined)
    throw new Refusal("CREDENTIAL_NOT_PINNED", "This passkey is not pinned to this site.");
  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: stored.challenge,
      expectedOrigin: context.origin,
      expectedRPID: context.rpId,
      credential: {
        id: credential.id,
        publicKey: Buffer.from(credential.publicKey, "base64url"),
        counter: credential.counter,
      },
      requireUserVerification: true,
    });
  } catch (error) {
    throw new Refusal(
      "ASSERTION_INVALID",
      `The passkey answer did not verify: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!verification.verified)
    throw new Refusal("ASSERTION_INVALID", "The passkey answer did not verify.");
  if (!verification.authenticationInfo.userVerified)
    throw new Refusal("USER_VERIFICATION_REQUIRED", "The passkey did not verify the user.");
  credential.counter = verification.authenticationInfo.newCounter;
  return credential;
}

export function registrationOptions(
  state: State,
  context: PasskeyContext,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: context.rpId,
    userName: OWNER_USER_NAME,
    userID: OWNER_USER_ID,
    attestationType: "none",
    excludeCredentials: pinnedAllowList(state),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
}

export async function verifyRegistration(
  context: PasskeyContext,
  response: RegistrationResponseJSON,
  stored: StoredChallenge,
): Promise<Omit<PinnedCredential, "label" | "pinnedAt" | "pinnedWith">> {
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: stored.challenge,
      expectedOrigin: context.origin,
      expectedRPID: context.rpId,
      requireUserVerification: true,
    });
  } catch (error) {
    throw new Refusal(
      "REGISTRATION_INVALID",
      `The new passkey did not verify: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!verification.verified)
    throw new Refusal("REGISTRATION_INVALID", "The new passkey did not verify.");
  const credential = verification.registrationInfo.credential;
  return {
    id: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString("base64url"),
    counter: credential.counter,
    transports: credential.transports ?? [],
  };
}
