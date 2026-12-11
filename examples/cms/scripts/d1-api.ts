// Runs one statement on the site's remote D1 through the Cloudflare REST API with bound parameters, authenticated
// by the operator's wrangler login, so a value never appears in a command line or in the SQL text.
import { execFileSync } from "node:child_process";

import { readWranglerConfig } from "./wrangler-config";

interface QueryEnvelope<T> {
  readonly success: boolean;
  readonly errors?: readonly { readonly message?: string }[];
  readonly result?: readonly { readonly results: readonly T[] }[];
}

export async function d1Query<T>(configPath: string, sql: string, params: readonly string[] = []): Promise<readonly T[]> {
  const config = readWranglerConfig(configPath);
  const databaseId = config.d1_databases[0]?.database_id;
  if (databaseId === undefined) throw new Error(`${configPath} names no D1 database.`);
  const token = execFileSync("npx", ["wrangler", "auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1) ?? "";
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${config.account_id}/d1/database/${databaseId}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  const body = (await response.json()) as QueryEnvelope<T>;
  if (!body.success) throw new Error(`D1 query failed (${response.status}): ${(body.errors ?? []).map((error) => error.message).join("; ")}`);
  return body.result?.[0]?.results ?? [];
}
