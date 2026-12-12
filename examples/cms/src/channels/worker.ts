// The site Worker with chat channels: the owner changes the site from SMS/iMessage (Sendblue), Slack, Signal or Discord.
// To turn it on, point wrangler.jsonc "main" at this file and add "ai": { "binding": "AI" }. It is named worker.ts
// because the deploy ships dist/worker.js, and it imports ../worker so the bundle's text modules stay ./content.txt
// and ./self-modules.txt. Channel credentials are D1 settings (bun scripts/channel-setting.ts NAME), never Worker secrets.
import { siteControl, type CmsEnv } from "@lesto/cms";
import { withChannels, type AiBinding } from "@lesto/cms-channels";

import cms from "../worker";

interface SiteEnv extends CmsEnv {
  readonly AI?: AiBinding;
}

export default withChannels<SiteEnv>(cms, { siteControl });
