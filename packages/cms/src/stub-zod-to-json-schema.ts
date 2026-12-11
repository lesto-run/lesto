// Bundled in place of zod-to-json-schema (wrangler.jsonc "alias"). The MCP SDK uses it only for zod v3 schemas;
// every tool here declares zod v4 schemas, which the SDK converts with zod's own toJSONSchema.
export function zodToJsonSchema(): never {
  throw new Error(
    "zod v3 schemas are not supported in a @lesto/cms Worker; declare tools with zod v4.",
  );
}
