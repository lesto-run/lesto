// Bundled in place of zod/v3 (wrangler.jsonc "alias"). The MCP SDK builds a v3 object only from v3 shapes; every tool
// here declares zod v4 shapes.
export function object(): never {
  throw new Error(
    "zod v3 schemas are not supported in a @lesto/cms Worker; declare tools with zod v4.",
  );
}
