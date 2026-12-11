// The site Worker with chat channels: the owner changes the site from SMS/iMessage (Sendblue), Slack or Discord.
// To turn it on, point wrangler.jsonc "main" at this file (named worker.ts: the deploy ships dist/worker.js) and add "ai": { "binding": "AI" }; channel credentials are
// D1 settings (bun scripts/channel-setting.ts NAME), never Worker secrets.
import { createCmsWorker, siteControl, type CmsEnv } from "@lesto/cms";
import { withChannels, type AiBinding } from "@lesto/cms-channels";

import contentText from "../content.txt";
import selfModulesText from "../self-modules.txt";

interface SiteEnv extends CmsEnv {
  readonly AI?: AiBinding;
}

const cms: ExportedHandler<SiteEnv> = createCmsWorker({ contentText, selfModulesText });

export default withChannels<SiteEnv>(cms, { siteControl });
