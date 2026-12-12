import assert from "node:assert/strict";
import { test } from "vitest";

import { cloudflareApi } from "../src/cloudflare";

test("a plan version keeps the Workers AI binding, so a chat channel still has its model after a publish", async () => {
  let metadata: { keep_bindings?: string[] } = {};
  const api = cloudflareApi({
    accountId: "a",
    apiToken: "t",
    workerName: "w",
    subdomain: "s",
    selfModulesText: JSON.stringify({
      mainModule: "worker.js",
      compatibilityDate: "2026-06-01",
      compatibilityFlags: [],
      modules: [],
    }),
    fetch: async (_input, init) => {
      const form = init?.body as FormData;
      metadata = JSON.parse(await (form.get("metadata") as Blob).text()) as typeof metadata;
      return Response.json({ success: true, result: { id: "v-1" } });
    },
  });
  await api.uploadVersion({ contentJson: "{}", message: "m", tag: "t" });
  assert.ok(metadata.keep_bindings?.includes("ai"), JSON.stringify(metadata.keep_bindings));
});
