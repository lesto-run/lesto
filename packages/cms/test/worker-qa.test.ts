import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/workers-oauth-provider", () => ({
  AuthorizationError: class AuthorizationError extends Error {},
  OAuthProvider: class OAuthProvider {
    private readonly defaultHandler: {
      fetch(request: Request, env: unknown, ctx: unknown): Promise<Response>;
    };
    constructor(opts: {
      defaultHandler: { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> };
    }) {
      this.defaultHandler = opts.defaultHandler;
    }
    fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> {
      return this.defaultHandler.fetch(request, env, ctx);
    }
  },
}));

import { siteContent } from "../src/content";
import { D1Site, SETTINGS_TABLE_SQL } from "../src/d1";
import { MediaService, type MediaBucket, type MediaBucketObject } from "../src/media";
import { signedPreviewLink } from "../src/preview";
import { Store } from "../src/state";
import { createCmsWorker, type CmsEnv } from "../src/worker";
import { SqliteD1 } from "./sqlite-d1";

// Minimal valid 1x1 PNG bytes (magic header + IHDR + IDAT + IEND)
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeMemoryBucket(): MediaBucket {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  return {
    async put(key, value, opts) {
      const bytes =
        value instanceof Uint8Array
          ? value
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : typeof value === "string"
              ? new TextEncoder().encode(value)
              : new Uint8Array(
                  await new Response(value as ReadableStream<Uint8Array>).arrayBuffer(),
                );
      store.set(key, {
        bytes,
        ...(opts?.httpMetadata?.contentType === undefined
          ? {}
          : { contentType: opts.httpMetadata.contentType }),
      });
    },
    async get(key): Promise<MediaBucketObject | null> {
      const entry = store.get(key);
      if (entry === undefined) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(entry.bytes);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength,
          ) as ArrayBuffer;
        },
        ...(entry.contentType === undefined
          ? {}
          : { httpMetadata: { contentType: entry.contentType } }),
      };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

const SITE_MD = [
  "---",
  "name: Cedar & Volt",
  "tagline: Reliable electrical service",
  "seoTitle: Cedar & Volt",
  "seoDescription: Licensed electricians",
  "---",
  "Welcome.",
].join("\n");

const THEME_JSON = JSON.stringify({ schemaVersion: 1, kit: "craft-trades" });

function makeEnv(db: D1Database, bucket: MediaBucket): CmsEnv {
  return {
    DB: db,
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {} as CmsEnv["OAUTH_PROVIDER"],
    CF_VERSION_METADATA: { id: "ver-live-1", tag: "", timestamp: "2026-12-12T00:00:00Z" },
    SITE_ORIGIN: "https://my-site.my-sub.workers.dev",
    CF_ACCOUNT_ID: "acc-1",
    SITE_WORKER_NAME: "my-site",
    SITE_SUBDOMAIN: "my-sub",
    MEDIA_BUCKET: bucket,
  };
}

async function seedSettings(db: D1Database, previewSecret: string): Promise<void> {
  await db.batch([
    db.prepare(SETTINGS_TABLE_SQL),
    db
      .prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?1, ?2)")
      .bind("PREVIEW_SECRET", previewSecret),
    db
      .prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?1, ?2)")
      .bind("CF_API_TOKEN", "test-cf-token"),
    db
      .prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?1, ?2)")
      .bind("SETUP_SECRET_SHA256", "a".repeat(64)),
  ]);
}

describe("Worker QA regressions", () => {
  it("gates /media/* behind previewGate on preview hosts while serving with a valid preview cookie", async () => {
    const sqlite = new SqliteD1();
    const db = sqlite.asD1();
    const bucket = makeMemoryBucket();
    const previewSecret = "super-secret-preview-key";
    await seedSettings(db, previewSecret);

    const media = new MediaService({
      db,
      bucket,
      origin: "https://my-site.my-sub.workers.dev",
    });
    const record = await media.ingestUploadedBytes({
      bytes: TINY_PNG,
      alt: "New hero panel",
      source: "studio",
    });

    const homeJson = JSON.stringify({
      schemaVersion: 1,
      title: "Home",
      description: "Welcome",
      sections: [
        {
          id: "hero-1",
          type: "hero",
          headline: "Built for safety",
          subheadline: "Licensed electrical work across the Pacific Northwest.",
          primaryCta: { label: "Call now", href: "tel:+13605550148" },
          media: { image: `image:${record.hash}`, alt: "New hero panel" },
        },
      ],
    });
    const compiled = siteContent({
      "content/site/site.md": SITE_MD,
      "content/theme.json": THEME_JSON,
      "content/pages/home.json": homeJson,
    });

    const worker = createCmsWorker({
      contentText: JSON.stringify(compiled),
      selfModulesText: "{}",
    });
    const env = makeEnv(db, bucket);
    const ctx = {} as ExecutionContext;
    const previewOrigin = "https://ver-live-1-my-site.my-sub.workers.dev";

    // Unauthenticated preview-host media fetch must be blocked by previewGate (403).
    const blocked = await worker.fetch!(
      new Request(`${previewOrigin}/media/${record.hash}`),
      env,
      ctx,
    );
    expect(blocked.status).toBe(403);

    // Valid signed preview link exchanges for a preview cookie, which unlocks /media/*.
    const link = signedPreviewLink(previewOrigin, previewSecret, "ver-live-1", Date.now());
    const token = new URL(link).searchParams.get("preview") ?? "";
    const allowed = await worker.fetch!(
      new Request(`${previewOrigin}/media/${record.hash}`, {
        headers: { cookie: `owner_preview=${token}` },
      }),
      env,
      ctx,
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("content-type")).toBe("image/png");
  });

  it("issues a signed lead_token on any route containing a contact section (not only /contact)", async () => {
    const sqlite = new SqliteD1();
    const db = sqlite.asD1();
    const bucket = makeMemoryBucket();
    await seedSettings(db, "lead-signing-secret");

    const estimateJson = JSON.stringify({
      schemaVersion: 1,
      title: "Estimate",
      description: "Get an estimate",
      sections: [
        {
          id: "est-form",
          type: "contact",
          heading: "Request an estimate",
          submitLabel: "Send request",
        },
      ],
    });
    const homeJson = JSON.stringify({
      schemaVersion: 1,
      title: "Home",
      description: "Welcome",
      sections: [
        {
          id: "h1",
          type: "hero",
          headline: "Hello",
          subheadline: "Licensed electrical contractors.",
          primaryCta: { label: "Get an estimate", href: "/estimate" },
        },
      ],
    });
    const compiled = siteContent({
      "content/site/site.md": SITE_MD,
      "content/theme.json": THEME_JSON,
      "content/pages/home.json": homeJson,
      "content/pages/estimate.json": estimateJson,
    });

    const worker = createCmsWorker({
      contentText: JSON.stringify(compiled),
      selfModulesText: "{}",
    });
    const env = makeEnv(db, bucket);
    const ctx = {} as ExecutionContext;

    const res = await worker.fetch!(
      new Request("https://my-site.my-sub.workers.dev/estimate"),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/name="_lt"\s+value="[^"]+\.[^"]+"/);
  });

  it("serves plan-referenced images via /api/plans/:planId/media/* while keeping live /media/* 404", async () => {
    const sqlite = new SqliteD1();
    const db = sqlite.asD1();
    const bucket = makeMemoryBucket();
    const previewSecret = "preview-secret-123";
    await seedSettings(db, previewSecret);

    const media = new MediaService({
      db,
      bucket,
      origin: "https://my-site.my-sub.workers.dev",
    });
    const pendingImg = await media.ingestUploadedBytes({
      bytes: TINY_PNG,
      alt: "Pending promo photo",
      source: "studio",
    });
    const altPng = new Uint8Array(TINY_PNG);
    altPng[23] = 0x02; // distinct valid PNG bytes/hash
    const unrelatedImg = await media.ingestUploadedBytes({
      bytes: altPng,
      alt: "Unrelated upload",
      source: "studio",
    });

    const liveFiles = {
      "content/site/site.md": SITE_MD,
      "content/theme.json": THEME_JSON,
      "content/pages/home.json": JSON.stringify({
        schemaVersion: 1,
        title: "Home",
        description: "Live home",
        sections: [
          {
            id: "h1",
            type: "hero",
            headline: "Live headline",
            subheadline: "Live subheadline",
            primaryCta: { label: "Call", href: "tel:+13605550148" },
          },
        ],
      }),
    };
    const afterFiles = {
      ...liveFiles,
      "content/pages/home.json": JSON.stringify({
        schemaVersion: 1,
        title: "Home",
        description: "Pending home",
        sections: [
          {
            id: "h1",
            type: "hero",
            headline: "Pending headline",
            subheadline: "Pending subheadline",
            primaryCta: { label: "Call", href: "tel:+13605550148" },
            media: { image: `image:${pendingImg.hash}`, alt: "Pending promo photo" },
          },
        ],
      }),
    };

    const planId = "0123456789abcdef0123456789abcdef";
    const d1 = new D1Site(db);
    await d1.lock(async () => {
      const store = new Store(d1.storage);
      const state = await store.load();
      state.releases.push({
        versionId: "ver-live-1",
        at: "2026-12-12T00:00:00Z",
        planId: null,
        restores: null,
        kind: "bootstrap",
      });
      state.plans[planId] = {
        id: planId,
        kind: "change",
        status: "planned",
        changes: ["Add new hero photo"],
        files: [{ path: "content/pages/home.json", change: "modified" }],
        baseRelease: 0,
        baseVersionId: "ver-live-1",
        versionId: "ver-preview-2",
        previewUrl: "https://ver-preview-2-my-site.my-sub.workers.dev",
        restoresRelease: null,
        createdAt: "2026-12-12T00:01:00Z",
        approvedBy: null,
        approvedAt: null,
        publishedAt: null,
        uploadMs: 10,
        publishMs: null,
      };
      await store.putReleaseFiles(0, liveFiles);
      await store.putPlanFiles(planId, afterFiles);
      await store.save(state);
    });

    const worker = createCmsWorker({
      contentText: JSON.stringify(siteContent(liveFiles)),
      selfModulesText: "{}",
    });
    const env = makeEnv(db, bucket);
    const ctx = {} as ExecutionContext;
    const origin = "https://my-site.my-sub.workers.dev";

    const hostHeaders = { host: "my-site.my-sub.workers.dev" };

    // Embedded preview HTML points image sources to /api/plans/:planId/media/*.
    const previewRes = await worker.fetch!(
      new Request(`${origin}/api/plans/${planId}/preview/`, { headers: hostHeaders }),
      env,
      ctx,
    );
    expect(previewRes.status).toBe(200);
    const previewHtml = await previewRes.text();
    expect(previewHtml).toContain(`/api/plans/${planId}/media/${pendingImg.hash}`);

    // The plan-scoped media route serves the pending image (200).
    const planMediaRes = await worker.fetch!(
      new Request(`${origin}/api/plans/${planId}/media/${pendingImg.hash}`, {
        headers: hostHeaders,
      }),
      env,
      ctx,
    );
    expect(planMediaRes.status).toBe(200);
    expect(planMediaRes.headers.get("content-type")).toBe("image/png");

    // Live /media/* MUST STILL 404 because the plan is not approved yet.
    const liveMediaRes = await worker.fetch!(
      new Request(`${origin}/media/${pendingImg.hash}`, { headers: hostHeaders }),
      env,
      ctx,
    );
    expect(liveMediaRes.status).toBe(404);

    // Unreferenced image hash MUST ALSO 404 on the plan-scoped media route.
    const unrelatedRes = await worker.fetch!(
      new Request(`${origin}/api/plans/${planId}/media/${unrelatedImg.hash}`, {
        headers: hostHeaders,
      }),
      env,
      ctx,
    );
    expect(unrelatedRes.status).toBe(404);
  });
});
