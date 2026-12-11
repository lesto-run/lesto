import type { CliDeps } from "./deps";

export interface WranglerConfig {
  readonly name: string;
  readonly account_id?: string;
  readonly compatibility_date: string;
  readonly compatibility_flags?: readonly string[];
  readonly d1_databases: readonly {
    readonly binding: string;
    readonly database_name: string;
    readonly database_id: string;
  }[];
  readonly kv_namespaces: readonly { readonly binding: string; readonly id: string }[];
  readonly vars: {
    readonly SITE_ORIGIN: string;
    readonly CF_ACCOUNT_ID: string;
    readonly SITE_WORKER_NAME: string;
    readonly SITE_SUBDOMAIN: string;
  };
  readonly [key: string]: unknown;
}

const COMMENT = "//";

// wrangler.jsonc keeps its comments on whole lines, so dropping those lines leaves plain JSON.
export function parseWranglerConfig(text: string): WranglerConfig {
  const json = text
    .split("\n")
    .filter((line) => !line.trim().startsWith(COMMENT))
    .join("\n");
  return JSON.parse(json) as WranglerConfig;
}

export function readWranglerConfig(deps: Pick<CliDeps, "readText">, path: string): WranglerConfig {
  const text = deps.readText(path);
  if (text === null) throw new Error(`${path} does not exist.`);
  return parseWranglerConfig(text);
}

// Keeps the comment lines at the top of the file and rewrites the rest.
export function writeWranglerConfig(
  deps: Pick<CliDeps, "readText" | "writeText">,
  path: string,
  config: WranglerConfig,
): void {
  const header = (deps.readText(path) ?? "")
    .split("\n")
    .filter((line) => line.trim().startsWith(COMMENT));
  deps.writeText(path, [...header, JSON.stringify(config, null, "\t"), ""].join("\n"));
}

export function isPlaceholder(value: string | undefined): boolean {
  return value === undefined || value === "" || value.includes("<");
}
