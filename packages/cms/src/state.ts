import type { FileChange, Files } from "./content";

export interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export type ReleaseKind = "bootstrap" | "change" | "undo" | "adopt";

export interface Release {
  readonly versionId: string;
  readonly kind: ReleaseKind;
  readonly planId: string | null;
  readonly restores: number | null;
  readonly at: string;
  // SHA-256 of the content.txt bytes this release uploaded. Releases recorded before it was stored lack it.
  readonly contentSha256?: string;
}

export type PlanKind = "change" | "undo";
export type PlanStatus = "planned" | "publishing" | "published" | "discarded";

export interface Plan {
  readonly id: string;
  readonly kind: PlanKind;
  status: PlanStatus;
  readonly changes: readonly string[];
  readonly baseRelease: number;
  readonly baseVersionId: string;
  readonly versionId: string;
  readonly previewUrl: string;
  readonly files: readonly FileChange[];
  readonly restoresRelease: number | null;
  readonly createdAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  publishedAt: string | null;
  readonly uploadMs: number;
  publishMs: number | null;
  readonly contentSha256?: string;
  deployAttemptedAt?: string;
}

export interface PinnedCredential {
  readonly id: string;
  readonly publicKey: string;
  counter: number;
  readonly transports: readonly string[];
  readonly label: string;
  readonly pinnedAt: string;
  readonly pinnedWith: "attended-setup" | { readonly assertionFrom: string };
}

export type ChallengePurpose =
  | "approve"
  | "setup-register"
  | "add-passkey-assert"
  | "add-passkey-register"
  | "oauth-consent"
  | "studio-signin";

export interface StoredChallenge {
  readonly challenge: string;
  readonly purpose: ChallengePurpose;
  readonly planId: string | null;
  readonly versionId: string | null;
  readonly grantId: string | null;
  readonly consentId: string | null;
  readonly client?: string;
  readonly expiresAt: number;
}

export interface AddPasskeyGrant {
  readonly id: string;
  readonly assertedBy: string;
  readonly expiresAt: number;
  used: boolean;
}

export interface State {
  productionUrl: string | null;
  releases: Release[];
  plans: Record<string, Plan>;
  credentials: PinnedCredential[];
  challenges: StoredChallenge[];
  setupToken: { readonly hash: string; readonly expiresAt: number } | null;
  addPasskeyGrants: AddPasskeyGrant[];
  passkeyResets: { readonly at: string; readonly window: number }[];
  usedConsentHandles: Record<string, number>;
  codeDeploy: { readonly until: number; readonly tokenHash?: string } | null;
  recoveryAttempts: Record<string, number[]>;
}

export function emptyState(): State {
  return {
    productionUrl: null,
    releases: [],
    plans: {},
    credentials: [],
    challenges: [],
    setupToken: null,
    addPasskeyGrants: [],
    passkeyResets: [],
    usedConsentHandles: {},
    codeDeploy: null,
    recoveryAttempts: {},
  };
}

const STATE_KEY = "state";
const releaseFilesKey = (index: number): string => `release-files:${index}`;
const planFilesKey = (planId: string): string => `plan-files:${planId}`;

export class Store {
  private readonly storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  async load(): Promise<State> {
    return { ...emptyState(), ...(await this.storage.get<State>(STATE_KEY)) };
  }

  save(state: State): Promise<void> {
    return this.storage.put(STATE_KEY, state);
  }

  async releaseFiles(index: number): Promise<Files> {
    const files = await this.storage.get<Files>(releaseFilesKey(index));
    if (files === undefined) throw new Error(`release ${index} has no stored files`);
    return files;
  }

  putReleaseFiles(index: number, files: Files): Promise<void> {
    return this.storage.put(releaseFilesKey(index), files);
  }

  async planFiles(planId: string): Promise<Files> {
    const files = await this.storage.get<Files>(planFilesKey(planId));
    if (files === undefined) throw new Error(`plan ${planId} has no stored files`);
    return files;
  }

  putPlanFiles(planId: string, files: Files): Promise<void> {
    return this.storage.put(planFilesKey(planId), files);
  }
}

export function currentReleaseIndex(state: State): number | null {
  return state.releases.length === 0 ? null : state.releases.length - 1;
}

export function pendingPlan(state: State): Plan | null {
  return (
    Object.values(state.plans).find(
      (plan) => plan.status === "planned" || plan.status === "publishing",
    ) ?? null
  );
}
