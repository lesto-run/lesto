/**
 * @lesto/cms-channels — PREVIEW. The site owner changes their @lesto/cms site from a chat.
 *
 *   import { createCmsWorker, siteControl } from "@lesto/cms";
 *   import { withChannels } from "@lesto/cms-channels";
 *   export default withChannels(createCmsWorker({ contentText, selfModulesText }), { siteControl });
 */

export { channelsFetch, withChannels, CHANNELS_PREFIX } from "./worker";
export type { ChannelSite, ChannelsEnv, ChannelsOptions, OwnerCeremony, WaitUntil } from "./worker";

export { DEFAULT_MODEL, SYSTEM_PROMPT, parseDecision, workersAiAssistant } from "./assistant";
export type { Action, AiBinding, Assistant, AssistantInput, Decision, Usage } from "./assistant";

export { CHANNEL_SETTING_NAMES, readChannelSettings } from "./settings";
export type { ChannelSettingName, ChannelSettings } from "./settings";

export { CHANNEL_KINDS } from "./types";
export type { ChannelKind, Inbound, SiteOperations } from "./types";
