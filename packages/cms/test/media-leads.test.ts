import { describe, expect, it } from "vitest";

import type { CloudflareEmailBinding, CloudflareEmailMessage } from "@lesto/mail";

import {
  LEAD_RATE_LIMIT_MAX,
  LEAD_TOKEN_MAX_AGE_MS,
  LeadService,
  signLeadToken,
  verifyLeadToken,
} from "../src/leads";
import {
  assertPublicHttpsUrl,
  MEDIA_MAX_BYTES,
  MEDIA_REF_REGEX,
  MEDIA_WIDTHS,
  MediaService,
  readImageDimensions,
  sniffImageMime,
  stripImageMetadata,
  UPLOAD_TOKEN_TTL_MS,
  type ImagesBinding,
  type MediaBucket,
  type MediaBucketObject,
} from "../src/media";
import { Refusal } from "../src/refusal";
import { SqliteD1 } from "./sqlite-d1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function u16be(n: number): number[] {
  return [(n >>> 8) & 0xff, n & 0xff];
}

function u32be(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function u32le(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}

function concat(...parts: readonly (readonly number[] | Uint8Array)[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  return concat([0xff, marker, ...u16be(payload.length + 2)], payload);
}

/** Build a structurally valid JPEG carrying APP1 EXIF/GPS, APP13 IPTC, COM, and SOF0 dimensions. */
function makeJpegWithExif(width: number, height: number, secretPayload: string): Uint8Array {
  const jfif = jpegSegment(0xe0, concat(encoder.encode("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 0, 0]));
  const app1Exif = jpegSegment(0xe1, encoder.encode(`Exif\0\0${secretPayload}`));
  const app13Iptc = jpegSegment(0xed, encoder.encode(`Photoshop 3.0\0IPTC_${secretPayload}`));
  const comment = jpegSegment(0xfe, encoder.encode(`COMMENT_${secretPayload}`));
  // SOF0: precision(1) + height(2) + width(2) + components(1) + 1 component spec(3)
  const sof0 = jpegSegment(
    0xc0,
    new Uint8Array([8, ...u16be(height), ...u16be(width), 1, 1, 0x11, 0]),
  );
  // SOS header + minimal entropy-coded scan (including stuffed 0xFF 0x00) + EOI
  const sos = jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0]));
  const scanData = new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]);
  return concat(
    [0xff, 0xd8],
    jfif,
    app1Exif,
    app13Iptc,
    comment,
    sof0,
    sos,
    scanData,
    [0xff, 0xd9],
  );
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  // Synthetic CRC bytes (4 bytes); PNG parsers check length + FourCC + 4-byte CRC slot.
  return concat(u32be(data.length), encoder.encode(type), data, [0xde, 0xad, 0xbe, 0xef]);
}

/** Build a structurally valid PNG with IHDR dimensions, eXIf chunk, tEXt chunk, IDAT, and IEND. */
function makePngWithExif(width: number, height: number, secretPayload: string): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = pngChunk("IHDR", new Uint8Array([...u32be(width), ...u32be(height), 8, 2, 0, 0, 0]));
  const exif = pngChunk("eXIf", encoder.encode(`MM\0*${secretPayload}`));
  const text = pngChunk("tEXt", encoder.encode(`Author\0${secretPayload}`));
  const idat = pngChunk(
    "IDAT",
    new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]),
  );
  const iend = pngChunk("IEND", new Uint8Array(0));
  return concat(sig, ihdr, exif, text, idat, iend);
}

/** Build a WebP VP8X container carrying an EXIF chunk and image data. */
function makeWebpWithExif(width: number, height: number, secretPayload: string): Uint8Array {
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  const vp8xPayload = new Uint8Array([
    0x08, // EXIF flag set
    0,
    0,
    0,
    wMinus1 & 0xff,
    (wMinus1 >>> 8) & 0xff,
    (wMinus1 >>> 16) & 0xff,
    hMinus1 & 0xff,
    (hMinus1 >>> 8) & 0xff,
    (hMinus1 >>> 16) & 0xff,
  ]);
  const vp8xChunk = concat(encoder.encode("VP8X"), u32le(vp8xPayload.length), vp8xPayload);
  const vp8Data = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
  const vp8Chunk = concat(encoder.encode("VP8 "), u32le(vp8Data.length), vp8Data);
  const exifRaw = encoder.encode(`Exif\0\0${secretPayload}`);
  const exifPad = exifRaw.length % 2 === 1 ? [0] : [];
  const exifChunk = concat(encoder.encode("EXIF"), u32le(exifRaw.length), exifRaw, exifPad);
  const body = concat(vp8xChunk, vp8Chunk, exifChunk);
  return concat(encoder.encode("RIFF"), u32le(4 + body.length), encoder.encode("WEBP"), body);
}

function isoBox(type: string, payload: Uint8Array): Uint8Array {
  return concat(u32be(8 + payload.length), encoder.encode(type), payload);
}

/** Build a minimal AVIF container with ftyp + meta/iprp/ipco/ispe dimensions. */
function makeAvif(width: number, height: number): Uint8Array {
  const ftyp = isoBox(
    "ftyp",
    concat(encoder.encode("avif"), [0, 0, 0, 0], encoder.encode("avifmif1")),
  );
  const ispe = isoBox("ispe", new Uint8Array([0, 0, 0, 0, ...u32be(width), ...u32be(height)]));
  const ipco = isoBox("ipco", ispe);
  const iprp = isoBox("iprp", ipco);
  const meta = isoBox("meta", concat([0, 0, 0, 0], iprp));
  return concat(ftyp, meta);
}

class FakeR2Bucket implements MediaBucket {
  readonly objects = new Map<
    string,
    { bytes: Uint8Array; contentType?: string; cacheControl?: string; etag: string }
  >();

  async put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | string,
    opts?: {
      readonly httpMetadata?: {
        readonly contentType?: string;
        readonly cacheControl?: string;
      };
    },
  ): Promise<void> {
    let bytes: Uint8Array;
    if (typeof value === "string") {
      bytes = encoder.encode(value);
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value);
    } else if (ArrayBuffer.isView(value)) {
      bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    } else {
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        chunks.push(chunk);
      }
      bytes = concat(...chunks);
    }
    this.objects.set(key, {
      bytes: new Uint8Array(bytes),
      ...(opts?.httpMetadata?.contentType === undefined
        ? {}
        : { contentType: opts.httpMetadata.contentType }),
      ...(opts?.httpMetadata?.cacheControl === undefined
        ? {}
        : { cacheControl: opts.httpMetadata.cacheControl }),
      etag: `"etag-${key}"`,
    });
  }

  async get(key: string): Promise<MediaBucketObject | null> {
    const stored = this.objects.get(key);
    if (stored === undefined) return null;
    const copy = new Uint8Array(stored.bytes);
    return {
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(copy);
          controller.close();
        },
      }),
      async arrayBuffer() {
        return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
      },
      httpMetadata: stored.contentType === undefined ? {} : { contentType: stored.contentType },
      etag: stored.etag,
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

class FakeImagesBinding implements ImagesBinding {
  readonly calls: { width?: number; fit?: string; format: string; quality?: number }[] = [];

  input() {
    return {
      transform: (opts: { width?: number; fit?: string }) => ({
        output: async (outOpts: { format: "image/avif" | "image/webp"; quality?: number }) => {
          this.calls.push({
            ...(opts.width === undefined ? {} : { width: opts.width }),
            ...(opts.fit === undefined ? {} : { fit: opts.fit }),
            format: outOpts.format,
            ...(outOpts.quality === undefined ? {} : { quality: outOpts.quality }),
          });
          const payload = encoder.encode(`VARIANT:${opts.width ?? "orig"}:${outOpts.format}`);
          return {
            response: () =>
              new Response(payload, {
                status: 200,
                headers: { "content-type": outOpts.format },
              }),
          };
        },
      }),
    };
  }
}

class FakeEmailBinding implements CloudflareEmailBinding {
  readonly sent: CloudflareEmailMessage[] = [];
  failNext = false;

  async send(message: CloudflareEmailMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("Simulated Cloudflare Email Sending outage");
    }
    this.sent.push(message);
  }
}

async function expectRefusalCode(promise: Promise<unknown>, code: string): Promise<Refusal> {
  try {
    await promise;
    throw new Error(`Expected Refusal(${code}), but promise resolved.`);
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    const refusal = error as Refusal;
    expect(refusal.code).toBe(code);
    return refusal;
  }
}

function makeFormRequest(
  fields: Record<string, string>,
  opts?: { ip?: string; accept?: string; multipart?: boolean },
): Request {
  const headers: Record<string, string> = {};
  if (opts?.ip !== undefined) headers["cf-connecting-ip"] = opts.ip;
  if (opts?.accept !== undefined) headers.accept = opts.accept;

  if (opts?.multipart) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return new Request("https://shop.example.com/api/lead", {
      method: "POST",
      headers,
      body: form,
    });
  }

  headers["content-type"] = "application/x-www-form-urlencoded";
  return new Request("https://shop.example.com/api/lead", {
    method: "POST",
    headers,
    body: new URLSearchParams(fields).toString(),
  });
}

describe("MediaService & image primitives", () => {
  it("strips real EXIF/GPS/IPTC/comment metadata from JPEG, PNG, and WebP while keeping valid headers and dimensions", async () => {
    const secret = "GPS_SECRET_COORD_33.6846N_117.8265W";

    const jpegIn = makeJpegWithExif(1600, 900, secret);
    expect(decoder.decode(jpegIn)).toContain(secret);
    const jpegOut = stripImageMetadata(jpegIn, "image/jpeg");
    expect(sniffImageMime(jpegOut)).toBe("image/jpeg");
    expect(readImageDimensions(jpegOut, "image/jpeg")).toEqual({ width: 1600, height: 900 });
    expect(decoder.decode(jpegOut)).not.toContain(secret);
    expect(decoder.decode(jpegOut)).not.toContain("IPTC_");
    expect(decoder.decode(jpegOut)).not.toContain("COMMENT_");

    const pngIn = makePngWithExif(800, 600, secret);
    expect(decoder.decode(pngIn)).toContain(secret);
    const pngOut = stripImageMetadata(pngIn, "image/png");
    expect(sniffImageMime(pngOut)).toBe("image/png");
    expect(readImageDimensions(pngOut, "image/png")).toEqual({ width: 800, height: 600 });
    expect(decoder.decode(pngOut)).not.toContain(secret);
    expect(decoder.decode(pngOut)).not.toContain("Author");

    const webpIn = makeWebpWithExif(1024, 768, secret);
    expect(decoder.decode(webpIn)).toContain(secret);
    const webpOut = stripImageMetadata(webpIn, "image/webp");
    expect(sniffImageMime(webpOut)).toBe("image/webp");
    expect(readImageDimensions(webpOut, "image/webp")).toEqual({ width: 1024, height: 768 });
    expect(decoder.decode(webpOut)).not.toContain(secret);

    const avifIn = makeAvif(1920, 1080);
    expect(sniffImageMime(avifIn)).toBe("image/avif");
    expect(readImageDimensions(avifIn, "image/avif")).toEqual({ width: 1920, height: 1080 });

    // End-to-end ingest stores stripped bytes in R2 with zero secret leakage.
    const db = new SqliteD1().asD1();
    const bucket = new FakeR2Bucket();
    const service = new MediaService({ db, bucket, origin: "https://shop.example.com" });

    const record = await service.ingestUploadedBytes({
      bytes: jpegIn,
      alt: "Workshop front",
      source: "upload",
    });

    expect(`image:${record.hash}`).toMatch(MEDIA_REF_REGEX);
    expect(record.width).toBe(1600);
    expect(record.height).toBe(900);
    expect(record.bytes).toBe(jpegOut.byteLength);

    const stored = bucket.objects.get(`media/${record.hash}/orig`);
    expect(stored).toBeDefined();
    expect(decoder.decode(stored?.bytes)).not.toContain(secret);
  });

  it("rejects non-image payloads disguised as images via magic-byte sniffing", async () => {
    const db = new SqliteD1().asD1();
    const service = new MediaService({ db, origin: "https://shop.example.com" });

    const fakes = [
      encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      encoder.encode("<!doctype html><html><body>not a jpeg</body></html>"),
      encoder.encode("%PDF-1.7\n1 0 obj"),
      encoder.encode("just plain text"),
      new Uint8Array([0xff, 0xd8]), // truncated JPEG
      new Uint8Array(0),
    ];

    for (const payload of fakes) {
      expect(sniffImageMime(payload)).toBeNull();
      await expectRefusalCode(
        service.ingestUploadedBytes({ bytes: payload, alt: "fake", source: "upload" }),
        "BAD_CONTENT",
      );
    }
  });

  it("enforces the 10 MB size cap on both direct upload and remote URL streaming", async () => {
    const db = new SqliteD1().asD1();
    const oversized = new Uint8Array(MEDIA_MAX_BYTES + 1);
    oversized.set([0xff, 0xd8, 0xff, 0xe0], 0);

    const service = new MediaService({
      db,
      origin: "https://shop.example.com",
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              // Stream two 6 MB chunks without Content-Length to prove streaming cap aborts.
              const chunk = new Uint8Array(6 * 1024 * 1024);
              chunk.set([0xff, 0xd8, 0xff, 0xe0], 0);
              controller.enqueue(chunk);
              controller.enqueue(new Uint8Array(6 * 1024 * 1024));
              controller.close();
            },
          }),
          { status: 200 },
        ),
    });

    await expectRefusalCode(
      service.ingestUploadedBytes({ bytes: oversized, alt: "huge", source: "upload" }),
      "FILE_TOO_LARGE",
    );

    await expectRefusalCode(
      service.ingestFromUrl("https://cdn.example.com/huge.jpg", "huge"),
      "FILE_TOO_LARGE",
    );
  });

  it("blocks private/local/metadata SSRF URLs directly and across redirects", async () => {
    const blockedUrls = [
      "http://example.com/photo.jpg",
      "https://user:pass@example.com/photo.jpg",
      "https://127.0.0.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.1/a",
      "https://172.16.5.4/a",
      "https://192.168.1.1/a",
      "https://100.64.0.1/a",
      "https://0.0.0.0/a",
      "https://[::1]/a",
      "https://[::ffff:127.0.0.1]/a",
      "https://[::ffff:169.254.169.254]/a",
      "https://[fe80::1]/a",
      "https://[fd12:3456::1]/a",
      "https://localhost/a",
      "https://localhost./a",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://db.internal/img.png",
      "https://printer.local/img.png",
    ];

    for (const badUrl of blockedUrls) {
      expect(() => assertPublicHttpsUrl(badUrl)).toThrow(Refusal);
      try {
        assertPublicHttpsUrl(badUrl);
      } catch (error) {
        const refusal = error as Refusal;
        expect(refusal.code).toBe("BAD_REQUEST");
        expect(refusal.details.reason).toBe("ssrf_blocked");
      }
    }

    // Public HTTPS URL that 302-redirects to AWS/GCP cloud metadata must be blocked before fetching metadata.
    const fetchedUrls: string[] = [];
    const db = new SqliteD1().asD1();
    const bucket = new FakeR2Bucket();
    const pngBytes = makePngWithExif(640, 480, "URL_EXIF_SECRET");

    const service = new MediaService({
      db,
      bucket,
      origin: "https://shop.example.com",
      fetch: async (url) => {
        fetchedUrls.push(url);
        if (url === "https://cdn.example.com/evil-redirect") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://169.254.169.254/secret" },
          });
        }
        if (url === "https://cdn.example.com/safe-redirect") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://images.example.com/photo.png" },
          });
        }
        if (url === "https://images.example.com/photo.png") {
          return new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const refusal = await expectRefusalCode(
      service.ingestFromUrl("https://cdn.example.com/evil-redirect", "evil"),
      "BAD_REQUEST",
    );
    expect(refusal.details.reason).toBe("ssrf_blocked");
    expect(fetchedUrls).toEqual(["https://cdn.example.com/evil-redirect"]);

    // Safe public HTTPS redirect succeeds and strips EXIF.
    const ok = await service.ingestFromUrl("https://cdn.example.com/safe-redirect", "Team photo");
    expect(ok.source).toBe("url");
    expect(ok.mime).toBe("image/png");
    expect(ok.width).toBe(640);
    expect(ok.height).toBe(480);
    expect(decoder.decode(bucket.objects.get(`media/${ok.hash}/orig`)?.bytes)).not.toContain(
      "URL_EXIF_SECRET",
    );
  });

  it("generates all 5-width AVIF and WebP variants in R2 and records them in D1", async () => {
    const db = new SqliteD1().asD1();
    const bucket = new FakeR2Bucket();
    const images = new FakeImagesBinding();
    let clock = 1_700_000_000_000;

    const service = new MediaService({
      db,
      bucket,
      images,
      now: () => clock,
      origin: "https://shop.example.com",
    });

    const record = await service.ingestUploadedBytes({
      bytes: makeJpegWithExif(1920, 1080, "SECRET"),
      alt: "Hero banner",
      source: "studio",
    });

    expect(record.variants).toHaveLength(MEDIA_WIDTHS.length * 2);
    expect(images.calls).toHaveLength(MEDIA_WIDTHS.length * 2);

    for (const w of MEDIA_WIDTHS) {
      for (const fmt of ["avif", "webp"] as const) {
        const key = `media/${record.hash}/${w}.${fmt}`;
        expect(record.variants).toContainEqual({ width: w, format: fmt, key });
        const stored = bucket.objects.get(key);
        expect(stored).toBeDefined();
        expect(stored?.contentType).toBe(`image/${fmt}`);
        expect(decoder.decode(stored?.bytes)).toBe(`VARIANT:${w}:image/${fmt}`);
      }
    }

    const listed = await service.listMedia();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.variants).toHaveLength(10);

    const mediaMap = await service.getMediaMap();
    expect(mediaMap[record.hash]?.alt).toBe("Hero banner");

    // Advance clock and check release-gated serving
    clock += 1_000;
    const unreferencedRes = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/640.avif`),
      new Set(),
    );
    expect(unreferencedRes.status).toBe(404);

    // Studio preview can read unreferenced media when allowUnreferenced is true.
    const studioRes = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/640.avif`),
      new Set(),
      { allowUnreferenced: true },
    );
    expect(studioRes.status).toBe(200);

    // Live release-gated serving returns exact variant bytes with immutable caching.
    const liveRes = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/640.avif`),
      new Set([record.hash]),
    );
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(liveRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(liveRes.headers.get("content-type")).toBe("image/avif");
    expect(liveRes.headers.get("etag")).toBeTruthy();
    expect(await liveRes.text()).toBe("VARIANT:640:image/avif");

    // Invalid width returns 404 even when hash is referenced.
    const badWidthRes = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/777.webp`),
      new Set([record.hash]),
    );
    expect(badWidthRes.status).toBe(404);

    // HEAD returns headers without body; POST returns 405.
    const headRes = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/640.avif`, { method: "HEAD" }),
      new Set([record.hash]),
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("image/avif");
    expect(await headRes.text()).toBe("");

    const postRes = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/640.avif`, { method: "POST" }),
      new Set([record.hash]),
    );
    expect(postRes.status).toBe(405);
  });

  it("falls back to serving original bytes when IMAGES binding is omitted", async () => {
    const db = new SqliteD1().asD1();
    const bucket = new FakeR2Bucket();
    const service = new MediaService({ db, bucket, origin: "https://shop.example.com" });

    const png = makePngWithExif(400, 300, "EXIF_DROP");
    const record = await service.ingestUploadedBytes({
      bytes: png,
      alt: "Fallback test",
      source: "upload",
    });

    expect(record.variants).toEqual([]);
    const res = await service.serveMedia(
      new Request(`https://shop.example.com/media/${record.hash}/640.webp`),
      new Set([record.hash]),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const servedBytes = new Uint8Array(await res.arrayBuffer());
    expect(sniffImageMime(servedBytes)).toBe("image/png");
  });

  it("issues single-use 30-minute phone upload links and rejects reuse and expiry", async () => {
    const db = new SqliteD1().asD1();
    const bucket = new FakeR2Bucket();
    let clock = 1_700_000_000_000;

    const service = new MediaService({
      db,
      bucket,
      now: () => clock,
      origin: "https://shop.example.com",
    });

    const { uploadUrl, expiresAt } = await service.createUploadLink("Storefront <sign>");
    expect(uploadUrl.startsWith("https://shop.example.com/upload/")).toBe(true);
    expect(expiresAt).toBe(new Date(clock + UPLOAD_TOKEN_TTL_MS).toISOString());

    const token = uploadUrl.slice("https://shop.example.com/upload/".length);
    expect(await service.validateUploadToken(token)).toEqual({
      valid: true,
      altHint: "Storefront <sign>",
    });

    const html = service.renderUploadPage(token, "Storefront <sign>");
    expect(html).toContain('type="file" accept="image/*" required');
    expect(html).toContain("Storefront &lt;sign&gt;");
    expect(html).toContain(`/upload/${encodeURIComponent(token)}`);

    const jpeg = makeJpegWithExif(1200, 800, "PHONE_GPS_SECRET");
    const first = await service.completeUploadToken(token, jpeg, "Storefront sign");
    expect(first.source).toBe("upload");

    // Token is now consumed: validate fails and second use is refused.
    expect(await service.validateUploadToken(token)).toEqual({ valid: false, altHint: "" });
    const reuse = await expectRefusalCode(
      service.completeUploadToken(token, jpeg, "Second try"),
      "BAD_REQUEST",
    );
    expect(reuse.details.reason).toBe("upload_token_invalid");

    // Second link expires after 30 minutes.
    const secondLink = await service.createUploadLink("Van photo");
    const secondToken = secondLink.uploadUrl.slice("https://shop.example.com/upload/".length);
    clock += UPLOAD_TOKEN_TTL_MS + 1;

    expect(await service.validateUploadToken(secondToken)).toEqual({ valid: false, altHint: "" });
    await expectRefusalCode(
      service.completeUploadToken(secondToken, jpeg, "Too late"),
      "BAD_REQUEST",
    );
  });
});

describe("LeadService & spam defense", () => {
  const SECRET = "test-lead-hmac-secret-32-bytes-ok";

  it("verifies signed timing tokens for valid, too-fast, expired, and tampered inputs", () => {
    const t0 = 1_700_000_000_000;
    const token = signLeadToken(SECRET, t0);

    expect(verifyLeadToken(SECRET, token, t0 + 500)).toBe("too-fast");
    expect(verifyLeadToken(SECRET, token, t0 + 3_000)).toBe("ok");
    expect(verifyLeadToken(SECRET, token, t0 + LEAD_TOKEN_MAX_AGE_MS + 1)).toBe("expired");
    expect(verifyLeadToken(SECRET, `${token}x`, t0 + 3_000)).toBe("invalid");
    expect(verifyLeadToken("wrong-secret", token, t0 + 3_000)).toBe("invalid");
    expect(verifyLeadToken(SECRET, token, t0 - 1)).toBe("invalid");
    expect(verifyLeadToken(SECRET, "not-a-token", t0 + 3_000)).toBe("invalid");
  });

  it("stores valid lead in D1 with hashed IP, emails owner via @lesto/mail, and returns 303 redirect", async () => {
    const sqlite = new SqliteD1();
    const db = sqlite.asD1();
    const emailBinding = new FakeEmailBinding();
    let clock = 1_700_000_000_000;

    const service = new LeadService({
      db,
      secret: SECRET,
      ownerEmail: "owner@acmehvac.example",
      fromEmail: "Acme HVAC <leads@acmehvac.example>",
      siteName: "Acme HVAC",
      emailBinding,
      now: () => clock,
    });

    const token = service.issueToken();
    clock += 3_000; // 3 seconds later (human fill time)

    const response = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: token,
          name: "Jane <Doe>",
          email: "jane@customer.example",
          phone: "555-0199",
          service: "AC Repair",
          propertyType: "Residential",
          timeline: "This week",
          message: "Thermostat reads 85F & blowing warm air.",
        },
        { ip: "203.0.113.42" },
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/contact?submitted=1#contact-status");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const leads = await service.listLeads();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      name: "Jane <Doe>",
      email: "jane@customer.example",
      phone: "555-0199",
      service: "AC Repair",
      message: "Thermostat reads 85F & blowing warm air.",
      meta: { propertyType: "Residential", timeline: "This week" },
    });

    // Raw IP must never be stored in D1.
    const rawRow = sqlite.db.prepare("SELECT ip_hash FROM leads").get() as { ip_hash: string };
    expect(rawRow.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rawRow.ip_hash).not.toContain("203.0.113.42");

    // Email was delivered through createCloudflareEmailTransport.
    expect(emailBinding.sent).toHaveLength(1);
    const mail = emailBinding.sent[0];
    expect(mail?.to).toBe("owner@acmehvac.example");
    expect(mail?.from).toEqual({ name: "Acme HVAC", email: "leads@acmehvac.example" });
    expect(mail?.headers?.["Reply-To"]).toBe("jane@customer.example");
    expect(mail?.html).toContain("Jane &lt;Doe&gt;");
    expect(mail?.html).toContain("85F &amp; blowing warm air.");
    expect(mail?.text).toContain("AC Repair");

    // Transport failure must never lose a persisted D1 lead.
    emailBinding.failNext = true;
    const token2 = service.issueToken();
    clock += 3_000;
    const res2 = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: token2,
          name: "Bob Builder",
          email: "bob@customer.example",
          message: "Need furnace check",
          returnTo: "/quote",
        },
        { ip: "203.0.113.42", multipart: true },
      ),
    );
    expect(res2.status).toBe(303);
    expect(res2.headers.get("location")).toBe("/quote?submitted=1#contact-status");
    expect(await service.listLeads()).toHaveLength(2);
  });

  it("defends against honeypot, fast bot timing, open redirects, and per-IP/IPv6-/64 rate limits", async () => {
    const db = new SqliteD1().asD1();
    const emailBinding = new FakeEmailBinding();
    let clock = 1_700_000_000_000;

    const service = new LeadService({
      db,
      secret: SECRET,
      ownerEmail: "owner@acmehvac.example",
      fromEmail: "leads@acmehvac.example",
      siteName: "Acme HVAC",
      emailBinding,
      now: () => clock,
    });

    // 1. Honeypot filled -> fake 303 success, 0 rows, 0 emails.
    const hpToken = service.issueToken();
    clock += 4_000;
    const hpRes = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: hpToken,
          company_website: "https://buy-cheap-links.example",
          name: "Spam Bot",
          email: "bot@spam.example",
          message: "SEO services",
        },
        { ip: "198.51.100.10" },
      ),
    );
    expect(hpRes.status).toBe(303);
    expect(hpRes.headers.get("location")).toBe("/contact?submitted=1#contact-status");
    expect(await service.listLeads()).toHaveLength(0);
    expect(emailBinding.sent).toHaveLength(0);

    // 2. Submitted in 500ms -> rejected, 0 rows, 0 emails.
    const fastToken = service.issueToken();
    clock += 500;
    const fastRes = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: fastToken,
          name: "Fast Bot",
          email: "fast@bot.example",
          message: "Instant submit",
        },
        { ip: "198.51.100.11" },
      ),
    );
    expect(fastRes.status).toBe(303);
    expect(fastRes.headers.get("location")).toBe("/contact?error=timing#contact-status");
    expect(await service.listLeads()).toHaveLength(0);
    expect(emailBinding.sent).toHaveLength(0);

    // 3. Open-redirect attempts in returnTo are neutralized to /contact.
    for (const evilReturn of ["https://evil.com", "//evil.com/phish", "/\\evil.com"]) {
      const tok = service.issueToken();
      clock += 3_000;
      const res = await service.handleSubmit(
        makeFormRequest(
          {
            _lt: tok,
            returnTo: evilReturn,
            name: "Visitor",
            email: "visitor@example.com",
            message: "Testing returnTo",
          },
          { ip: `198.51.100.${20 + evilReturn.length}` },
        ),
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/contact?submitted=1#contact-status");
    }

    // 4. Rate limit: 5 submissions succeed from same IPv6 /64, 6th is blocked (0 extra rows).
    const beforeCount = (await service.listLeads()).length;
    for (let i = 0; i < LEAD_RATE_LIMIT_MAX; i += 1) {
      const tok = service.issueToken();
      clock += 3_000;
      const res = await service.handleSubmit(
        makeFormRequest(
          {
            _lt: tok,
            name: `Person ${i}`,
            email: `p${i}@example.com`,
            message: `Inquiry ${i}`,
          },
          // Different host IDs within the same IPv6 /64 share one bucket.
          { ip: `2001:db8:abcd:0012::${i + 1}` },
        ),
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/contact?submitted=1#contact-status");
    }
    expect(await service.listLeads()).toHaveLength(beforeCount + LEAD_RATE_LIMIT_MAX);

    const sixthToken = service.issueToken();
    clock += 3_000;
    const sixthHtml = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: sixthToken,
          name: "Sixth Attempt",
          email: "sixth@example.com",
          message: "Should be rate limited",
        },
        { ip: "2001:db8:abcd:0012::ffff" },
      ),
    );
    expect(sixthHtml.status).toBe(303);
    expect(sixthHtml.headers.get("location")).toBe("/contact?error=rate_limit#contact-status");

    const sixthJson = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: sixthToken,
          name: "Sixth JSON",
          email: "sixth@example.com",
          message: "Should be 429",
        },
        { ip: "2001:db8:abcd:0012::cafe", accept: "application/json" },
      ),
    );
    expect(sixthJson.status).toBe(429);
    expect(await service.listLeads()).toHaveLength(beforeCount + LEAD_RATE_LIMIT_MAX);

    // 5. Missing required fields or invalid email rejected cleanly without storing.
    const missingTok = service.issueToken();
    clock += 3_000;
    const missingRes = await service.handleSubmit(
      makeFormRequest(
        {
          _lt: missingTok,
          name: "Only Name",
          email: "not-an-email",
          message: "",
        },
        { ip: "198.51.100.99" },
      ),
    );
    expect(missingRes.status).toBe(303);
    expect(missingRes.headers.get("location")).toBe("/contact?error=missing#contact-status");
    expect(await service.listLeads()).toHaveLength(beforeCount + LEAD_RATE_LIMIT_MAX);
  });
});
