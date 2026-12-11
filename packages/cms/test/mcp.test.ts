import assert from "node:assert/strict";
import { test } from "vitest";

import Ajv from "../src/bundle-stubs/ajv";
import { zodToJsonSchema } from "../src/bundle-stubs/zod-to-json-schema";
import { object } from "../src/bundle-stubs/zod-v3";
import { handleMcp } from "../src/mcp";
import { post, setUpSite } from "./fakes";

async function rpc(control: Parameters<typeof handleMcp>[1], method: string, params: unknown = {}) {
  const response = await handleMcp(
    new Request("https://control.example.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    control,
  );
  return (await response.json()) as {
    result?: {
      tools?: { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
      content?: { text: string }[];
      isError?: boolean;
    };
  };
}

test("the MCP tools list and run with the bundle's ajv, zod v3 and zod-to-json-schema stubs in place", async () => {
  const harness = await setUpSite();
  const listed = await rpc(harness.control, "tools/list");
  const tools = listed.result?.tools ?? [];
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["read_site", "change_plan", "plan_status", "undo_last_change", "discard_plan"],
  );
  assert.ok(tools.find((tool) => tool.name === "change_plan")?.inputSchema.properties?.files);

  const planned = await rpc(harness.control, "tools/call", {
    name: "change_plan",
    arguments: { changes: ["Add a lesson"], files: { "content/posts/lesson.md": post("Lesson") } },
  });
  assert.equal(planned.result?.isError, undefined);
  assert.match(planned.result?.content?.[0]?.text ?? "", /"status": "planned"/);
});

test("the stubs refuse loudly if a code path ever reaches them", () => {
  assert.throws(() => new Ajv().compile(), /not bundled/);
  assert.equal(new Ajv().getSchema(), undefined);
  assert.throws(() => zodToJsonSchema(), /zod v4/);
  assert.throws(() => object(), /zod v4/);
});

const resolved = async (specifier: string): Promise<unknown> =>
  import(/* @vite-ignore */ specifier);

test("the tests resolve the same aliases as the Worker bundle", async () => {
  assert.equal(((await resolved("ajv")) as { default: unknown }).default, Ajv);
  assert.equal(((await resolved("zod/v3")) as { object: unknown }).object, object);
  assert.equal(
    ((await resolved("zod-to-json-schema")) as { zodToJsonSchema: unknown }).zodToJsonSchema,
    zodToJsonSchema,
  );
});
