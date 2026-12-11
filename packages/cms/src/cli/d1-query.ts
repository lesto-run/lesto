import type { CliDeps } from "./deps";
import { cfCall, reasons, wranglerToken } from "./rest";
import { readWranglerConfig } from "./wrangler-config";

interface StatementResult<T> {
  readonly success?: boolean;
  readonly results?: readonly T[];
  readonly error?: string;
}

// One statement on the site's remote D1 through the REST API with bound parameters, authenticated by the operator's
// wrangler login, so a value never appears in a command line or in the SQL text.
export async function d1Query<T>(
  deps: Pick<CliDeps, "readText" | "fetch" | "exec">,
  configPath: string,
  sql: string,
  params: readonly string[] = [],
): Promise<readonly T[]> {
  const config = readWranglerConfig(deps, configPath);
  const databaseId = config.d1_databases[0]?.database_id;
  if (databaseId === undefined) throw new Error(`${configPath} names no D1 database.`);
  const accountId = config.account_id ?? config.vars.CF_ACCOUNT_ID;
  const answer = await cfCall<readonly StatementResult<T>[]>(
    deps.fetch,
    wranglerToken(deps.exec),
    "POST",
    `/accounts/${accountId}/d1/database/${databaseId}/query`,
    { sql, params },
  );
  if (!answer.success || answer.result === null)
    throw new Error(`D1 query failed: ${reasons(answer)}`);
  const failed = answer.result.filter((statement) => statement.success !== true);
  if (failed.length > 0 || answer.result.length === 0) {
    throw new Error(
      `D1 statement failed: ${failed.map((statement) => statement.error ?? "no reason given").join("; ") || "no statement ran"}`,
    );
  }
  return answer.result[0]?.results ?? [];
}
