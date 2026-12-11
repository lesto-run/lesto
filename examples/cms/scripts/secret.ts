// Sets one operator setting in the site's D1. It makes no Worker version, so it is safe while a plan waits.
// Usage: printf '%s' "$VALUE" | npm run secret -- <CF_API_TOKEN | SETUP_SECRET | PREVIEW_SECRET | PASSKEY_RESET_UNTIL>
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SETTING_NAMES, SETTINGS_TABLE_SQL, sha256Hex, type SettingName } from "@lesto/cms/ops";
import { d1Query } from "./d1-api";

const CONFIG = process.env.WRANGLER_CONFIG ?? join(dirname(fileURLToPath(import.meta.url)), "..", "wrangler.jsonc");

const given = process.argv[2] ?? "";
const isSetupSecret = given === "SETUP_SECRET";
const name = isSetupSecret ? "SETUP_SECRET_SHA256" : given;
if (!SETTING_NAMES.includes(name as SettingName)) {
  throw new Error("Usage: npm run secret -- <CF_API_TOKEN | SETUP_SECRET | PREVIEW_SECRET | PASSKEY_RESET_UNTIL> with the value on stdin.");
}
const value = readFileSync(0, "utf8").replace(/\r?\n$/, "");
if (value === "") throw new Error(`No value for ${given} on stdin.`);

await d1Query(CONFIG, SETTINGS_TABLE_SQL);
await d1Query(CONFIG, "INSERT INTO settings (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value", [
  name,
  isSetupSecret ? sha256Hex(value) : value,
]);
console.log(`${given} set in D1 as ${name}; no Worker version was made.`);
