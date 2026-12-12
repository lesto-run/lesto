import { SETTINGS_TABLE_SQL } from "@lesto/cms/ops";

// Channel credentials share the site's D1 `settings` table with the operator settings, for the same reason: a
// Worker secret change makes a site version, and wrangler refuses it while an unapproved plan's version is latest.
export const CHANNEL_SETTING_NAMES = [
  "SENDBLUE_API_KEY_ID",
  "SENDBLUE_API_SECRET",
  "SENDBLUE_FROM_NUMBER",
  "SENDBLUE_WEBHOOK_SECRET",
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET",
  "DISCORD_APPLICATION_ID",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_BOT_TOKEN",
  "SIGNAL_BRIDGE_SECRET",
  "SIGNAL_NUMBER",
  "CHANNELS_MODEL",
] as const;

export type ChannelSettingName = (typeof CHANNEL_SETTING_NAMES)[number];
export type ChannelSettings = Readonly<Record<ChannelSettingName, string | null>>;

const PLACEHOLDERS = CHANNEL_SETTING_NAMES.map((_name, index) => `?${index + 1}`).join(", ");

export async function readChannelSettings(db: D1Database): Promise<ChannelSettings> {
  await db.prepare(SETTINGS_TABLE_SQL).run();
  const { results } = await db
    .prepare(`SELECT name, value FROM settings WHERE name IN (${PLACEHOLDERS})`)
    .bind(...CHANNEL_SETTING_NAMES)
    .all<{ name: string; value: string }>();
  const stored = new Map(results.map((row) => [row.name, row.value]));
  return Object.fromEntries(
    CHANNEL_SETTING_NAMES.map((name) => [name, stored.get(name) ?? null]),
  ) as ChannelSettings;
}
