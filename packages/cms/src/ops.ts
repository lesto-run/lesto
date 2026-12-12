/**
 * @lesto/cms/ops — what operator scripts, local demos, and e2e tests need, without the Worker entry and its
 * `cloudflare:workers` / OAuthProvider import, so scripts run cleanly under Bun or Node.
 */

export { CONTENT_MODULE, SELF_MODULES, parseSelfCode } from "./cloudflare";
export type { CloudflareApi, SelfCode, UploadedVersion } from "./cloudflare";

export { D1Site, REQUIRED_SETTINGS, SETTING_NAMES, SETTINGS_TABLE_SQL, ensureSchema } from "./d1";
export type { SettingName } from "./d1";

export { SiteControl } from "./core";
export type {
  AffectedRouteLink,
  FileEdit,
  PlanView,
  RunningVersion,
  SiteControlDeps,
} from "./core";

export {
  applyEdits,
  assertEditablePath,
  changedFiles,
  pageKeyToPathname,
  pageRouteOf,
  siteContent,
} from "./content";
export type { FileChange, FileEdits, Files, SiteContent } from "./content";

export { createSite, minifyHtml } from "./site/render";
export type { Site, SiteRenderOptions } from "./site/render";

export * from "./design";

export {
  MEDIA_FORMATS,
  MEDIA_MAX_BYTES,
  MEDIA_REF_REGEX,
  MEDIA_WIDTHS,
  MediaService,
  UPLOAD_TOKEN_TTL_MS,
} from "./media";
export type {
  ImagesBinding,
  MediaBucket,
  MediaBucketObject,
  MediaDeps,
  MediaRecord,
  MediaVariant,
} from "./media";

export { LeadService, signLeadToken, verifyLeadToken } from "./leads";
export type { LeadRecord, LeadServiceDeps } from "./leads";

export { applyPatchOps, PatchOpSchema } from "./patch";
export type { PatchOp } from "./patch";

export { siteCheck } from "./check";
export type { CheckSeverity, SiteCheckReport, SiteFinding } from "./check";

export { siteCatalogue, siteGuide, sitePlaybook } from "./guide";

export { handleMcp } from "./mcp";
export type { McpServices } from "./mcp";

export { computeSemanticDiff, renderReviewPage } from "./review-page";
export type { ReviewPageInput, SemanticChange, SemanticDiffSummary } from "./review-page";

export {
  STUDIO_SESSION_COOKIE,
  STUDIO_SESSION_TTL_MS,
  StudioService,
  renderStudioAppPage,
  renderStudioLoginPage,
} from "./studio";
export type { StudioDraft, StudioDraftInspection, StudioSession } from "./studio";

export { gateRefusal, gateRequestOf } from "./gate";
export type { GateRefusal } from "./gate";

export { sha256Hex } from "./passkey";
export { Refusal } from "./refusal";
export type { RefusalCode } from "./refusal";
export { SoftAuthenticator } from "./soft-authenticator";
export { Store } from "./state";
export type { State, Storage } from "./state";
