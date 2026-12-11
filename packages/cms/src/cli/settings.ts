import { SETTING_NAMES, SETTINGS_TABLE_SQL, type SettingName } from "../d1";
import { sha256Hex } from "../passkey";
import { d1Query } from "./d1-query";
import type { CliDeps } from "./deps";

const UPSERT =
  "INSERT INTO settings (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value";
const USAGE = `Usage: printf '%s' "$VALUE" | bun run secret -- <CF_API_TOKEN | SETUP_SECRET | PREVIEW_SECRET | PASSKEY_RESET_UNTIL>`;

type SettingDeps = Pick<CliDeps, "readText" | "fetch" | "exec">;

// SETUP_SECRET is stored only as its SHA-256; every other setting is stored as given.
export function storedSetting(given: string, value: string): { name: SettingName; value: string } {
  const isSetupSecret = given === "SETUP_SECRET";
  const name = isSetupSecret ? "SETUP_SECRET_SHA256" : given;
  if (!SETTING_NAMES.includes(name as SettingName)) throw new Error(USAGE);
  if (value === "") throw new Error(`No value for ${given}.`);
  if (value !== value.trim())
    throw new Error(
      `The value for ${given} starts or ends with whitespace; paste it again without it.`,
    );
  return { name: name as SettingName, value: isSetupSecret ? sha256Hex(value) : value };
}

// Writes one setting to the site's D1. It makes no Worker version, so it is safe while a plan waits.
export async function putSetting(
  deps: SettingDeps,
  configPath: string,
  given: string,
  value: string,
): Promise<SettingName> {
  const stored = storedSetting(given, value);
  await d1Query(deps, configPath, SETTINGS_TABLE_SQL);
  await d1Query(deps, configPath, UPSERT, [stored.name, stored.value]);
  return stored.name;
}

export async function readStoredSettings(
  deps: SettingDeps,
  configPath: string,
): Promise<Map<string, string>> {
  await d1Query(deps, configPath, SETTINGS_TABLE_SQL);
  const rows = await d1Query<{ name: string; value: string }>(
    deps,
    configPath,
    "SELECT name, value FROM settings",
  );
  return new Map(rows.map((row) => [row.name, row.value]));
}

// `bun run secret -- NAME` with the value on stdin; one trailing newline from printf/echo is dropped.
export async function secretCommand(
  deps: CliDeps,
  argv: readonly string[],
  stdin: string,
): Promise<void> {
  const given = argv[0] ?? "";
  const name = await putSetting(deps, deps.configPath, given, stdin.replace(/\r?\n$/, ""));
  deps.log(`${given} set in D1 as ${name}; no Worker version was made.`);
}
