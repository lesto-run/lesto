// Sets one chat channel setting in the site's D1. It makes no Worker version, so it is safe while a plan waits.
// Usage: printf '%s' "$VALUE" | bun scripts/channel-setting.ts <NAME>        (NAME from CHANNEL_SETTING_NAMES)
//        bun scripts/channel-setting.ts --list                              (names that are set; never values)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CHANNEL_SETTING_NAMES, type ChannelSettingName } from "@lesto/cms-channels";
import { d1Query, nodeDeps } from "@lesto/cms/cli";
import { SETTINGS_TABLE_SQL } from "@lesto/cms/ops";

const deps = nodeDeps(join(dirname(fileURLToPath(import.meta.url)), ".."));
const name = process.argv[2] ?? "";

await d1Query(deps, deps.configPath, SETTINGS_TABLE_SQL);
if (name === "--list") {
  const rows = await d1Query<{ name: string }>(deps, deps.configPath, "SELECT name FROM settings");
  const set = new Set(rows.map((row) => row.name));
  for (const setting of CHANNEL_SETTING_NAMES) deps.log(`${set.has(setting) ? "set    " : "missing"} ${setting}`);
} else {
  if (!CHANNEL_SETTING_NAMES.includes(name as ChannelSettingName)) {
    throw new Error(`Usage: printf '%s' "$VALUE" | bun scripts/channel-setting.ts <${CHANNEL_SETTING_NAMES.join(" | ")}>`);
  }
  const value = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  if (value === "") throw new Error(`No value for ${name} on stdin.`);
  if (value !== value.trim()) throw new Error(`${name} starts or ends with whitespace; paste it again without it.`);
  await d1Query(deps, deps.configPath, "INSERT INTO settings (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value", [name, value]);
  deps.log(`${name} set in D1; no Worker version was made.`);
}
