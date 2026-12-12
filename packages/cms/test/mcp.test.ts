import assert from "node:assert/strict";
import { test } from "vitest";

import { LeadService } from "../src/leads";
import { handleMcp, type McpServices } from "../src/mcp";
import { MediaService } from "../src/media";
import Ajv from "../src/stub-ajv";
import { zodToJsonSchema } from "../src/stub-zod-to-json-schema";
import { object } from "../src/stub-zod-v3";
import { ORIGIN, post, setUpSite } from "./fakes";
import { SqliteD1 } from "./sqlite-d1";

async function rpc(
  control: Parameters<typeof handleMcp>[1],
  method: string,
  params: unknown = {},
  services?: McpServices,
) {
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
    services,
  );
  return (await response.json()) as {
    result?: {
      tools?: { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
      resources?: { uri: string; name: string }[];
      contents?: { uri: string; text?: string; mimeType?: string }[];
      content?: { text: string }[];
      isError?: boolean;
    };
  };
}

test("the MCP server exposes all 11 tools and site://catalogue + site://playbook resources with bundle stubs in place", async () => {
  const harness = await setUpSite();
  const db = new SqliteD1().asD1();
  const services: McpServices = {
    media: new MediaService({ db, origin: ORIGIN }),
    leads: new LeadService({ db, secret: "test-secret", siteName: "Anaheim Heating" }),
  };

  const listed = await rpc(harness.control, "tools/list", {}, services);
  const tools = listed.result?.tools ?? [];
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      "read_site",
      "site_guide",
      "site_check",
      "change_plan",
      "plan_status",
      "undo_last_change",
      "discard_plan",
      "request_upload_link",
      "ingest_media_url",
      "list_media",
      "list_leads",
    ],
  );
  const changePlanProps = tools.find((tool) => tool.name === "change_plan")?.inputSchema.properties;
  assert.ok(changePlanProps?.files);
  assert.ok(changePlanProps?.ops);

  // MCP resources
  const resources = await rpc(harness.control, "resources/list", {}, services);
  assert.deepEqual(
    (resources.result?.resources ?? []).map((r) => r.uri),
    ["site://catalogue", "site://playbook"],
  );
  const cat = await rpc(harness.control, "resources/read", { uri: "site://catalogue" }, services);
  assert.match(cat.result?.contents?.[0]?.text ?? "", /"schemaVersion": 1/);
  const play = await rpc(harness.control, "resources/read", { uri: "site://playbook" }, services);
  assert.match(play.result?.contents?.[0]?.text ?? "", /OKLCH/i);

  // site_guide and site_check
  const guide = await rpc(
    harness.control,
    "tools/call",
    { name: "site_guide", arguments: { topic: "tokens" } },
    services,
  );
  assert.equal(guide.result?.isError, undefined);
  assert.match(guide.result?.content?.[0]?.text ?? "", /craft-trades/);

  const check = await rpc(
    harness.control,
    "tools/call",
    { name: "site_check", arguments: {} },
    services,
  );
  assert.equal(check.result?.isError, undefined);
  assert.match(check.result?.content?.[0]?.text ?? "", /"score"/);

  // request_upload_link + list_media + list_leads
  const uploadLink = await rpc(
    harness.control,
    "tools/call",
    { name: "request_upload_link", arguments: { altHint: "Panel install" } },
    services,
  );
  assert.equal(uploadLink.result?.isError, undefined);
  assert.match(uploadLink.result?.content?.[0]?.text ?? "", /\/upload\//);

  const mediaList = await rpc(
    harness.control,
    "tools/call",
    { name: "list_media", arguments: {} },
    services,
  );
  assert.equal(mediaList.result?.isError, undefined);

  const leadList = await rpc(
    harness.control,
    "tools/call",
    { name: "list_leads", arguments: { limit: 10 } },
    services,
  );
  assert.equal(leadList.result?.isError, undefined);

  // change_plan with both files & patch ops
  const planned = await rpc(
    harness.control,
    "tools/call",
    {
      name: "change_plan",
      arguments: {
        changes: ["Add a lesson and set editorial theme"],
        files: { "content/posts/lesson.md": post("Lesson") },
        ops: [{ op: "patch_theme", patch: { kit: "editorial-studio" } }],
      },
    },
    services,
  );
  assert.equal(planned.result?.isError, undefined);
  const planBody = JSON.parse(planned.result?.content?.[0]?.text ?? "{}") as {
    status: string;
    files: { path: string }[];
  };
  assert.equal(planBody.status, "planned");
  assert.ok(planBody.files.some((f) => f.path === "content/theme.json"));
  assert.ok(planBody.files.some((f) => f.path === "content/posts/lesson.md"));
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
