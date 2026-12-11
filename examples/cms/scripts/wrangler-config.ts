import { readFileSync } from "node:fs";

export interface WranglerConfig {
  readonly account_id: string;
  readonly compatibility_date: string;
  readonly compatibility_flags?: string[];
  readonly vars: { readonly SITE_ORIGIN: string };
  readonly d1_databases: readonly { readonly database_name: string; readonly database_id: string }[];
}

// wrangler.jsonc keeps its comments on whole lines, so dropping those lines leaves plain JSON.
export function readWranglerConfig(path: string): WranglerConfig {
  const text = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  return JSON.parse(text) as WranglerConfig;
}
