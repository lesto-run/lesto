import type { CloudflareApi, UploadedVersion } from "../src/cloudflare";
import { SiteControl, type Lock, type RecoveryCodeStore, type RunningVersion } from "../src/core";
import { sha256Hex } from "../src/passkey";
import { Store, type Storage } from "../src/state";
import { SoftAuthenticator } from "../src/soft-authenticator";

export const ORIGIN = "https://control.example.test";
export const PREVIEW_SECRET = "preview-secret-for-tests";
export const RP_ID = "control.example.test";

export class MemoryStorage implements Storage {
  private readonly values = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    const value = this.values.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.values.set(key, structuredClone(value));
  }
}

export type DeployFailure = "before-live" | "after-live";

export class FakeCloudflare implements CloudflareApi {
  live: string | null = null;
  readonly uploads: { versionId: string; contentJson: string }[] = [];
  readonly deploys: string[] = [];
  failNextDeploy: DeployFailure | null = null;
  failNextUpload = false;
  // How many /deployments reads after the next deploy still show the version before it.
  staleReadsAfterDeploy = 0;
  calls = 0;
  private staleLive: { readonly versionId: string | null; remaining: number } | null = null;

  async uploadVersion(input: { contentJson: string }): Promise<UploadedVersion> {
    this.calls += 1;
    if (this.failNextUpload) {
      this.failNextUpload = false;
      throw new Error("Cloudflare API POST /versions failed (403): Authentication error");
    }
    const versionId = `${String(this.uploads.length + 1).padStart(8, "0")}-0000-4000-8000-000000000000`;
    this.uploads.push({ versionId, contentJson: input.contentJson });
    return { versionId, previewUrl: `https://${versionId.slice(0, 8)}-site.example.workers.dev` };
  }

  async deploy(versionId: string): Promise<void> {
    this.calls += 1;
    const failure = this.failNextDeploy;
    this.failNextDeploy = null;
    if (failure === "before-live") throw new Error("network dropped before the deploy");
    this.deploys.push(versionId);
    if (this.staleReadsAfterDeploy > 0)
      this.staleLive = { versionId: this.live, remaining: this.staleReadsAfterDeploy };
    this.staleReadsAfterDeploy = 0;
    this.live = versionId;
    if (failure === "after-live") throw new Error("network dropped after the deploy");
  }

  async liveVersionId(): Promise<string | null> {
    this.calls += 1;
    if (this.staleLive !== null && this.staleLive.remaining > 0) {
      this.staleLive.remaining -= 1;
      return this.staleLive.versionId;
    }
    return this.live;
  }
}

export const RECOVERY_CODE = "recovery-code-for-tests";

export class MemoryRecoveryCode implements RecoveryCodeStore {
  sha256: string | null = sha256Hex(RECOVERY_CODE);

  async replace(expectedSha256: string, nextSha256: string): Promise<boolean> {
    if (this.sha256 !== expectedSha256) return false;
    this.sha256 = nextSha256;
    return true;
  }
}

export const SITE_MD =
  "---\nname: Anaheim Heating\ntagline: Furnace and AC repair\nseoTitle: Furnace repair in Anaheim\nseoDescription: Same-day furnace and AC repair.\n---\n";
export const WELCOME_MD =
  "---\ntitle: Welcome\nsummary: Why we built a site.\npublished: 2026-12-01\n---\n\nHello.\n";

export function post(title: string, body = "Body."): string {
  return `---\ntitle: ${title}\nsummary: A short lesson.\npublished: 2026-12-10\n---\n\n${body}\n`;
}

export interface Harness {
  readonly control: SiteControl;
  readonly storage: MemoryStorage;
  readonly cloudflare: FakeCloudflare;
  readonly store: Store;
  readonly owner: SoftAuthenticator;
  readonly recoveryCode: MemoryRecoveryCode;
  readonly sleeps: number[];
}

export interface SiteOptions {
  readonly lock?: Lock;
}

export const NOT_LIVE: RunningVersion = { versionId: "not-the-live-version", contentJson: "" };

export async function setUpSite(
  now: () => number = Date.now,
  running: RunningVersion = NOT_LIVE,
  options: SiteOptions = {},
): Promise<Harness> {
  const storage = new MemoryStorage();
  const cloudflare = new FakeCloudflare();
  const recoveryCode = new MemoryRecoveryCode();
  const sleeps: number[] = [];
  const control = new SiteControl({
    storage,
    cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: PREVIEW_SECRET,
    running,
    recoveryCode,
    now,
    sleep: async (ms) => void sleeps.push(ms),
  });
  await control.bootstrap({
    "content/site/site.md": SITE_MD,
    "content/posts/welcome.md": WELCOME_MD,
  });
  const store = new Store(storage);
  const owner = new SoftAuthenticator();
  const state = await store.load();
  state.credentials.push({
    id: owner.credentialId,
    publicKey: owner.publicKeyCose,
    counter: 0,
    transports: ["internal"],
    label: "owner phone",
    pinnedAt: "2026-12-10T00:00:00.000Z",
    pinnedWith: "attended-setup",
  });
  await store.save(state);
  if (options.lock === undefined)
    return { control, storage, cloudflare, store, owner, recoveryCode, sleeps };
  const locked = new SiteControl({
    storage,
    cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: PREVIEW_SECRET,
    running,
    recoveryCode,
    now,
    lock: options.lock,
    sleep: async (ms) => void sleeps.push(ms),
  });
  return { control: locked, storage, cloudflare, store, owner, recoveryCode, sleeps };
}

// A request served by another Worker version: same stored state and Cloudflare account, different running version.
export function servedBy(harness: Harness, running: RunningVersion): Harness {
  const control = new SiteControl({
    storage: harness.storage,
    cloudflare: harness.cloudflare,
    origin: ORIGIN,
    productionUrl: "https://site.example.workers.dev",
    previewSecret: PREVIEW_SECRET,
    running,
    recoveryCode: harness.recoveryCode,
    sleep: async (ms) => void harness.sleeps.push(ms),
  });
  return { ...harness, control };
}

export async function approve(
  harness: Harness,
  planId: string,
  authenticator: SoftAuthenticator = harness.owner,
) {
  const { options } = await harness.control.approveOptions(planId);
  return harness.control.approveAndPublish(
    planId,
    authenticator.assert({ challenge: options.challenge, origin: ORIGIN, rpId: RP_ID }),
  );
}
