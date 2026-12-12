/**
 * @lesto/cms — PREVIEW. An agent-first CMS + Visual Design Studio on one Cloudflare Worker.
 *
 *   import contentText from "./content.txt";
 *   import selfModulesText from "./self-modules.txt";
 *   export default createCmsWorker({ contentText, selfModulesText });
 */

export { createCmsWorker, siteControl } from "./worker";
export type { CmsBundle, CmsEnv } from "./worker";

export { SiteControl } from "./core";
export type {
  AffectedRouteLink,
  FileEdit,
  PlanView,
  RunningVersion,
  SiteControlDeps,
} from "./core";

export { CONTENT_MODULE, SELF_MODULES, parseSelfCode } from "./cloudflare";
export type { SelfCode } from "./cloudflare";

export { D1Site, REQUIRED_SETTINGS, SETTING_NAMES, SETTINGS_TABLE_SQL, ensureSchema } from "./d1";
export type { SettingName, Settings } from "./d1";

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
  assertPublicHttpsUrl,
  readImageDimensions,
  sniffImageMime,
  stripImageMetadata,
} from "./media";
export type {
  ImagesBinding,
  MediaBucket,
  MediaBucketObject,
  MediaDeps,
  MediaRecord,
  MediaVariant,
} from "./media";

export {
  LEAD_MIN_SUBMIT_MS,
  LEAD_RATE_LIMIT_MAX,
  LEAD_RATE_LIMIT_WINDOW_MS,
  LEAD_TOKEN_MAX_AGE_MS,
  LeadService,
  signLeadToken,
  verifyLeadToken,
} from "./leads";
export type { LeadRecord, LeadServiceDeps } from "./leads";

export { applyPatchOps, PatchOpSchema, resolvePageFilePath } from "./patch";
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

export { sha256Hex } from "./passkey";
export { Refusal } from "./refusal";
export type { RefusalCode } from "./refusal";
