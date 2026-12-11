/**
 * @lesto/cms/cli — the operator commands a CMS project runs with Bun: setup, deploy, secret. Each takes injected
 * dependencies (`nodeDeps(root)` for the real ones), so they are tested without Cloudflare.
 */

export { nodeDeps } from "./cli/deps";
export type { CliDeps, Exec, Fetch } from "./cli/deps";
export { deploy, FIRST_DEPLOY_SETTINGS, siteAlreadyAnswers } from "./cli/deploy";
export type { DeployOptions } from "./cli/deploy";
export { d1Query } from "./cli/d1-query";
export { putSetting, readStoredSettings, secretCommand, storedSetting } from "./cli/settings";
export { selfCode } from "./cli/self-copy";
export {
  checkSiteToken,
  setup,
  SetupRefused,
  siteMarkdown,
  tokenLink,
  tokenSteps,
} from "./cli/setup";
export type { SetupOptions, SetupResult, TokenCheck } from "./cli/setup";
export {
  isPlaceholder,
  parseWranglerConfig,
  readWranglerConfig,
  writeWranglerConfig,
} from "./cli/wrangler-config";
export type { WranglerConfig } from "./cli/wrangler-config";
