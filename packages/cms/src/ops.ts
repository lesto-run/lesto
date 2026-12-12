/**
 * @lesto/cms/ops — what operator scripts (deploy, settings, e2e) need, without the Worker entry and its
 * `cloudflare:workers` import, so the scripts run under Bun or Node.
 */

export { CONTENT_MODULE, SELF_MODULES, parseSelfCode } from "./cloudflare";
export type { SelfCode } from "./cloudflare";

export { REQUIRED_SETTINGS, SETTING_NAMES, SETTINGS_TABLE_SQL } from "./d1";
export type { SettingName } from "./d1";

export { gateRefusal, gateRequestOf } from "./gate";
export type { GateRefusal } from "./gate";

export { sha256Hex } from "./passkey";
export { SoftAuthenticator } from "./soft-authenticator";
