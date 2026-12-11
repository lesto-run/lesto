// Bundled in place of ajv (wrangler.jsonc "alias"). The MCP SDK builds an Ajv validator only to check elicitation
// answers, which this server never asks for; the stub keeps about 250 KiB of Ajv out of every site version.
const NOT_BUNDLED = "JSON Schema validation (ajv) is not bundled in a @lesto/cms Worker.";

export default class Ajv {
  getSchema(): undefined {
    return undefined;
  }

  compile(): never {
    throw new Error(NOT_BUNDLED);
  }
}
