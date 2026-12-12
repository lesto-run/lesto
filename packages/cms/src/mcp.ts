import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

import type { SiteControl } from "./core";
import { siteCatalogue, siteGuide, sitePlaybook } from "./guide";
import type { LeadService } from "./leads";
import type { MediaService } from "./media";
import { PatchOpSchema } from "./patch";
import { Refusal } from "./refusal";

export interface McpServices {
  readonly media?: MediaService;
  readonly leads?: LeadService;
}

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

function buildServer(control: SiteControl, services: McpServices = {}): McpServer {
  const server = new McpServer({ name: "owner-site", version: "0.4.0" });

  // Standard MCP Resources: catalogue (Zod v4 JSON schemas + examples) and conversion/design playbook.
  server.registerResource(
    "site-catalogue",
    "site://catalogue",
    {
      title: "Site Design & Section Catalogue",
      description:
        "Complete Zod v4 JSON Schemas for business.json, theme.json, nav.json, pages/*.json, all 11 expressive section blocks, art-direction kits, curated fonts, and patch ops.",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "site://catalogue",
          mimeType: "application/json",
          text: JSON.stringify(siteCatalogue(), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    "site-playbook",
    "site://playbook",
    {
      title: "Art-Direction & Local-Business Conversion Playbook",
      description:
        "Head-of-Design and conversion craft guide: OKLCH colour pairing, anti-cookie-cutter layout cadence, headline formulas, WCAG AA rules, and safe MCP workflow.",
      mimeType: "text/markdown",
    },
    async () => ({
      contents: [
        {
          uri: "site://playbook",
          mimeType: "text/markdown",
          text: sitePlaybook(),
        },
      ],
    }),
  );

  server.registerTool(
    "read_site",
    {
      description:
        "List every editable file on the live site (site.md, business.json, theme.json, nav.json, pages/**/*.json, posts/*.md), or read one file's full content. Always read before planning a change.",
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe(
            "A path such as content/pages/home.json or content/theme.json. Omit to list files.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ path }) => respond(() => control.readSite(path)),
  );

  server.registerTool(
    "site_guide",
    {
      description:
        "Read-only mirror of site://catalogue and site://playbook. Fetch section JSON schemas, OKLCH design token options, art-direction kits, curated fonts, patch op examples, and conversion craft rules before designing or editing pages.",
      inputSchema: {
        topic: z
          .enum(["all", "catalogue", "playbook", "sections", "tokens"])
          .optional()
          .describe("Slice to retrieve: all, catalogue, playbook, sections, or tokens."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ topic }) => respond(async () => siteGuide(topic)),
  );

  server.registerTool(
    "site_check",
    {
      description:
        "Run a non-destructive design, conversion, accessibility, and SEO audit over the live site (WCAG AA contrast, missing phone CTA/hours/contact form, 'Coming Soon' placeholders, vague anchor copy, missing alt text, meta descriptions).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => respond(() => control.checkSite()),
  );

  server.registerTool(
    "change_plan",
    {
      description:
        "Plan a change to the owner's site. Accepts targeted section/JSON patch `ops` (insert_section, update_section, move_section, remove_section, patch_theme, patch_business, patch_nav, append_review, json_patch) and/or full-file `files` edits (null deletes a file). Validates all schemas, internal nav links, reserved routes, and WCAG AA contrast, uploads a private immutable preview version, attaches non-blocking site_check warnings, and returns a review link for the owner to approve with their passkey. Never changes the live site.",
      inputSchema: {
        changes: z
          .array(z.string().min(1))
          .min(1)
          .describe("Each change in plain words for the owner."),
        files: z
          .record(z.string(), z.string().nullable())
          .optional()
          .describe("Optional map of file path to full file content, or null to delete."),
        ops: z
          .array(PatchOpSchema)
          .optional()
          .describe("Optional ordered list of section-level or JSON-patch operations."),
      },
      annotations: { destructiveHint: false },
    },
    async ({ changes, files, ops }) =>
      respond(() =>
        control.changePlan({
          changes,
          ...(files === undefined ? {} : { files }),
          ...(ops === undefined ? {} : { ops }),
        }),
      ),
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

  server.registerTool(
    "request_upload_link",
    {
      description:
        "Create a one-time, 30-minute mobile upload link so the owner can pick photos from their phone. Uploaded photos are EXIF-stripped, resized into 5 AVIF/WebP widths in R2, and never served live until referenced by an approved plan.",
      inputSchema: {
        altHint: z
          .string()
          .optional()
          .describe("Suggested alt text describing what the photo will depict."),
      },
      annotations: { destructiveHint: false },
    },
    async ({ altHint }) =>
      respond(async () => {
        if (services.media === undefined) {
          throw new Refusal(
            "BAD_REQUEST",
            "Media storage is not configured on this site instance.",
          );
        }
        return services.media.createUploadLink(altHint);
      }),
  );

  server.registerTool(
    "ingest_media_url",
    {
      description:
        "Fetch a public HTTPS image URL (<= 10 MB, magic-byte MIME verified, strict SSRF guard), strip EXIF metadata, resize into 5 AVIF/WebP widths in R2, and return its content-addressed image:<sha256> reference.",
      inputSchema: {
        url: z.string().url().describe("Public HTTPS URL of the image to ingest."),
        alt: z.string().min(1).describe("Descriptive alt text for accessibility."),
      },
      annotations: { destructiveHint: false },
    },
    async ({ url, alt }) =>
      respond(async () => {
        if (services.media === undefined) {
          throw new Refusal(
            "BAD_REQUEST",
            "Media storage is not configured on this site instance.",
          );
        }
        const record = await services.media.ingestFromUrl(url, alt);
        return { ref: `image:${record.hash}`, ...record };
      }),
  );

  server.registerTool(
    "list_media",
    {
      description:
        "List uploaded and ingested media assets with their image:<sha256> reference, dimensions, MIME type, alt text, and AVIF/WebP variants.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      respond(async () => {
        if (services.media === undefined) return { media: [] };
        const records = await services.media.listMedia();
        return {
          media: records.map((record) => ({
            ref: `image:${record.hash}`,
            hash: record.hash,
            mime: record.mime,
            width: record.width,
            height: record.height,
            bytes: record.bytes,
            alt: record.alt,
            source: record.source,
            variants: record.variants,
            createdAt: record.createdAt,
          })),
        };
      }),
  );

  server.registerTool(
    "list_leads",
    {
      description:
        "Read-only list of recent contact form lead submissions stored in D1 (name, email, phone, service, message, timestamp).",
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of recent leads to return (default 25)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) =>
      respond(async () => {
        if (services.leads === undefined) return { leads: [] };
        return { leads: await services.leads.listLeads(limit ?? 25) };
      }),
  );

  return server;
}

export async function handleMcp(
  request: Request,
  control: SiteControl,
  services?: McpServices,
): Promise<Response> {
  const server = buildServer(control, services);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
