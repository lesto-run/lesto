import { defineConfig } from "vitest/config";

// PREVIEW package, like @lesto/ai: it declares no `test:cov`, so scripts/coverage-gate.ts skips it.
// The tests run against the real SQL (node:sqlite stands in for D1) and a software passkey authenticator.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts"],
    },
  },
});
