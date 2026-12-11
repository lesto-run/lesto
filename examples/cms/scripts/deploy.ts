// bun run deploy: new code for a site that is set up, without changing what it says (SETUP_SECRET=<recovery code>).
// bun run deploy -- --first: the first deploy of a new Worker (setup runs it for you).
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deploy, nodeDeps } from "@lesto/cms/cli";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await deploy(nodeDeps(root), {
  first: process.argv.includes("--first"),
  setupSecret: process.env.SETUP_SECRET ?? "",
});
