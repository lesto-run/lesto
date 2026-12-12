import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

import type { SiteControl } from "./core";
import { Refusal } from "./refusal";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function respond(work: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await work(), null, 2) }] };
  } catch (error) {
    const body =
      error instanceof Refusal
        ? error.toJSON()
        : {
            refused: "INTERNAL_ERROR",
            message: error instanceof Error ? error.message : String(error),
          };
    return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }], isError: true };
  }
}

function buildServer(control: SiteControl): McpServer {
  const server = new McpServer({ name: "owner-site", version: "0.1.0" });

  server.registerTool(
    "read_site",
    {
      description:
        "List the live site's editable Markdown files, or read one. Read before you plan a change.",
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe("A path such as content/posts/welcome.md. Omit to list files."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ path }) => respond(() => control.readSite(path)),
  );

  server.registerTool(
    "change_plan",
    {
      description:
        "Plan a change to the owner's site. Uploads a private preview version and returns a review link for the owner; send them that link (the preview opens only from it). Never changes the live site. The owner approves on the review page with their passkey, and that approval publishes. Set a file to null to delete it. Files: content/site/site.md (fields name, tagline, seoTitle, seoDescription; noindex: true hides the site from search; the Markdown after its --- block is the home page text, the place for hours, prices, phone and address) and content/posts/<lowercase-name>.md (fields title, summary, published date, then the post body), each starting with a --- field block.",
      inputSchema: {
        changes: z
          .array(z.string().min(1))
          .min(1)
          .describe("Each change in plain words for the owner."),
        files: z
          .record(z.string(), z.string().nullable())
          .describe("Path to the new full file content, or null to delete."),
      },
      annotations: { destructiveHint: false },
    },
    async (input) => respond(() => control.changePlan(input)),
  );

  server.registerTool(
    "plan_status",
    {
      description:
        "Show a plan: whether the owner approved it and whether it is live. Also finishes a publish that the owner approved but that did not complete.",
      inputSchema: { planId: z.string().min(1) },
      annotations: { readOnlyHint: false },
    },
    async ({ planId }) => respond(() => control.planStatus(planId)),
  );

  server.registerTool(
    "undo_last_change",
    {
      description:
        "Plan an undo: put the site back the way it was before the last change. The owner approves it like any change.",
      inputSchema: {},
      annotations: { destructiveHint: false },
    },
    async () => respond(() => control.undoLastChange()),
  );

  server.registerTool(
    "discard_plan",
    {
      description: "Drop a plan that is waiting for the owner. The live site does not change.",
      inputSchema: { planId: z.string().min(1) },
      annotations: { destructiveHint: false },
    },
    async ({ planId }) => respond(() => control.discardPlan(planId)),
  );

  return server;
}

export async function handleMcp(request: Request, control: SiteControl): Promise<Response> {
  const server = buildServer(control);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
