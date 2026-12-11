import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const stub = (name: string): string =>
  fileURLToPath(new URL(`./src/bundle-stubs/${name}.ts`, import.meta.url));

// PREVIEW package, like @lesto/ai: it declares no `test:cov`, so scripts/coverage-gate.ts skips it.
// The tests run against the real SQL (node:sqlite stands in for D1) and a software passkey authenticator, and with the
// same module stubs the Worker bundle uses (examples/cms/wrangler.jsonc "alias").
export default defineConfig({
  resolve: {
    alias: [
      { find: /^ajv$/, replacement: stub("ajv") },
      { find: /^ajv-formats$/, replacement: stub("ajv-formats") },
      { find: /^zod-to-json-schema$/, replacement: stub("zod-to-json-schema") },
      { find: /^zod\/v3$/, replacement: stub("zod-v3") },
    ],
  },
  test: {
    server: { deps: { inline: ["@modelcontextprotocol/sdk"] } },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts"],
    },
  },
});
