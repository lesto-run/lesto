// bun run setup "Business Name": from your wrangler login to a live site and a passkey setup link.
// Rerun it to finish a setup that stopped; it never creates anything twice.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { nodeDeps, setup, SetupRefused } from "@lesto/cms/cli";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

try {
  const result = await setup(nodeDeps(root), {
    businessName: args.filter((arg) => !arg.startsWith("--")).join(" "),
    allowAccountWideToken: args.includes("--account-wide-token"),
  });
  if (result.kind === "done") {
    console.log(`\nThe site is live (hidden from search for now): ${result.origin}`);
    console.log(`\nOpen this link on the phone you will approve changes with, and make your passkey:\n${result.setupUrl}`);
    console.log(`\nRecovery code. Write it down; it is shown only once. It resets a lost passkey at ${result.origin}/recover:\n${result.recoveryCode}`);
    console.log(`\nThen add ${result.origin}/mcp to Claude.ai or ChatGPT as a custom connector.`);
  }
} catch (error) {
  if (!(error instanceof SetupRefused)) throw error;
  console.error(error.message);
  process.exit(1);
}
