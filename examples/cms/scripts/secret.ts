// printf '%s' "$VALUE" | bun run secret -- <CF_API_TOKEN | SETUP_SECRET | PREVIEW_SECRET | PASSKEY_RESET_UNTIL>
// Writes one setting to the site's D1. It makes no Worker version, so it is safe while a plan waits.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { nodeDeps, secretCommand } from "@lesto/cms/cli";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await secretCommand(nodeDeps(root), process.argv.slice(2), readFileSync(0, "utf8"));
