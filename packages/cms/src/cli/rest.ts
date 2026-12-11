import type { Fetch } from "./deps";

export const API = "https://api.cloudflare.com/client/v4";

export interface ApiAnswer<T> {
  readonly status: number;
  readonly success: boolean;
  readonly result: T | null;
  readonly errors: readonly { readonly code?: number; readonly message?: string }[];
}

export async function cfCall<T>(
  fetch: Fetch,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiAnswer<T>> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = (await response.json().catch(() => ({}))) as Partial<ApiAnswer<T>>;
  return {
    status: response.status,
    success: parsed.success === true,
    result: parsed.result ?? null,
    errors: parsed.errors ?? [],
  };
}

export function reasons(answer: ApiAnswer<unknown>): string {
  const listed = answer.errors.map(
    (error) => `${error.code ?? "?"}: ${error.message ?? "unknown"}`,
  );
  return `HTTP ${answer.status}${listed.length === 0 ? "" : ` (${listed.join("; ")})`}`;
}

export async function cfResult<T>(
  fetch: Fetch,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const answer = await cfCall<T>(fetch, token, method, path, body);
  if (!answer.success || answer.result === null)
    throw new Error(`Cloudflare API ${method} ${path} failed: ${reasons(answer)}`);
  return answer.result;
}

// The operator's own wrangler login; the scripts never store it.
export function wranglerToken(exec: (command: string, args: readonly string[]) => string): string {
  const printed = exec("npx", ["wrangler", "auth", "token"]).trim().split("\n").at(-1) ?? "";
  if (printed === "") throw new Error("wrangler printed no token: run npx wrangler login first.");
  return printed;
}
