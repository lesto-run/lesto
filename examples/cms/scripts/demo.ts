// One-command local interactive demo for @lesto/cms + Visual Design Studio.
// Launches both radically distinct showcase starters side-by-side:
//   - http://127.0.0.1:4321  Alder & Pine Electric (Craft Trades starter)
//   - http://127.0.0.1:4322  Atelier Marceau       (Editorial Studio starter)
// Every server runs real SQLite D1, real release-gated R2 media, real SiteControl + Studio + /review + /mcp + /leads.
// Usage: bun run --cwd examples/cms dev
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import {
  D1Site,
  LeadService,
  MediaService,
  Refusal,
  SiteControl,
  SoftAuthenticator,
  Store,
  StudioService,
  createSite,
  handleMcp,
  renderReviewPage,
  renderStudioAppPage,
  serveFontRequest,
  siteContent,
  type CloudflareApi,
  type Files,
  type MediaBucket,
  type MediaBucketObject,
  type Site,
  type UploadedVersion,
} from "@lesto/cms/ops";

import { loadStarter, type StarterId } from "../starters/load";

// --- Local SQLite stand-in for Cloudflare D1 (works under both Bun 1.3.5 and Node >= 22) ---

type SqlValue = string | number | null;

interface SyncPrepared {
  get(...values: SqlValue[]): unknown;
  all(...values: SqlValue[]): unknown[];
  run(...values: SqlValue[]): { changes?: number | bigint };
}

interface SyncSqliteDb {
  prepare(sql: string): SyncPrepared;
}

async function openMemorySqlite(): Promise<SyncSqliteDb> {
  if ("Bun" in globalThis) {
    const modName = "bun:sqlite";
    const mod = (await import(/* @vite-ignore */ modName)) as {
      Database: new (path: string) => {
        query(sql: string): {
          get(...values: SqlValue[]): unknown;
          all(...values: SqlValue[]): unknown[];
          run(...values: SqlValue[]): { changes?: number };
        };
      };
    };
    const db = new mod.Database(":memory:");
    return {
      prepare(sql: string): SyncPrepared {
        const stmt = db.query(sql);
        return {
          get: (...values) => stmt.get(...values),
          all: (...values) => stmt.all(...values),
          run: (...values) => stmt.run(...values),
        };
      },
    };
  }
  const modName = "node:sqlite";
  const mod = (await import(/* @vite-ignore */ modName)) as {
    DatabaseSync: new (path: string) => SyncSqliteDb;
  };
  return new mod.DatabaseSync(":memory:");
}

class LocalD1Statement {
  private readonly db: SyncSqliteDb;
  private readonly sql: string;
  private values: SqlValue[] = [];

  constructor(db: SyncSqliteDb, sql: string) {
    this.db = db;
    this.sql = sql;
  }

  bind(...values: SqlValue[]): LocalD1Statement {
    const next = new LocalD1Statement(this.db, this.sql);
    next.values = values;
    return next;
  }

  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.values) as T | undefined | null) ?? null;
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.values) as T[] };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result?.changes ?? 0) } };
  }
}

class LocalD1 {
  readonly db: SyncSqliteDb;

  constructor(db: SyncSqliteDb) {
    this.db = db;
  }

  prepare(sql: string): LocalD1Statement {
    return new LocalD1Statement(this.db, sql);
  }

  async batch(statements: LocalD1Statement[]): Promise<unknown[]> {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

// --- Local in-memory R2 bucket ---

class LocalR2Bucket implements MediaBucket {
  private readonly objects = new Map<
    string,
    { bytes: Uint8Array; contentType?: string; etag: string }
  >();

  async put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | string,
    options?: { readonly httpMetadata?: { readonly contentType?: string } },
  ): Promise<void> {
    let bytes: Uint8Array;
    if (typeof value === "string") {
      bytes = new TextEncoder().encode(value);
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value.slice(0));
    } else if (ArrayBuffer.isView(value)) {
      bytes = new Uint8Array(
        value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
      );
    } else {
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        chunks.push(chunk);
        total += chunk.byteLength;
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }
    this.objects.set(key, {
      bytes,
      ...(options?.httpMetadata?.contentType === undefined
        ? {}
        : { contentType: options.httpMetadata.contentType }),
      etag: `"${key}-${bytes.byteLength}"`,
    });
  }

  async get(key: string): Promise<MediaBucketObject | null> {
    const found = this.objects.get(key);
    if (found === undefined) return null;
    const copy = new Uint8Array(found.bytes);
    return {
      body: null,
      etag: found.etag,
      ...(found.contentType === undefined
        ? {}
        : { httpMetadata: { contentType: found.contentType } }),
      async arrayBuffer() {
        return copy.buffer;
      },
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

// --- Local Cloudflare API simulator (swaps live Site immediately on deploy!) ---

class LocalCloudflare implements CloudflareApi {
  readonly versions = new Map<string, { contentJson: string; site: Site }>();
  liveId: string | null = null;
  private counter = 0;
  private readonly origin: string;
  private readonly onDeploy: (versionId: string, site: Site, contentJson: string) => void;

  constructor(
    origin: string,
    onDeploy: (versionId: string, site: Site, contentJson: string) => void,
  ) {
    this.origin = origin;
    this.onDeploy = onDeploy;
  }

  async uploadVersion(input: {
    readonly contentJson: string;
    readonly message: string;
    readonly tag: string;
  }): Promise<UploadedVersion> {
    this.counter += 1;
    const versionId = `${String(this.counter).padStart(8, "0")}-demo-4000-8000-000000000000`;
    const site = createSite(input.contentJson);
    this.versions.set(versionId, { contentJson: input.contentJson, site });
    return {
      versionId,
      previewUrl: `${this.origin}/api/version-preview/${versionId}`,
    };
  }

  async deploy(versionId: string): Promise<void> {
    const found = this.versions.get(versionId);
    if (found === undefined) throw new Error(`Unknown version ${versionId}`);
    this.liveId = versionId;
    this.onDeploy(versionId, found.site, found.contentJson);
  }

  async liveVersionId(): Promise<string | null> {
    return this.liveId;
  }
}

// --- Responsive WebP variant generator (uses local cwebp when installed) ---

async function maybeGenerateWebpWidths(
  sourceBytes: Uint8Array,
  bucket: LocalR2Bucket,
  hash: string,
): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), "lesto-cms-img-"));
  try {
    const srcPath = join(workDir, "orig.webp");
    writeFileSync(srcPath, sourceBytes);
    for (const width of [320, 640, 960, 1280]) {
      const outPath = join(workDir, `${width}.webp`);
      try {
        execFileSync(
          "cwebp",
          ["-quiet", "-q", "76", "-resize", String(width), "0", srcPath, "-o", outPath],
          { stdio: "ignore" },
        );
        const resized = new Uint8Array(readFileSync(outPath));
        await bucket.put(`media/${hash}/${width}.webp`, resized, {
          httpMetadata: { contentType: "image/webp" },
        });
      } catch {
        // Fallback: serveMedia transparently falls back to media/<hash>/orig
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function ingestStarterAssets(
  starterId: StarterId,
  files: Record<string, string>,
  media: MediaService,
  bucket: LocalR2Bucket,
): Promise<Record<string, string>> {
  const assetsDir = resolve(import.meta.dirname, "..", "starters", starterId, "assets");
  const replacements = new Map<string, string>();
  try {
    const entries = readdirSync(assetsDir).filter(
      (f) => f.endsWith(".webp") || f.endsWith(".jpg") || f.endsWith(".png"),
    );
    for (const fileName of entries) {
      const bytes = new Uint8Array(readFileSync(join(assetsDir, fileName)));
      const alt = fileName.replace(/\.[^.]+$/, "").replaceAll("-", " ");
      const record = await media.ingestUploadedBytes({ bytes, alt, source: "studio" });
      await maybeGenerateWebpWidths(bytes, bucket, record.hash);
      replacements.set(`/assets/${fileName}`, `image:${record.hash}`);
    }
  } catch {
    // No assets folder
  }
  const next: Record<string, string> = {};
  for (const [path, content] of Object.entries(files)) {
    let updated = content;
    for (const [from, to] of replacements) {
      updated = updated.replaceAll(from, to);
    }
    next[path] = updated;
  }
  return next;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const STUDIO_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self' https:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export interface DemoInstance {
  readonly starterId: StarterId;
  readonly port: number;
  readonly origin: string;
  readonly samplePlanId: string | null;
  readonly stop: () => void;
}

export async function startDemoInstance(opts: {
  readonly starterId: StarterId;
  readonly port: number;
  readonly seedSamplePlan?: boolean;
}): Promise<DemoInstance> {
  const origin = `http://127.0.0.1:${opts.port}`;
  const host = `127.0.0.1:${opts.port}`;
  const previewSecret = "local-demo-preview-secret";
  const localD1 = new LocalD1(await openMemorySqlite());
  const db = localD1.asD1();
  const bucket = new LocalR2Bucket();
  const media = new MediaService({ db, bucket, origin });
  const studio = new StudioService({ db });

  const rawFiles = loadStarter(opts.starterId);
  const files = await ingestStarterAssets(opts.starterId, rawFiles, media, bucket);
  const initialContentJson = JSON.stringify(siteContent(files));

  let liveSite: Site = createSite(initialContentJson);
  let liveVersionId = "00000001-demo-4000-8000-000000000000";
  let liveContentJson = initialContentJson;

  const cloudflare = new LocalCloudflare(origin, (versionId, site, contentJson) => {
    liveVersionId = versionId;
    liveSite = site;
    liveContentJson = contentJson;
  });

  const d1Site = new D1Site(db);
  const control = new SiteControl({
    storage: d1Site.storage,
    lock: d1Site.lock,
    cloudflare,
    origin,
    productionUrl: origin,
    previewSecret,
    running: {
      get versionId() {
        return liveVersionId;
      },
      get contentJson() {
        return liveContentJson;
      },
    },
    sleep: async () => undefined,
  });

  await control.bootstrap(files);

  // Pin a local software authenticator under the fenced D1 lease so passkey approvals work in demo mode.
  const owner = new SoftAuthenticator();
  const store = new Store(d1Site.storage);
  await d1Site.lock(async () => {
    const state = await store.load();
    state.credentials.push({
      id: owner.credentialId,
      publicKey: owner.publicKeyCose,
      counter: 0,
      transports: ["internal"],
      label: "local demo passkey",
      pinnedAt: new Date().toISOString(),
      pinnedWith: "attended-setup",
    });
    await store.save(state);
  });

  const leads = new LeadService({
    db,
    secret: previewSecret,
    siteName: liveSite.content.site.name ?? opts.starterId,
    ownerEmail: liveSite.content.business?.email ?? "owner@example.test",
    fromEmail: "noreply@lesto-demo.example",
    emailBinding: {
      async send(message) {
        console.log(
          `[demo:${opts.starterId}] Lead email → ${message.to} | Subject: ${message.subject}`,
        );
      },
    },
  });

  // Optionally seed a realistic pending AI proposal so /review/<planId> is immediately explorable!
  let samplePlanId: string | null = null;
  if (opts.seedSamplePlan === true && opts.starterId === "trades") {
    const plan = await control.changePlan({
      changes: [
        "Refine hero headline for higher residential panel-upgrade clarity",
        "Shift primary brand accent to deeper Cascade cobalt for AAA contrast",
        "Append verified 5-star review from a recent Lake Stevens panel upgrade",
      ],
      ops: [
        {
          op: "update_section",
          page: "home",
          index: 0,
          patch: {
            headline: "Master electricians built for decades of safe power.",
          },
        },
        {
          op: "patch_theme",
          patch: {
            colors: {
              primary: "oklch(0.39 0.14 252)",
              accent: "oklch(0.45 0.14 42)",
            },
          },
        },
        {
          op: "append_review",
          page: "home",
          review: {
            quote:
              "Replaced our 1978 Zinsco panel, installed a 60A EV circuit, and passed L&I inspection the next morning.",
            author: "Devon & Priya K.",
            location: "Lake Stevens, WA",
            rating: 5,
            service: "200A Panel Upgrade + EV Charger",
          },
        },
      ],
    });
    samplePlanId = plan.planId;
  }

  async function renderDraftOrFiles(
    targetFiles: Files,
    subpath: string,
    mediaBasePath: string,
  ): Promise<Response> {
    const compiled = siteContent(targetFiles);
    const previewSite = createSite(JSON.stringify(compiled));
    const mediaMeta = await media.getMediaMap();
    return previewSite.fetch(
      new Request(`${origin}${subpath.startsWith("/") ? subpath : `/${subpath}`}`),
      { SITE_HOST: host, PREVIEW_SECRET: "", CF_VERSION_METADATA: { id: "preview" } },
      { mediaMeta, mediaBasePath, allowFrameAncestorSelf: true },
    );
  }

  async function handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    try {
      // --- MCP endpoint ---
      if (pathname === "/mcp") {
        return await handleMcp(request, control, { media, leads });
      }

      // --- Studio Visual Canvas (pre-authenticated in local demo mode) ---
      if (request.method === "GET" && (pathname === "/studio" || pathname === "/studio/")) {
        const planId = url.searchParams.get("planId") ?? undefined;
        return new Response(
          renderStudioAppPage({
            siteName: liveSite.content.site.name ?? opts.starterId,
            productionUrl: origin,
            demoMode: true,
            ...(planId === undefined ? {} : { planId }),
          }),
          { headers: STUDIO_HEADERS },
        );
      }

      if (request.method === "GET" && pathname === "/api/studio/state") {
        const current = await control.currentRelease();
        const planId = url.searchParams.get("planId");
        let draftFiles: Record<string, string> = { ...current.files };
        if (planId !== null && planId !== "") {
          const reviewed = await control.review(planId);
          draftFiles = { ...reviewed.afterFiles };
          await studio.saveDraft({ baseRelease: current.releaseIndex, files: draftFiles });
        } else {
          const existing = await studio.getDraft();
          if (existing !== null && existing.baseRelease === current.releaseIndex) {
            draftFiles = { ...existing.files };
          }
        }
        return jsonResponse(200, {
          baseRelease: current.releaseIndex,
          liveFiles: current.files,
          draftFiles,
          inspection: studio.inspectDraft(draftFiles, current.files),
          media: await media.listMedia(),
        });
      }

      if (request.method === "PUT" && pathname === "/api/studio/draft") {
        const body = (await request.json()) as { files?: Record<string, string> };
        const current = await control.currentRelease();
        const draftFiles = body.files ?? current.files;
        const draft = await studio.saveDraft({
          baseRelease: current.releaseIndex,
          files: draftFiles,
        });
        return jsonResponse(200, {
          draft,
          inspection: studio.inspectDraft(draftFiles, current.files),
        });
      }

      if (request.method === "DELETE" && pathname === "/api/studio/draft") {
        await studio.clearDraft();
        return jsonResponse(200, { cleared: true });
      }

      if (request.method === "POST" && pathname === "/api/studio/stage") {
        const body = (await request.json()) as {
          changes?: string[];
          files?: Record<string, string>;
        };
        const current = await control.currentRelease();
        if (current.pendingPlanId !== null) {
          await control.discardPlan(current.pendingPlanId);
        }
        const stagedFiles = body.files ?? (await studio.getDraft())?.files ?? current.files;
        const edits: Record<string, string | null> = {};
        for (const path of new Set([...Object.keys(current.files), ...Object.keys(stagedFiles)])) {
          const nextVal = stagedFiles[path];
          if (nextVal === undefined) edits[path] = null;
          else if (nextVal !== current.files[path]) edits[path] = nextVal;
        }
        const plan = await control.changePlan({
          changes:
            body.changes && body.changes.length > 0
              ? body.changes
              : ["Update site from Design Studio"],
          files: edits,
        });
        return jsonResponse(200, plan);
      }

      if (request.method === "POST" && pathname === "/api/studio/upload") {
        const form = await request.formData();
        const file = form.get("file");
        if (!(file instanceof File)) {
          return jsonResponse(400, { refused: "BAD_REQUEST", message: "Missing file." });
        }
        const alt = String(form.get("alt") ?? file.name).trim() || "Uploaded photo";
        const bytes = new Uint8Array(await file.arrayBuffer());
        const record = await media.ingestUploadedBytes({ bytes, alt, source: "studio" });
        await maybeGenerateWebpWidths(bytes, bucket, record.hash);
        return jsonResponse(200, { record });
      }

      if (request.method === "GET" && pathname.startsWith("/api/studio/preview")) {
        const subpath = pathname.slice("/api/studio/preview".length) || "/";
        const current = await control.currentRelease();
        const draft = await studio.getDraft();
        return await renderDraftOrFiles(
          draft?.files ?? current.files,
          subpath,
          "/api/studio/media",
        );
      }

      if (request.method === "GET" && pathname.startsWith("/api/studio/media/")) {
        const rewritten = new Request(
          `${origin}/media/${pathname.slice("/api/studio/media/".length)}`,
          {
            method: request.method,
            headers: request.headers,
          },
        );
        return await media.serveMedia(rewritten, new Set(), { allowUnreferenced: true });
      }

      // --- Review page & embedded before/after preview + local demo passkey approval ---
      const reviewMatch = pathname.match(/^\/review\/([0-9a-f]{32})$/);
      if (request.method === "GET" && reviewMatch?.[1] !== undefined) {
        const planId = reviewMatch[1];
        const { view, edits, previewLink, affectedRoutes, beforeFiles, afterFiles, checkReport } =
          await control.review(planId);
        return new Response(
          renderReviewPage({
            view,
            edits,
            previewLink,
            affectedRoutes,
            beforeFiles,
            afterFiles,
            checkReport,
            embeddedPreviewBase: `/api/plans/${planId}/preview`,
            embeddedBeforeBase: `/api/plans/${planId}/before`,
          }),
          { headers: STUDIO_HEADERS },
        );
      }

      const planPreviewMatch = pathname.match(
        /^\/api\/plans\/([0-9a-f]{32})\/(preview|before)(\/.*)?$/,
      );
      if (request.method === "GET" && planPreviewMatch?.[1] !== undefined) {
        const planId = planPreviewMatch[1];
        const side = planPreviewMatch[2] ?? "preview";
        const subpath = planPreviewMatch[3] ?? "/";
        const { beforeFiles, afterFiles } = await control.review(planId);
        return await renderDraftOrFiles(
          side === "before" ? beforeFiles : afterFiles,
          subpath,
          `/api/plans/${planId}/media`,
        );
      }

      const planMediaMatch = pathname.match(/^\/api\/plans\/([0-9a-f]{32})\/media\/(.+)$/);
      if (request.method === "GET" && planMediaMatch?.[1] !== undefined) {
        const planId = planMediaMatch[1];
        const { beforeFiles, afterFiles } = await control.review(planId);
        const allowed = new Set<string>([
          ...(siteContent(beforeFiles).referencedMedia ?? []),
          ...(siteContent(afterFiles).referencedMedia ?? []),
        ]);
        const rewritten = new Request(`${origin}/media/${planMediaMatch[2] ?? ""}`, {
          method: request.method,
          headers: request.headers,
        });
        return await media.serveMedia(rewritten, allowed);
      }

      const approveOptMatch = pathname.match(/^\/api\/plans\/([0-9a-f]{32})\/approve\/options$/);
      if (request.method === "POST" && approveOptMatch?.[1] !== undefined) {
        return jsonResponse(200, await control.approveOptions(approveOptMatch[1]));
      }

      const approveVerifyMatch = pathname.match(/^\/api\/plans\/([0-9a-f]{32})\/approve\/verify$/);
      if (request.method === "POST" && approveVerifyMatch?.[1] !== undefined) {
        const body = (await request.json()) as { response?: unknown };
        return jsonResponse(
          200,
          await control.approveAndPublish(approveVerifyMatch[1], body.response),
        );
      }

      const demoApproveMatch = pathname.match(/^\/api\/demo\/approve\/([0-9a-f]{32})$/);
      if (request.method === "POST" && demoApproveMatch?.[1] !== undefined) {
        const planId = demoApproveMatch[1];
        const { options } = await control.approveOptions(planId);
        const assertion = owner.assert({
          challenge: options.challenge,
          origin,
          rpId: new URL(origin).hostname,
        });
        return jsonResponse(200, await control.approveAndPublish(planId, assertion));
      }

      // --- Version preview route ---
      const verPreviewMatch = pathname.match(/^\/api\/version-preview\/([^/]+)(\/.*)?$/);
      if (request.method === "GET" && verPreviewMatch?.[1] !== undefined) {
        const version = cloudflare.versions.get(verPreviewMatch[1]);
        if (version === undefined) return new Response("Preview not found", { status: 404 });
        const subpath = verPreviewMatch[2] ?? "/";
        const mediaMeta = await media.getMediaMap();
        return await version.site.fetch(
          new Request(`${origin}${subpath}`),
          { SITE_HOST: host, PREVIEW_SECRET: "", CF_VERSION_METADATA: { id: verPreviewMatch[1] } },
          { mediaMeta, allowFrameAncestorSelf: true },
        );
      }

      // --- One-time phone upload link ---
      const uploadMatch = pathname.match(/^\/upload\/([A-Za-z0-9_-]{20,128})$/);
      if (uploadMatch?.[1] !== undefined) {
        const token = uploadMatch[1];
        if (request.method === "GET") {
          const check = await media.validateUploadToken(token);
          if (!check.valid) {
            return new Response(media.renderUploadExpiredPage(), {
              status: 410,
              headers: STUDIO_HEADERS,
            });
          }
          return new Response(media.renderUploadPage(token, check.altHint), {
            headers: STUDIO_HEADERS,
          });
        }
        if (request.method === "POST") {
          const form = await request.formData();
          const file = form.get("file");
          if (!(file instanceof File)) return jsonResponse(400, { refused: "BAD_REQUEST" });
          const alt = String(form.get("alt") ?? file.name).trim() || "Uploaded photo";
          const bytes = new Uint8Array(await file.arrayBuffer());
          const record = await media.completeUploadToken(token, bytes, alt);
          await maybeGenerateWebpWidths(bytes, bucket, record.hash);
          return jsonResponse(200, { ref: `image:${record.hash}`, record });
        }
      }

      // --- Public Site: leads, release-gated media, fonts, and HTML pages ---
      if (request.method === "POST" && pathname === "/leads") {
        return await leads.handleSubmit(request);
      }

      if (request.method === "GET" && pathname.startsWith("/media/")) {
        return await media.serveMedia(request, liveSite.referencedMedia);
      }

      if (request.method === "GET" && pathname.startsWith("/fonts/")) {
        return await serveFontRequest(request, {
          bucket: bucket as unknown as R2Bucket,
        });
      }

      const mediaMeta = await media.getMediaMap();
      const normalizedPath =
        pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
      const leadToken = liveSite.contactRoutes.has(normalizedPath) ? leads.issueToken() : undefined;
      return await liveSite.fetch(
        request,
        { SITE_HOST: host, PREVIEW_SECRET: "", CF_VERSION_METADATA: { id: liveVersionId } },
        {
          mediaMeta,
          ...(leadToken === undefined ? {} : { leadToken }),
        },
      );
    } catch (error) {
      if (error instanceof Refusal) {
        return jsonResponse(400, error.toJSON());
      }
      console.error(`[demo:${opts.starterId}]`, error);
      return jsonResponse(500, {
        refused: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const method = req.method ?? "GET";
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(key, value);
        else if (Array.isArray(value)) headers.set(key, value.join(", "));
      }
      const chunks: Buffer[] = [];
      if (method !== "GET" && method !== "HEAD") {
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
        }
      }
      const rawBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const webReq = new Request(`${origin}${req.url ?? "/"}`, {
        method,
        headers,
        ...(rawBody === undefined ? {} : { body: new Uint8Array(rawBody) }),
      });
      const webRes = await handleRequest(webReq);
      const outHeaders: Record<string, string | string[]> = {};
      webRes.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      let bodyBytes = new Uint8Array(await webRes.arrayBuffer());
      const contentType = webRes.headers.get("content-type") ?? "";
      const acceptsGzip = (req.headers["accept-encoding"] ?? "").includes("gzip");
      const compressible =
        contentType.startsWith("text/") ||
        contentType.includes("json") ||
        contentType.includes("xml") ||
        contentType.includes("svg");
      if (acceptsGzip && compressible && bodyBytes.byteLength > 256) {
        bodyBytes = new Uint8Array(gzipSync(bodyBytes));
        outHeaders["content-encoding"] = "gzip";
        outHeaders["vary"] = "Accept-Encoding";
      }
      outHeaders["content-length"] = String(bodyBytes.byteLength);
      res.writeHead(webRes.status, outHeaders);
      res.end(method === "HEAD" ? undefined : bodyBytes);
    })();
  });

  await new Promise<void>((resolveListen) => {
    server.listen(opts.port, "127.0.0.1", () => resolveListen());
  });

  return {
    starterId: opts.starterId,
    port: opts.port,
    origin,
    samplePlanId,
    stop: () => server.close(),
  };
}

const isDirectEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isDirectEntry) {
  const basePort = Number(process.env.PORT ?? "4321");
  const trades = await startDemoInstance({
    starterId: "trades",
    port: basePort,
    seedSamplePlan: true,
  });
  const studio = await startDemoInstance({
    starterId: "editorial-studio",
    port: basePort + 1,
    seedSamplePlan: false,
  });

  console.log("\n┌────────────────────────────────────────────────────────────────────────┐");
  console.log("│  @lesto/cms — Design Studio & Agent-Native CMS Local Demo              │");
  console.log("├────────────────────────────────────────────────────────────────────────┤");
  console.log(`│  1) Alder & Pine Electric (Craft Trades)     ${trades.origin.padEnd(26)}│`);
  console.log(
    `│     • Figma/Paper Visual Studio              ${`${trades.origin}/studio`.padEnd(26)}│`,
  );
  if (trades.samplePlanId !== null) {
    console.log(
      `│     • Sample AI Review Plan                  ${trades.origin}/review/${trades.samplePlanId}`,
    );
  }
  console.log(
    `│     • Contact + Map Facade + Lead Form       ${`${trades.origin}/contact`.padEnd(26)}│`,
  );
  console.log(
    `│     • MCP Endpoint                           ${`${trades.origin}/mcp`.padEnd(26)}│`,
  );
  console.log("├────────────────────────────────────────────────────────────────────────┤");
  console.log(`│  2) Atelier Marceau (Editorial Studio)       ${studio.origin.padEnd(26)}│`);
  console.log(
    `│     • Figma/Paper Visual Studio              ${`${studio.origin}/studio`.padEnd(26)}│`,
  );
  console.log(
    `│     • Commissions (Nested Routes)            ${`${studio.origin}/commissions`.padEnd(26)}│`,
  );
  console.log(
    `│     • Contact + Map Facade + Lead Form       ${`${studio.origin}/contact`.padEnd(26)}│`,
  );
  console.log("└────────────────────────────────────────────────────────────────────────┘\n");
  console.log("Press Ctrl+C to stop both demo servers.");
}
