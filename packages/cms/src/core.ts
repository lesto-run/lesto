import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";

import { siteCheck, type SiteCheckReport, type SiteFinding } from "./check";
import type { CloudflareApi } from "./cloudflare";
import {
  ADD_PASSKEY_GRANT_TTL_MS,
  CODE_DEPLOY_FREEZE_MS,
  CONSENT_HANDLE_TTL_MS,
  DISCARD_PUBLISHING_AFTER_MS,
  FREEZE_TOKEN_BYTES,
  MAX_CONSENT_CHALLENGES_PER_CLIENT,
  MAX_LIVE_CONSENT_CHALLENGES,
  MAX_PASSKEY_RESET_WINDOW_MS,
  PLAN_ID_BYTES,
  PUBLISH_CONFIRM_PAUSE_MS,
  PUBLISH_CONFIRM_READS,
  MAX_RECOVERY_CLIENTS,
  RECOVERY_ATTEMPTS_PER_WINDOW,
  RECOVERY_CODE_BYTES,
  RECOVERY_WINDOW_MS,
  SETUP_TOKEN_TTL_MS,
} from "./config";
import {
  applyEdits,
  assertEditablePath,
  changedFiles,
  pageKeyToPathname,
  pageRouteOf,
  siteContent,
  type FileChange,
  type FileEdits,
  type Files,
} from "./content";
import { approveRefusal, undoTargetIndex } from "./guard";
import { applyPatchOps, type PatchOp } from "./patch";
import {
  authenticationOptions,
  consumeChallenge,
  dropExpired,
  randomToken,
  registrationOptions,
  sha256Hex,
  storeChallenge,
  tokenMatchesHash,
  verifyPinnedAssertion,
  verifyRegistration,
  type PasskeyContext,
} from "./passkey";
import { signedPreviewLink } from "./preview";
import { Refusal } from "./refusal";
import {
  currentReleaseIndex,
  pendingPlan,
  Store,
  type AddPasskeyGrant,
  type Plan,
  type PlanKind,
  type State,
  type Storage,
} from "./state";

export type Lock = <T>(operation: () => Promise<T>) => Promise<T>;

// The Worker version running this code, and the site content bundled into it.
export interface RunningVersion {
  readonly versionId: string;
  readonly contentJson: string;
}

// The recovery code is the setup secret: stored only as its SHA-256 in D1 settings, replaced on each use.
export interface RecoveryCodeStore {
  readonly sha256: string | null;
  // Compare-and-set: true only when the stored hash was still `expectedSha256`.
  replace(expectedSha256: string, nextSha256: string): Promise<boolean>;
}

export interface SiteControlDeps {
  readonly storage: Storage;
  readonly cloudflare: CloudflareApi;
  readonly origin: string;
  readonly productionUrl: string;
  readonly previewSecret: string;
  readonly running: RunningVersion;
  readonly recoveryCode?: RecoveryCodeStore;
  readonly lock?: Lock;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const runAlone: Lock = (operation) => operation();
const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const NO_RECOVERY_CODE: RecoveryCodeStore = { sha256: null, replace: async () => false };

const RECOVER_HINT =
  "The owner can reset passkeys with the recovery code on the site's /recover page.";
const RESET_WINDOW_HINT = `An operator reset needs PASSKEY_RESET_UNTIL set to a time within the next hour (bun run secret -- PASSKEY_RESET_UNTIL). ${RECOVER_HINT}`;

export interface PlanView {
  readonly planId: string;
  readonly kind: PlanKind;
  readonly status: Plan["status"];
  readonly changes: readonly string[];
  readonly files: readonly FileChange[];
  readonly productionUrl: string | null;
  readonly reviewUrl: string;
  readonly approved: boolean;
  readonly publishedAt: string | null;
  readonly timings: { readonly uploadMs: number; readonly publishMs: number | null };
  readonly nextStep: string;
  readonly publishError?: string;
  readonly warnings?: readonly SiteFinding[];
}

export interface AffectedRouteLink {
  readonly route: string;
  readonly label: string;
  readonly previewLink: string;
}

export interface FileEdit {
  readonly path: string;
  readonly change: FileChange["change"];
  readonly before: string | null;
  readonly after: string | null;
}

interface ApprovalResponse {
  readonly id: string;
  readonly response: { readonly clientDataJSON: string };
}

function isApprovalResponse(value: unknown): value is ApprovalResponse {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { id?: unknown; response?: { clientDataJSON?: unknown } };
  return typeof candidate.id === "string" && typeof candidate.response?.clientDataJSON === "string";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nextStepFor(plan: Plan, reviewUrl: string): string {
  switch (plan.status) {
    case "planned":
      return `Send the owner this review link. They check the preview and tap Approve, which puts it live: ${reviewUrl}`;
    case "publishing":
      return "The owner approved this version. Publishing did not finish yet; call plan_status to finish it.";
    case "published":
      return "Done. The live site serves this version.";
    case "discarded":
      return "This plan was discarded. The live site did not change.";
  }
}

// Attempts are counted per client, so strangers cannot use up the owner's attempts; the table keeps the clients
// that tried most recently.
function recentAttempts(attempts: unknown, now: number): Record<string, number[]> {
  const isTable = typeof attempts === "object" && attempts !== null && !Array.isArray(attempts);
  const live = Object.entries(isTable ? attempts : {})
    .map(([client, times]: [string, unknown]) => {
      const list = Array.isArray(times) ? times.filter((at) => typeof at === "number") : [];
      return [client, list.filter((at) => at > now - RECOVERY_WINDOW_MS)] as const;
    })
    .filter(([, times]) => times.length > 0)
    .toSorted(([, a], [, b]) => (b.at(-1) ?? 0) - (a.at(-1) ?? 0))
    .slice(0, MAX_RECOVERY_CLIENTS);
  return Object.fromEntries(live);
}

// One IPv6 network (/64) is one client: a single host can hold a whole /64.
const IPV6_NETWORK_GROUPS = 4;

export function clientKey(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail = ""] = address.toLowerCase().split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const groups = address.includes("::")
    ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, IPV6_NETWORK_GROUPS)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

export class SiteControl {
  private readonly store: Store;
  private readonly cloudflare: CloudflareApi;
  private readonly origin: string;
  private readonly rpId: string;
  private readonly productionUrl: string;
  private readonly previewSecret: string;
  private readonly running: RunningVersion;
  private readonly recoveryCode: RecoveryCodeStore;
  private readonly lock: Lock;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: SiteControlDeps) {
    this.store = new Store(deps.storage);
    this.cloudflare = deps.cloudflare;
    this.origin = deps.origin;
    this.rpId = new URL(deps.origin).hostname;
    this.productionUrl = deps.productionUrl;
    this.previewSecret = deps.previewSecret;
    this.running = deps.running;
    this.recoveryCode = deps.recoveryCode ?? NO_RECOVERY_CODE;
    this.lock = deps.lock ?? runAlone;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? realSleep;
  }

  // Reads that write nothing skip the global lease, so a long publish never makes them BUSY.
  private unlocked<T>(operation: () => Promise<T>): Promise<T> {
    return operation();
  }

  // Cloudflare's /deployments read can lag a deploy that already succeeded.
  private async confirmLive(versionId: string): Promise<string | null> {
    let live = await this.cloudflare.liveVersionId();
    for (let read = 1; read < PUBLISH_CONFIRM_READS && live !== versionId; read += 1) {
      await this.sleep(PUBLISH_CONFIRM_PAUSE_MS);
      live = await this.cloudflare.liveVersionId();
    }
    return live;
  }

  // Counted from the last deploy call: a retry long after the approval can still land late.
  private mayStillLand(plan: Plan): boolean {
    const lastSent = plan.deployAttemptedAt ?? plan.approvedAt;
    const sentAt = lastSent === null ? Number.NaN : Date.parse(lastSent);
    return !(sentAt + DISCARD_PUBLISHING_AFTER_MS <= this.now());
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const exclusive = () => this.lock(operation);
    const next = this.queue.then(exclusive, exclusive);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private context(): PasskeyContext {
    return { origin: this.origin, rpId: this.rpId, now: this.now() };
  }

  private timestamp(): string {
    return new Date(this.now()).toISOString();
  }

  reviewUrl(planId: string): string {
    return `${this.origin}/review/${planId}`;
  }

  private view(
    plan: Plan,
    state: State,
    publishError?: string,
    warnings?: readonly SiteFinding[],
  ): PlanView {
    return {
      planId: plan.id,
      kind: plan.kind,
      status: plan.status,
      changes: plan.changes,
      files: plan.files,
      productionUrl: state.productionUrl,
      reviewUrl: this.reviewUrl(plan.id),
      approved: plan.approvedBy !== null,
      publishedAt: plan.publishedAt,
      timings: { uploadMs: plan.uploadMs, publishMs: plan.publishMs },
      nextStep: nextStepFor(plan, this.reviewUrl(plan.id)),
      ...(publishError === undefined ? {} : { publishError }),
      ...(warnings === undefined || warnings.length === 0 ? {} : { warnings }),
    };
  }

  // Attended setup, behind the setup secret.

  bootstrap(edits: FileEdits): Promise<{ versionId: string; productionUrl: string }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      if (state.releases.length > 0)
        throw new Refusal("ALREADY_SET_UP", "The site already has a first release.");
      const files = applyEdits({}, edits);
      const contentJson = JSON.stringify(siteContent(files));
      let uploaded: Awaited<ReturnType<CloudflareApi["uploadVersion"]>>;
      try {
        uploaded = await this.cloudflare.uploadVersion({
          contentJson,
          message: "bootstrap",
          tag: "bootstrap",
        });
      } catch (error) {
        throw new Refusal(
          "UPLOAD_FAILED",
          "The first version did not upload. Nothing changed on the live site.",
          { reason: errorMessage(error) },
        );
      }
      try {
        await this.cloudflare.deploy(uploaded.versionId, "bootstrap");
      } catch (error) {
        throw new Refusal(
          "PUBLISH_NOT_CONFIRMED",
          "The first version uploaded but the deploy call failed. Check what is live before retrying.",
          {
            versionId: uploaded.versionId,
            reason: errorMessage(error),
          },
        );
      }
      const live = await this.confirmLive(uploaded.versionId);
      if (live !== uploaded.versionId) {
        throw new Refusal(
          "PUBLISH_NOT_CONFIRMED",
          "Cloudflare does not show the first version at 100%.",
          { liveVersionId: live },
        );
      }
      await this.store.putReleaseFiles(0, files);
      state.releases.push({
        versionId: uploaded.versionId,
        kind: "bootstrap",
        planId: null,
        restores: null,
        at: this.timestamp(),
        contentSha256: sha256Hex(contentJson),
      });
      state.productionUrl = this.productionUrl;
      await this.store.save(state);
      return { versionId: uploaded.versionId, productionUrl: this.productionUrl };
    });
  }

  issueSetupToken(): Promise<{ setupUrl: string }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      if (state.credentials.length > 0)
        throw new Refusal(
          "ALREADY_PINNED",
          "A passkey is already pinned. Add another one from a pinned passkey.",
        );
      const setupUrl = this.newSetupLink(state);
      await this.store.save(state);
      return { setupUrl };
    });
  }

  private newSetupLink(state: State): string {
    const token = randomToken(32, "base64url");
    state.setupToken = { hash: sha256Hex(token), expiresAt: this.now() + SETUP_TOKEN_TTL_MS };
    return `${this.origin}/setup#${token}`;
  }

  resetPasskeys(allowedUntil: number): Promise<{ removed: number; discardedPlans: number }> {
    return this.serialized(async () => {
      const now = this.now();
      const isAllowedNow = allowedUntil > now && allowedUntil - now <= MAX_PASSKEY_RESET_WINDOW_MS;
      if (!isAllowedNow) {
        throw new Refusal("RESET_NOT_ALLOWED", RESET_WINDOW_HINT);
      }
      const state = await this.store.load();
      if (state.passkeyResets.some((reset) => reset.window === allowedUntil)) {
        throw new Refusal(
          "RESET_NOT_ALLOWED",
          `This reset window was already used. ${RESET_WINDOW_HINT}`,
        );
      }
      const result = this.forgetPasskeys(state, allowedUntil);
      await this.store.save(state);
      return result;
    });
  }

  // Every reset bumps the generation (passkeyResets.length), which every AI grant carries, so old grants stop working.
  private forgetPasskeys(
    state: State,
    window: number,
  ): { removed: number; discardedPlans: number } {
    const removed = state.credentials.length;
    const waiting = Object.values(state.plans).filter((plan) => plan.status === "planned");
    for (const plan of waiting) plan.status = "discarded";
    state.credentials = [];
    state.addPasskeyGrants = [];
    state.challenges = [];
    state.setupToken = null;
    state.passkeyResets.push({ at: this.timestamp(), window });
    return { removed, discardedPlans: waiting.length };
  }

  // The owner's own way back in after losing every passkey: the recovery code alone, from a page on the site.
  // It works once (a new code replaces it), is rate-limited, and disconnects every AI app through the generation.
  recoverWithCode(
    code: string,
    client: string,
  ): Promise<{
    setupUrl: string;
    recoveryCode: string;
    removed: number;
    discardedPlans: number;
  }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const now = this.now();
      state.recoveryAttempts = recentAttempts(state.recoveryAttempts, now);
      const attempts = state.recoveryAttempts[clientKey(client)] ?? [];
      if (attempts.length >= RECOVERY_ATTEMPTS_PER_WINDOW) {
        throw new Refusal(
          "RATE_LIMITED",
          "Too many recovery attempts from this network. Wait an hour and try again.",
          { retryAfterMs: (attempts[0] ?? now) + RECOVERY_WINDOW_MS - now },
        );
      }
      state.recoveryAttempts[clientKey(client)] = [...attempts, now];
      await this.store.save(state);
      const storedHash = this.recoveryCode.sha256;
      if (storedHash === null || !tokenMatchesHash(code, storedHash)) {
        throw new Refusal("RECOVERY_CODE_INVALID", "That recovery code is not right.");
      }
      // The code rotates first: a request that read the old code before another used it changes nothing.
      const recoveryCode = randomToken(RECOVERY_CODE_BYTES, "base64url");
      if (!(await this.recoveryCode.replace(storedHash, sha256Hex(recoveryCode)))) {
        throw new Refusal(
          "RECOVERY_CODE_INVALID",
          "That recovery code was just used. Use the newest one.",
        );
      }
      const result = this.forgetPasskeys(state, 0);
      const setupUrl = this.newSetupLink(state);
      await this.store.save(state);
      return { setupUrl, recoveryCode, ...result };
    });
  }

  // A code deploy runs inside a freeze: no plan is uploaded and no approval publishes until it ends, so the deploy
  // cannot revert an approval.
  async liveContent(): Promise<RunningVersion> {
    const live = await this.cloudflare.liveVersionId();
    if (live !== this.running.versionId) {
      throw new Refusal(
        "BUSY",
        "This request reached a version that is not live. Try again in a moment.",
        { liveVersionId: live, runningVersionId: this.running.versionId },
      );
    }
    return this.running;
  }

  beginCodeDeploy(): Promise<
    RunningVersion & { readonly until: string; readonly freezeToken: string }
  > {
    return this.serialized(async () => {
      const state = await this.store.load();
      this.requireNoPublishingPlan(state);
      if (this.isFrozen(state)) {
        throw new Refusal(
          "BUSY",
          `Another code deploy holds the freeze until ${new Date(state.codeDeploy?.until ?? 0).toISOString()}.`,
        );
      }
      await this.liveContent();
      const freezeToken = randomToken(FREEZE_TOKEN_BYTES, "base64url");
      const until = this.now() + CODE_DEPLOY_FREEZE_MS;
      state.codeDeploy = { until, tokenHash: sha256Hex(freezeToken) };
      await this.store.save(state);
      return { ...this.running, until: new Date(until).toISOString(), freezeToken };
    });
  }

  endCodeDeploy(freezeToken: string): Promise<{ ended: true }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      if (state.codeDeploy === null) return { ended: true };
      // Code from before the freeze token began this freeze and could hand out no token (an upgrade deploy).
      const beganWithoutToken = state.codeDeploy.tokenHash === undefined;
      if (
        !beganWithoutToken &&
        !tokenMatchesHash(freezeToken, state.codeDeploy.tokenHash ?? null)
      ) {
        throw new Refusal(
          "FREEZE_TOKEN_INVALID",
          "Only the deploy that began this freeze can end it; it ends by itself when its window closes.",
        );
      }
      state.codeDeploy = null;
      await this.store.save(state);
      return { ended: true };
    });
  }

  private isFrozen(state: State): boolean {
    return state.codeDeploy !== null && state.codeDeploy.until > this.now();
  }

  private requireNoCodeDeploy(state: State): void {
    if (this.isFrozen(state))
      throw new Refusal("BUSY", "The site's code is being updated. Try again in a few minutes.");
  }

  // OAuth consent: an AI client (Claude.ai, ChatGPT) connects only after the owner answers with a pinned passkey.
  // The OAuth library holds the consent itself (a single-use handle bound to the browser); this holds only the passkey challenge.

  consentOptions(
    handle: string,
    client: string,
  ): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const context = this.context();
      if ((state.usedConsentHandles[handle] ?? 0) > context.now) {
        throw new Refusal(
          "CONSENT_UNKNOWN",
          "This sign-in request was already used. Start connecting again from your AI app.",
        );
      }
      const options = await authenticationOptions(state, context);
      storeChallenge(state, context, options.challenge, "oauth-consent", { consentId: handle });
      const key = clientKey(client);
      state.challenges = state.challenges.map((stored) =>
        stored.challenge === options.challenge ? { ...stored, client: key } : stored,
      );
      const consentChallenges = state.challenges
        .filter((stored) => stored.purpose === "oauth-consent")
        .toSorted((a, b) => a.expiresAt - b.expiresAt);
      const fromThisClient = consentChallenges.filter((stored) => stored.client === key);
      const overClient = new Set(
        fromThisClient.slice(
          0,
          Math.max(0, fromThisClient.length - MAX_CONSENT_CHALLENGES_PER_CLIENT),
        ),
      );
      const kept = consentChallenges.filter((stored) => !overClient.has(stored));
      const overflow = new Set([
        ...overClient,
        ...kept.slice(0, Math.max(0, kept.length - MAX_LIVE_CONSENT_CHALLENGES)),
      ]);
      state.challenges = state.challenges.filter((stored) => !overflow.has(stored));
      await this.store.save(state);
      return { options };
    });
  }

  verifyConsentPasskey(handle: string, response: unknown): Promise<{ generation: number }> {
    return this.serialized(async () => {
      if (!isApprovalResponse(response))
        throw new Refusal("BAD_REQUEST", "The passkey answer is missing.");
      const state = await this.store.load();
      const context = this.context();
      let stored: ReturnType<typeof consumeChallenge>;
      try {
        stored = consumeChallenge(
          state,
          context,
          response.response.clientDataJSON,
          "oauth-consent",
        );
      } finally {
        await this.store.save(state);
      }
      if (stored.consentId !== handle)
        throw new Refusal(
          "CHALLENGE_MISMATCH",
          "This challenge was issued for another sign-in request.",
        );
      state.usedConsentHandles = Object.fromEntries(
        Object.entries(state.usedConsentHandles).filter(([, expiresAt]) => expiresAt > context.now),
      );
      if (state.usedConsentHandles[handle] !== undefined) {
        throw new Refusal(
          "CONSENT_UNKNOWN",
          "This sign-in request was already used. Start connecting again from your AI app.",
        );
      }
      await verifyPinnedAssertion(state, context, response as AuthenticationResponseJSON, stored);
      state.usedConsentHandles[handle] = context.now + CONSENT_HANDLE_TTL_MS;
      await this.store.save(state);
      return { generation: state.passkeyResets.length };
    });
  }

  admitsGeneration(generation: number): Promise<boolean> {
    return this.unlocked(async () => generation === (await this.store.load()).passkeyResets.length);
  }

  currentGeneration(): Promise<number> {
    return this.unlocked(async () => (await this.store.load()).passkeyResets.length);
  }

  // Publishing: an approved plan is "publishing" until Cloudflare shows it at 100% and a release is recorded.

  private async completePublish(state: State): Promise<void> {
    const plan = Object.values(state.plans).find((candidate) => candidate.status === "publishing");
    if (plan === undefined) return;
    const started = this.now();
    let live = await this.cloudflare.liveVersionId();
    if (live !== plan.versionId && live !== plan.baseVersionId) {
      if (this.mayStillLand(plan)) {
        throw new Refusal(
          "LIVE_DRIFTED",
          "The live site shows another version right after the approval. Check again in a few minutes.",
          { planId: plan.id, liveVersionId: live },
        );
      }
      plan.status = "discarded";
      await this.store.save(state);
      throw new Refusal(
        "LIVE_DRIFTED",
        "The live site changed outside this tool after the approval. Nothing was published; make a new plan.",
        {
          planId: plan.id,
          liveVersionId: live,
        },
      );
    }
    if (live !== plan.versionId) {
      plan.deployAttemptedAt = this.timestamp();
      await this.store.save(state);
      await this.cloudflare.deploy(
        plan.versionId,
        `${plan.kind === "undo" ? "undo" : "publish"} plan ${plan.id}: ${plan.changes[0] ?? ""}`,
      );
      live = await this.confirmLive(plan.versionId);
    }
    if (live !== plan.versionId) {
      throw new Refusal(
        "PUBLISH_NOT_CONFIRMED",
        "Cloudflare does not show the approved version at 100% yet.",
        { planId: plan.id, liveVersionId: live },
      );
    }
    const index = state.releases.length;
    await this.store.putReleaseFiles(index, await this.store.planFiles(plan.id));
    state.releases.push({
      versionId: plan.versionId,
      kind: plan.kind,
      planId: plan.id,
      restores: plan.restoresRelease,
      at: this.timestamp(),
      ...(plan.contentSha256 === undefined ? {} : { contentSha256: plan.contentSha256 }),
    });
    plan.status = "published";
    plan.publishedAt = this.timestamp();
    plan.publishMs = this.now() - started;
    await this.store.save(state);
  }

  private requireReady(state: State): number {
    const index = currentReleaseIndex(state);
    if (index === null) throw new Refusal("NOT_SET_UP", "The site has no first release yet.");
    return index;
  }

  private requireNoPublishingPlan(state: State): void {
    const publishing = Object.values(state.plans).find((plan) => plan.status === "publishing");
    if (publishing !== undefined) {
      throw new Refusal(
        "PLAN_PENDING",
        `The owner already approved plan ${publishing.id}. Call plan_status to finish publishing it first.`,
        {
          pendingPlanId: publishing.id,
        },
      );
    }
  }

  private requireNoPendingPlan(state: State): void {
    this.requireNoPublishingPlan(state);
    const pending = pendingPlan(state);
    if (pending !== null) {
      throw new Refusal(
        "PLAN_PENDING",
        "Another plan is waiting for the owner. Wait for it, or discard it, before a new plan.",
        {
          pendingPlanId: pending.id,
          reviewUrl: this.reviewUrl(pending.id),
        },
      );
    }
  }

  // A secret change or a code deploy makes a new live version. When that version is this one and it carries the
  // released content unchanged, it becomes the current release; any other live version is drift.
  private async requireLiveIsRelease(state: State, index: number): Promise<number> {
    const live = await this.cloudflare.liveVersionId();
    const release = state.releases[index];
    const expected = release?.versionId ?? null;
    if (live === expected) return index;
    const files = await this.store.releaseFiles(index);
    const releasedSha256 = release?.contentSha256 ?? sha256Hex(JSON.stringify(siteContent(files)));
    const runsReleasedContent =
      live === this.running.versionId && sha256Hex(this.running.contentJson) === releasedSha256;
    if (!runsReleasedContent) {
      throw new Refusal(
        "LIVE_DRIFTED",
        "The live site changed outside this tool, or an update is still reaching this server. Try again in a minute; if it repeats, ask for help.",
        {
          liveVersionId: live,
          expectedVersionId: expected,
        },
      );
    }
    const adopted = state.releases.length;
    await this.store.putReleaseFiles(adopted, files);
    state.releases.push({
      versionId: live,
      kind: "adopt",
      planId: null,
      restores: state.releases[index]?.restores ?? index,
      at: this.timestamp(),
      contentSha256: releasedSha256,
    });
    await this.store.save(state);
    return adopted;
  }

  private async uploadPlan(
    state: State,
    input: {
      kind: PlanKind;
      changes: readonly string[];
      files: Files;
      baseRelease: number;
      restoresRelease: number | null;
      warnings?: readonly SiteFinding[];
    },
  ): Promise<PlanView> {
    const id = randomToken(PLAN_ID_BYTES, "hex");
    const contentJson = JSON.stringify(siteContent(input.files));
    const base = await this.store.releaseFiles(input.baseRelease);
    const started = this.now();
    let uploaded: Awaited<ReturnType<CloudflareApi["uploadVersion"]>>;
    try {
      uploaded = await this.cloudflare.uploadVersion({
        contentJson,
        message: `plan ${id}: ${input.changes.join("; ")}`,
        tag: `plan-${id}`,
      });
    } catch (error) {
      throw new Refusal(
        "UPLOAD_FAILED",
        "The new version did not upload. Nothing changed on the live site.",
        { reason: errorMessage(error) },
      );
    }
    await this.store.putPlanFiles(id, input.files);
    const plan: Plan = {
      id,
      kind: input.kind,
      status: "planned",
      changes: [...input.changes],
      baseRelease: input.baseRelease,
      baseVersionId: state.releases[input.baseRelease]?.versionId ?? "",
      versionId: uploaded.versionId,
      previewUrl: uploaded.previewUrl,
      files: changedFiles(base, input.files),
      restoresRelease: input.restoresRelease,
      createdAt: this.timestamp(),
      approvedBy: null,
      approvedAt: null,
      publishedAt: null,
      uploadMs: this.now() - started,
      publishMs: null,
      contentSha256: sha256Hex(contentJson),
    };
    state.plans[id] = plan;
    await this.store.save(state);
    return this.view(plan, state, undefined, input.warnings);
  }

  // MCP tools.

  readSite(path?: string): Promise<{ files: string[] } | { path: string; content: string }> {
    return this.unlocked(async () => {
      const state = await this.store.load();
      const index = this.requireReady(state);
      this.requireNoPublishingPlan(state);
      const files = await this.store.releaseFiles(index);
      if (path === undefined) return { files: Object.keys(files).toSorted() };
      const content = files[assertEditablePath(path)];
      if (content === undefined)
        throw new Refusal("BAD_REQUEST", `The live site has no file ${path}.`, { path });
      return { path, content };
    });
  }

  currentRelease(): Promise<{
    readonly releaseIndex: number;
    readonly files: Files;
    readonly pendingPlanId: string | null;
    readonly productionUrl: string | null;
  }> {
    return this.unlocked(async () => {
      const state = await this.store.load();
      const releaseIndex = this.requireReady(state);
      const files = await this.store.releaseFiles(releaseIndex);
      const pending = pendingPlan(state);
      return {
        releaseIndex,
        files,
        pendingPlanId: pending?.id ?? null,
        productionUrl: state.productionUrl,
      };
    });
  }

  checkSite(): Promise<SiteCheckReport> {
    return this.unlocked(async () => {
      const state = await this.store.load();
      const index = this.requireReady(state);
      const files = await this.store.releaseFiles(index);
      return siteCheck(files);
    });
  }

  changePlan(input: {
    changes: readonly string[];
    files?: FileEdits;
    ops?: readonly PatchOp[];
  }): Promise<PlanView> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const index = this.requireReady(state);
      this.requireNoPendingPlan(state);
      this.requireNoCodeDeploy(state);
      if (input.changes.length === 0)
        throw new Refusal("BAD_REQUEST", "List at least one change in plain words.");
      const current = await this.store.releaseFiles(index);
      const patched =
        input.ops !== undefined && input.ops.length > 0
          ? applyPatchOps(current, input.ops)
          : current;
      const next = applyEdits(patched, input.files ?? {});
      if (changedFiles(current, next).length === 0)
        throw new Refusal("NO_CHANGES", "The files match the live site already.");
      siteContent(next);
      const report = siteCheck(next);
      const warnings = report.findings.filter(
        (finding) => finding.severity === "warning" || finding.severity === "error",
      );
      const base = await this.requireLiveIsRelease(state, index);
      return this.uploadPlan(state, {
        kind: "change",
        changes: input.changes,
        files: next,
        baseRelease: base,
        restoresRelease: null,
        warnings,
      });
    });
  }

  undoLastChange(): Promise<PlanView> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const index = this.requireReady(state);
      this.requireNoPendingPlan(state);
      this.requireNoCodeDeploy(state);
      const target = undoTargetIndex(state.releases);
      const targetRelease = target === null ? undefined : state.releases[target];
      if (target === null || targetRelease === undefined)
        throw new Refusal("NO_PREVIOUS_VERSION", "There is no earlier version to go back to.");
      const files = await this.store.releaseFiles(target);
      if (changedFiles(await this.store.releaseFiles(index), files).length === 0) {
        throw new Refusal(
          "NO_CHANGES",
          "The earlier version has the same content as the live site.",
        );
      }
      const base = await this.requireLiveIsRelease(state, index);
      return this.uploadPlan(state, {
        kind: "undo",
        changes: [`Undo: put the site back the way it was on ${targetRelease.at}.`],
        files,
        baseRelease: base,
        restoresRelease: targetRelease.restores ?? target,
      });
    });
  }

  discardPlan(planId: string): Promise<PlanView> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const plan = state.plans[planId];
      if (plan === undefined) throw new Refusal("PLAN_NOT_FOUND", `No plan ${planId}.`);
      if (plan.status === "publishing" && this.mayStillLand(plan)) {
        throw new Refusal(
          "PLAN_NOT_PUBLISHABLE",
          `The owner approved plan ${planId} and its publish may still land. Call plan_status to finish it.`,
        );
      }
      const isStuckAndNotLive =
        plan.status === "publishing" && (await this.cloudflare.liveVersionId()) !== plan.versionId;
      if (plan.status !== "planned" && !isStuckAndNotLive)
        throw new Refusal("PLAN_NOT_PUBLISHABLE", `Plan ${planId} is ${plan.status}.`);
      plan.status = "discarded";
      await this.store.save(state);
      return this.view(plan, state);
    });
  }

  planStatus(planId: string): Promise<PlanView> {
    return this.serialized(async () => {
      const state = await this.store.load();
      if (state.plans[planId] === undefined)
        throw new Refusal("PLAN_NOT_FOUND", `No plan ${planId}.`);
      let publishError: string | undefined;
      try {
        await this.completePublish(state);
      } catch (error) {
        publishError = errorMessage(error);
      }
      const plan = state.plans[planId];
      if (plan === undefined) throw new Refusal("PLAN_NOT_FOUND", `No plan ${planId}.`);
      return this.view(plan, state, publishError);
    });
  }

  // Studio passkey sign-in: pinned owner passkey with userVerification required.

  studioAuthOptions(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const context = this.context();
      const options = await authenticationOptions(state, context);
      storeChallenge(state, context, options.challenge, "studio-signin", {});
      await this.store.save(state);
      return { options };
    });
  }

  studioAuthVerify(response: unknown): Promise<{ credentialId: string; generation: number }> {
    return this.serialized(async () => {
      if (!isApprovalResponse(response))
        throw new Refusal("BAD_REQUEST", "The passkey answer is missing.");
      const state = await this.store.load();
      const context = this.context();
      let stored: ReturnType<typeof consumeChallenge>;
      try {
        stored = consumeChallenge(
          state,
          context,
          response.response.clientDataJSON,
          "studio-signin",
        );
      } finally {
        await this.store.save(state);
      }
      const credential = await verifyPinnedAssertion(
        state,
        context,
        response as AuthenticationResponseJSON,
        stored,
      );
      await this.store.save(state);
      return { credentialId: credential.id, generation: state.passkeyResets.length };
    });
  }

  // Review page.

  review(planId: string): Promise<{
    view: PlanView;
    edits: FileEdit[];
    previewLink: string;
    affectedRoutes: AffectedRouteLink[];
    beforeFiles: Files;
    afterFiles: Files;
    checkReport: SiteCheckReport;
  }> {
    return this.unlocked(async () => {
      const state = await this.store.load();
      const plan = state.plans[planId];
      if (plan === undefined) throw new Refusal("PLAN_NOT_FOUND", "No such plan.");
      const beforeFiles = await this.store.releaseFiles(plan.baseRelease);
      const afterFiles = await this.store.planFiles(plan.id);
      const edits = plan.files.map((file) => ({
        path: file.path,
        change: file.change,
        before: beforeFiles[file.path] ?? null,
        after: afterFiles[file.path] ?? null,
      }));
      const previewLink = signedPreviewLink(
        plan.previewUrl,
        this.previewSecret,
        plan.versionId,
        this.now(),
      );

      const routeSet = new Set<string>();
      for (const file of plan.files) {
        const pageRoute = pageRouteOf(file.path);
        if (pageRoute !== null && file.change !== "deleted") {
          routeSet.add(pageKeyToPathname(pageRoute));
          continue;
        }
        if (
          file.path.startsWith("content/posts/") &&
          file.path.endsWith(".md") &&
          file.change !== "deleted"
        ) {
          const slug = file.path.slice("content/posts/".length, -".md".length);
          routeSet.add(`/posts/${slug}`);
          continue;
        }
        routeSet.add("/");
      }
      if (routeSet.size === 0) routeSet.add("/");

      const affectedRoutes: AffectedRouteLink[] = [...routeSet].toSorted().map((route) => {
        const target = new URL(route, plan.previewUrl);
        return {
          route,
          label: route === "/" ? "Home (/)" : route,
          previewLink: signedPreviewLink(
            target.toString(),
            this.previewSecret,
            plan.versionId,
            this.now(),
          ),
        };
      });

      const checkReport = siteCheck(afterFiles);
      const warnings = checkReport.findings.filter(
        (f) => f.severity === "warning" || f.severity === "error",
      );

      return {
        view: this.view(plan, state, undefined, warnings),
        edits,
        previewLink,
        affectedRoutes,
        beforeFiles,
        afterFiles,
        checkReport,
      };
    });
  }

  approveOptions(planId: string): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const plan = state.plans[planId];
      if (plan === undefined) throw new Refusal("PLAN_NOT_FOUND", `No plan ${planId}.`);
      if (plan.status !== "planned")
        throw new Refusal("PLAN_NOT_PUBLISHABLE", `Plan ${planId} is ${plan.status}.`);
      const context = this.context();
      const options = await authenticationOptions(state, context);
      storeChallenge(state, context, options.challenge, "approve", {
        planId,
        versionId: plan.versionId,
      });
      await this.store.save(state);
      return { options };
    });
  }

  approveAndPublish(planId: string, response: unknown): Promise<PlanView> {
    return this.serialized(async () => {
      if (!isApprovalResponse(response))
        throw new Refusal("BAD_REQUEST", "The passkey answer is missing.");
      const state = await this.store.load();
      const context = this.context();
      const plan = state.plans[planId];
      if (plan === undefined) throw new Refusal("PLAN_NOT_FOUND", `No plan ${planId}.`);
      let stored: ReturnType<typeof consumeChallenge>;
      try {
        stored = consumeChallenge(state, context, response.response.clientDataJSON, "approve");
      } finally {
        await this.store.save(state);
      }
      if (stored.planId !== planId || stored.versionId !== plan.versionId) {
        throw new Refusal(
          "CHALLENGE_MISMATCH",
          "This challenge was issued for another plan or version.",
        );
      }
      this.requireNoCodeDeploy(state);
      const refusal = approveRefusal(plan, await this.cloudflare.liveVersionId());
      if (refusal !== null) throw refusal;
      const credential = await verifyPinnedAssertion(
        state,
        context,
        response as AuthenticationResponseJSON,
        stored,
      );
      plan.status = "publishing";
      plan.approvedBy = credential.id;
      plan.approvedAt = this.timestamp();
      await this.store.save(state);
      try {
        await this.completePublish(state);
      } catch (error) {
        return this.view(plan, state, errorMessage(error));
      }
      return this.view(plan, state);
    });
  }

  retryPublish(planId: string): Promise<PlanView> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const plan = state.plans[planId];
      if (plan === undefined) throw new Refusal("PLAN_NOT_FOUND", `No plan ${planId}.`);
      try {
        await this.completePublish(state);
      } catch (error) {
        return this.view(plan, state, errorMessage(error));
      }
      return this.view(plan, state);
    });
  }

  // Passkeys: the first one through the attended setup link; more only with an answer from a pinned one.

  private requireSetupToken(state: State, token: string): void {
    const stored = state.setupToken;
    const valid =
      stored !== null &&
      stored.expiresAt > this.now() &&
      tokenMatchesHash(token, stored.hash) &&
      state.credentials.length === 0;
    if (!valid)
      throw new Refusal("SETUP_TOKEN_INVALID", "The setup link is not valid. Ask for a new one.");
  }

  private requireGrant(state: State, grantId: string | undefined): AddPasskeyGrant {
    const grant = state.addPasskeyGrants.find((candidate) => candidate.id === grantId);
    if (grant === undefined || grant.used || grant.expiresAt <= this.now()) {
      throw new Refusal(
        "PINNED_ASSERTION_REQUIRED",
        "Adding a passkey needs a fresh answer from a passkey that is already pinned.",
      );
    }
    return grant;
  }

  setupOptions(token: string): Promise<{ options: PublicKeyCredentialCreationOptionsJSON }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const context = this.context();
      dropExpired(state, context.now);
      this.requireSetupToken(state, token);
      const options = await registrationOptions(state, context);
      storeChallenge(state, context, options.challenge, "setup-register", {});
      await this.store.save(state);
      return { options };
    });
  }

  setupVerify(token: string, response: unknown, label: string): Promise<{ pinned: string }> {
    return this.serialized(async () => {
      if (!isApprovalResponse(response))
        throw new Refusal("BAD_REQUEST", "The new passkey is missing.");
      const state = await this.store.load();
      const context = this.context();
      this.requireSetupToken(state, token);
      let stored: ReturnType<typeof consumeChallenge>;
      try {
        stored = consumeChallenge(
          state,
          context,
          response.response.clientDataJSON,
          "setup-register",
        );
      } finally {
        await this.store.save(state);
      }
      const credential = await verifyRegistration(
        context,
        response as unknown as RegistrationResponseJSON,
        stored,
      );
      state.credentials.push({
        ...credential,
        label,
        pinnedAt: this.timestamp(),
        pinnedWith: "attended-setup",
      });
      state.setupToken = null;
      await this.store.save(state);
      return { pinned: credential.id };
    });
  }

  addPasskeyAssertOptions(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const context = this.context();
      const options = await authenticationOptions(state, context);
      storeChallenge(state, context, options.challenge, "add-passkey-assert", {});
      await this.store.save(state);
      return { options };
    });
  }

  addPasskeyAssertVerify(response: unknown): Promise<{ grantId: string; expiresAt: string }> {
    return this.serialized(async () => {
      if (!isApprovalResponse(response))
        throw new Refusal("BAD_REQUEST", "The passkey answer is missing.");
      const state = await this.store.load();
      const context = this.context();
      let stored: ReturnType<typeof consumeChallenge>;
      try {
        stored = consumeChallenge(
          state,
          context,
          response.response.clientDataJSON,
          "add-passkey-assert",
        );
      } finally {
        await this.store.save(state);
      }
      const credential = await verifyPinnedAssertion(
        state,
        context,
        response as AuthenticationResponseJSON,
        stored,
      );
      const grant = {
        id: randomToken(16, "base64url"),
        assertedBy: credential.id,
        expiresAt: context.now + ADD_PASSKEY_GRANT_TTL_MS,
        used: false,
      };
      state.addPasskeyGrants.push(grant);
      await this.store.save(state);
      return { grantId: grant.id, expiresAt: new Date(grant.expiresAt).toISOString() };
    });
  }

  addPasskeyRegisterOptions(
    grantId: string | undefined,
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON }> {
    return this.serialized(async () => {
      const state = await this.store.load();
      const context = this.context();
      dropExpired(state, context.now);
      const grant = this.requireGrant(state, grantId);
      const options = await registrationOptions(state, context);
      storeChallenge(state, context, options.challenge, "add-passkey-register", {
        grantId: grant.id,
      });
      await this.store.save(state);
      return { options };
    });
  }

  addPasskeyRegisterVerify(
    grantId: string | undefined,
    response: unknown,
    label: string,
  ): Promise<{ pinned: string }> {
    return this.serialized(async () => {
      if (!isApprovalResponse(response))
        throw new Refusal("BAD_REQUEST", "The new passkey is missing.");
      const state = await this.store.load();
      const context = this.context();
      const grant = this.requireGrant(state, grantId);
      let stored: ReturnType<typeof consumeChallenge>;
      try {
        stored = consumeChallenge(
          state,
          context,
          response.response.clientDataJSON,
          "add-passkey-register",
        );
      } finally {
        await this.store.save(state);
      }
      if (stored.grantId !== grant.id)
        throw new Refusal("CHALLENGE_MISMATCH", "This challenge was issued for another grant.");
      grant.used = true;
      await this.store.save(state);
      const credential = await verifyRegistration(
        context,
        response as unknown as RegistrationResponseJSON,
        stored,
      );
      state.credentials.push({
        ...credential,
        label,
        pinnedAt: this.timestamp(),
        pinnedWith: { assertionFrom: grant.assertedBy },
      });
      await this.store.save(state);
      return { pinned: credential.id };
    });
  }
}
