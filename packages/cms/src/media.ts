import { createHash } from "node:crypto";

import { ensureSchema } from "./d1";
import { randomToken, sha256Hex } from "./passkey";
import { Refusal } from "./refusal";

export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_WIDTHS = [320, 640, 960, 1280, 1920] as const;
export const MEDIA_FORMATS = ["avif", "webp"] as const;
export const UPLOAD_TOKEN_TTL_MS = 30 * 60_000;
export const MEDIA_REF_REGEX = /^image:([0-9a-f]{64})$/;

const MAX_REDIRECTS = 3;
const MAX_ALT_LENGTH = 500;
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const FALLBACK_DIMENSIONS = { width: 1200, height: 800 } as const;

const MEDIA_PATH_REGEX = /^\/media\/([0-9a-f]{64})(?:\/(\d+)\.(avif|webp))?$/;
const ALLOWED_WIDTHS = new Set<number>(MEDIA_WIDTHS);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_STRIP_CHUNKS = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);
const ICC_PROFILE_HEADER = "ICC_PROFILE\0";

const BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
]);
const BLOCKED_HOST_SUFFIXES = [".local", ".localhost", ".internal", ".home.arpa"] as const;

export type MediaMime = "image/jpeg" | "image/png" | "image/webp" | "image/avif";
export type MediaFormat = (typeof MEDIA_FORMATS)[number];
export type MediaSource = "upload" | "url" | "studio";

export interface MediaVariant {
  readonly width: number;
  readonly format: MediaFormat;
  readonly key: string;
}

export interface MediaRecord {
  readonly hash: string;
  readonly mime: MediaMime;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly alt: string;
  readonly source: MediaSource;
  readonly variants: readonly MediaVariant[];
  readonly createdAt: string;
}

/** Minimal structural slice of Cloudflare Workers `IMAGES` binding. */
export interface ImagesBinding {
  input(stream: ReadableStream<Uint8Array> | Uint8Array): {
    transform(opts: { width?: number; fit?: string }): {
      output(opts: { format: "image/avif" | "image/webp"; quality?: number }): Promise<{
        response(): Response;
      }>;
    };
  };
}

export interface MediaBucketObject {
  readonly body: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  readonly httpMetadata?: { readonly contentType?: string };
  readonly etag?: string;
}

/** Minimal structural slice of Cloudflare Workers `R2Bucket`. */
export interface MediaBucket {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | string,
    opts?: {
      readonly httpMetadata?: {
        readonly contentType?: string;
        readonly cacheControl?: string;
      };
    },
  ): Promise<unknown>;
  get(key: string): Promise<MediaBucketObject | null>;
  delete(key: string): Promise<void>;
}

export interface MediaDeps {
  readonly db: D1Database;
  readonly bucket?: MediaBucket;
  readonly images?: ImagesBinding;
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly now?: () => number;
  readonly origin: string;
}

interface MediaRow {
  readonly hash: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly alt: string;
  readonly source: string;
  readonly variants_json: string;
  readonly created_at: string;
}

interface UploadTokenRow {
  readonly expires_at: number;
  readonly used: number;
  readonly alt_hint: string;
}

function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? 0;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (byteAt(bytes, offset) << 8) | byteAt(bytes, offset + 1);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return byteAt(bytes, offset) | (byteAt(bytes, offset + 1) << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((byteAt(bytes, offset) << 24) |
      (byteAt(bytes, offset + 1) << 16) |
      (byteAt(bytes, offset + 2) << 8) |
      byteAt(bytes, offset + 3)) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (byteAt(bytes, offset) |
      (byteAt(bytes, offset + 1) << 8) |
      (byteAt(bytes, offset + 2) << 16) |
      (byteAt(bytes, offset + 3) << 24)) >>>
    0
  );
}

function writeUint32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i += 1) {
    out += String.fromCharCode(byteAt(bytes, i));
  }
  return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function sha256HexBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Inspect magic bytes to determine supported image MIME type.
 * Returns `null` for non-image payloads (SVG, HTML, PDF, text, truncated data).
 */
export function sniffImageMime(bytes: Uint8Array): MediaMime | null {
  if (
    bytes.length >= 3 &&
    byteAt(bytes, 0) === 0xff &&
    byteAt(bytes, 1) === 0xd8 &&
    byteAt(bytes, 2) === 0xff
  ) {
    return "image/jpeg";
  }

  if (
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((expected, index) => byteAt(bytes, index) === expected)
  ) {
    return "image/png";
  }

  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === "RIFF" &&
    readAscii(bytes, 8, 4) === "WEBP"
  ) {
    return "image/webp";
  }

  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === "ftyp") {
    const rawBoxSize = readUint32BE(bytes, 0);
    const boxEnd = rawBoxSize === 0 ? bytes.length : Math.min(bytes.length, rawBoxSize);
    const majorBrand = readAscii(bytes, 8, 4);
    if (majorBrand === "avif" || majorBrand === "avis") return "image/avif";
    if (majorBrand === "mif1" || majorBrand === "msf1" || majorBrand === "miaf") {
      for (let pos = 16; pos + 4 <= boxEnd; pos += 4) {
        const brand = readAscii(bytes, pos, 4);
        if (brand === "avif" || brand === "avis") return "image/avif";
      }
    }
  }

  return null;
}

function isJpegMarkerStripped(marker: number, payload: Uint8Array): boolean {
  // Always strip APP1 (EXIF/GPS/XMP), APP3..APP15 (including APP13 IPTC), and COM comments.
  if (marker === 0xe1 || marker === 0xfe) return true;
  if (marker >= 0xe3 && marker <= 0xef) return true;
  // Preserve APP2 only when it carries an ICC color profile.
  if (marker === 0xe2) {
    return readAscii(payload, 0, ICC_PROFILE_HEADER.length) !== ICC_PROFILE_HEADER;
  }
  return false;
}

function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || byteAt(bytes, 0) !== 0xff || byteAt(bytes, 1) !== 0xd8) {
    return bytes;
  }

  const out: Uint8Array[] = [bytes.subarray(0, 2)];
  let pos = 2;

  while (pos < bytes.length) {
    if (byteAt(bytes, pos) !== 0xff) {
      out.push(bytes.subarray(pos));
      break;
    }

    while (pos < bytes.length && byteAt(bytes, pos) === 0xff) pos += 1;
    if (pos >= bytes.length) break;

    const marker = byteAt(bytes, pos);
    pos += 1;

    // Standalone markers carry no length field.
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      out.push(new Uint8Array([0xff, marker]));
      if (marker === 0xd9) break;
      continue;
    }

    if (pos + 2 > bytes.length) {
      out.push(new Uint8Array([0xff, marker]), bytes.subarray(pos));
      break;
    }

    const segmentLength = readUint16BE(bytes, pos);
    if (segmentLength < 2 || pos + segmentLength > bytes.length) {
      out.push(new Uint8Array([0xff, marker]), bytes.subarray(pos));
      break;
    }

    if (marker === 0xda) {
      // Start of Scan: copy SOS header and entropy-coded scan until next real marker.
      let scanPos = pos + segmentLength;
      while (scanPos < bytes.length) {
        if (byteAt(bytes, scanPos) === 0xff) {
          let next = scanPos + 1;
          while (next < bytes.length && byteAt(bytes, next) === 0xff) next += 1;
          if (next >= bytes.length) {
            scanPos = bytes.length;
            break;
          }
          const nextMarker = byteAt(bytes, next);
          if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
            scanPos = next + 1;
            continue;
          }
          break;
        }
        scanPos += 1;
      }
      out.push(new Uint8Array([0xff, marker]), bytes.subarray(pos, scanPos));
      pos = scanPos;
      continue;
    }

    const payload = bytes.subarray(pos + 2, pos + segmentLength);
    if (!isJpegMarkerStripped(marker, payload)) {
      out.push(new Uint8Array([0xff, marker]), bytes.subarray(pos, pos + segmentLength));
    }

    pos += segmentLength;
  }

  return concatBytes(out);
}

function stripPngMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < PNG_SIGNATURE.length) return bytes;

  const out: Uint8Array[] = [bytes.subarray(0, PNG_SIGNATURE.length)];
  let pos: number = PNG_SIGNATURE.length;

  while (pos + 12 <= bytes.length) {
    const chunkLen = readUint32BE(bytes, pos);
    const chunkType = readAscii(bytes, pos + 4, 4);
    const chunkEnd = pos + 12 + chunkLen;
    if (chunkEnd > bytes.length) {
      out.push(bytes.subarray(pos));
      break;
    }

    if (!PNG_STRIP_CHUNKS.has(chunkType)) {
      out.push(bytes.subarray(pos, chunkEnd));
    }

    pos = chunkEnd;
    if (chunkType === "IEND") break;
  }

  return concatBytes(out);
}

function stripWebpMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12 || readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WEBP") {
    return bytes;
  }

  const kept: Uint8Array[] = [];
  let stripped = false;
  let pos = 12;

  while (pos + 8 <= bytes.length) {
    const fourCC = readAscii(bytes, pos, 4);
    const chunkSize = readUint32LE(bytes, pos + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const chunkEnd = pos + 8 + paddedSize;
    if (pos + 8 + chunkSize > bytes.length) {
      return bytes;
    }

    if (fourCC === "EXIF" || fourCC === "XMP ") {
      stripped = true;
    } else {
      const sliceEnd = Math.min(bytes.length, chunkEnd);
      const chunkCopy = new Uint8Array(bytes.subarray(pos, sliceEnd));
      kept.push(chunkCopy);
    }

    pos = chunkEnd;
  }

  if (!stripped) return bytes;

  // Clear EXIF (bit 3) and XMP (bit 2) flags in VP8X extended header if present.
  for (const chunk of kept) {
    if (chunk.length >= 18 && readAscii(chunk, 0, 4) === "VP8X") {
      chunk[8] = byteAt(chunk, 8) & ~(0x08 | 0x04);
    }
  }

  const body = concatBytes(kept);
  const result = new Uint8Array(12 + body.byteLength);
  result.set(bytes.subarray(0, 12), 0);
  writeUint32LE(result, 4, 4 + body.byteLength);
  result.set(body, 12);
  return result;
}

/**
 * Strip EXIF, GPS, XMP, IPTC, and text metadata chunks while preserving pixel data.
 */
export function stripImageMetadata(bytes: Uint8Array, mime: MediaMime): Uint8Array {
  switch (mime) {
    case "image/jpeg":
      return stripJpegMetadata(bytes);
    case "image/png":
      return stripPngMetadata(bytes);
    case "image/webp":
      return stripWebpMetadata(bytes);
    case "image/avif":
      return bytes;
  }
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || readAscii(bytes, 12, 4) !== "IHDR") return null;
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let pos = 2;
  while (pos < bytes.length) {
    if (byteAt(bytes, pos) !== 0xff) break;
    while (pos < bytes.length && byteAt(bytes, pos) === 0xff) pos += 1;
    if (pos >= bytes.length) break;

    const marker = byteAt(bytes, pos);
    pos += 1;

    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      if (marker === 0xd9) break;
      continue;
    }

    if (pos + 2 > bytes.length) break;
    const len = readUint16BE(bytes, pos);
    if (len < 2 || pos + len > bytes.length) break;

    if (isJpegSofMarker(marker) && len >= 7) {
      const height = readUint16BE(bytes, pos + 3);
      const width = readUint16BE(bytes, pos + 5);
      if (width > 0 && height > 0) return { width, height };
    }

    if (marker === 0xda) break;
    pos += len;
  }
  return null;
}

function readWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 20) return null;
  const chunk = readAscii(bytes, 12, 4);

  if (chunk === "VP8 " && bytes.length >= 30) {
    if (byteAt(bytes, 23) === 0x9d && byteAt(bytes, 24) === 0x01 && byteAt(bytes, 25) === 0x2a) {
      const width = readUint16LE(bytes, 26) & 0x3fff;
      const height = readUint16LE(bytes, 28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
  } else if (chunk === "VP8L" && bytes.length >= 25 && byteAt(bytes, 20) === 0x2f) {
    const bits = readUint32LE(bytes, 21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    if (width > 0 && height > 0) return { width, height };
  } else if (chunk === "VP8X" && bytes.length >= 30) {
    const width = 1 + (byteAt(bytes, 24) | (byteAt(bytes, 25) << 8) | (byteAt(bytes, 26) << 16));
    const height = 1 + (byteAt(bytes, 27) | (byteAt(bytes, 28) << 8) | (byteAt(bytes, 29) << 16));
    if (width > 0 && height > 0) return { width, height };
  }

  return null;
}

function readAvifIspe(
  bytes: Uint8Array,
  start: number,
  end: number,
  depth: number,
): { width: number; height: number } | null {
  if (depth > 8) return null;
  let pos = start;

  while (pos + 8 <= end) {
    const rawSize = readUint32BE(bytes, pos);
    const boxType = readAscii(bytes, pos + 4, 4);
    let headerSize = 8;
    let boxSize = rawSize;

    if (rawSize === 0) {
      boxSize = end - pos;
    } else if (rawSize === 1) {
      if (pos + 16 > end) break;
      const high = readUint32BE(bytes, pos + 8);
      const low = readUint32BE(bytes, pos + 12);
      boxSize = high * 0x100000000 + low;
      headerSize = 16;
    }

    if (boxSize < headerSize || pos + boxSize > end) break;
    const contentStart = pos + headerSize;
    const boxEnd = pos + boxSize;

    if (boxType === "ispe" && contentStart + 12 <= boxEnd) {
      const width = readUint32BE(bytes, contentStart + 4);
      const height = readUint32BE(bytes, contentStart + 8);
      if (width > 0 && height > 0) return { width, height };
    }

    if (boxType === "meta" && contentStart + 4 <= boxEnd) {
      const nested = readAvifIspe(bytes, contentStart + 4, boxEnd, depth + 1);
      if (nested !== null) return nested;
    } else if (boxType === "iprp" || boxType === "ipco") {
      const nested = readAvifIspe(bytes, contentStart, boxEnd, depth + 1);
      if (nested !== null) return nested;
    }

    pos = boxEnd;
  }

  return null;
}

/**
 * Read pixel width and height directly from encoded image headers.
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mime: MediaMime,
): { readonly width: number; readonly height: number } {
  let dims: { width: number; height: number } | null = null;
  switch (mime) {
    case "image/png":
      dims = readPngDimensions(bytes);
      break;
    case "image/jpeg":
      dims = readJpegDimensions(bytes);
      break;
    case "image/webp":
      dims = readWebpDimensions(bytes);
      break;
    case "image/avif":
      dims = readAvifIspe(bytes, 0, bytes.length, 0);
      break;
  }
  return dims ?? FALLBACK_DIMENSIONS;
}

function parseIpv4Quad(hostname: string): readonly [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (match === null) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

function isPrivateOrReservedIpv4(quad: readonly [number, number, number, number]): boolean {
  const [a, b, c] = quad;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Groups(raw: string): readonly number[] | null {
  let addr = raw;
  const percentIdx = addr.indexOf("%");
  if (percentIdx !== -1) addr = addr.slice(0, percentIdx);

  const doubleColonParts = addr.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? "";
      if (i === tokens.length - 1 && token.includes(".")) {
        const quad = parseIpv4Quad(token);
        if (quad === null) return null;
        out.push((quad[0] << 8) | quad[1], (quad[2] << 8) | quad[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0] ?? "");
    return groups !== null && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0] ?? "");
  const right = parseSide(doubleColonParts[1] ?? "");
  if (left === null || right === null) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPrivateOrReservedIpv6(groups: readonly number[]): boolean {
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;

  // Unspecified (::) and loopback (::1)
  const firstSevenZero =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0;
  if (firstSevenZero && (g7 === 0 || g7 === 1)) return true;

  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (firstFiveZero && (g5 === 0xffff || g5 === 0)) {
    const embedded: readonly [number, number, number, number] = [
      g6 >>> 8,
      g6 & 0xff,
      g7 >>> 8,
      g7 & 0xff,
    ];
    if (isPrivateOrReservedIpv4(embedded)) return true;
  }

  // NAT64 well-known prefix (64:ff9b::/96)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const embedded: readonly [number, number, number, number] = [
      g6 >>> 8,
      g6 & 0xff,
      g7 >>> 8,
      g7 & 0xff,
    ];
    if (isPrivateOrReservedIpv4(embedded)) return true;
  }

  // ULA fc00::/7 (includes fd00::/8)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // Site-local deprecated fec0::/10
  if ((g0 & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;
  // Discard prefix 100::/64
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  return false;
}

function ssrfRefusal(rawUrl: string, detail: string): Refusal {
  return new Refusal("BAD_REQUEST", detail, { url: rawUrl, reason: "ssrf_blocked" });
}

/**
 * Strictly validate that a remote media URL is public HTTPS and does not target
 * loopback, private networks, link-local / cloud metadata, or internal hostnames.
 */
export function assertPublicHttpsUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw ssrfRefusal(rawUrl, "URL is not a valid public HTTPS address.");
  }

  if (parsed.protocol !== "https:") {
    throw ssrfRefusal(rawUrl, "Only HTTPS URLs are allowed for media import.");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw ssrfRefusal(rawUrl, "URLs with embedded credentials are not allowed.");
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "") {
    throw ssrfRefusal(rawUrl, "URL hostname is empty.");
  }

  if (
    BLOCKED_EXACT_HOSTS.has(host) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw ssrfRefusal(rawUrl, "Internal or local hostnames are not allowed.");
  }

  if (host.startsWith("[") && host.endsWith("]")) {
    const groups = parseIpv6Groups(host.slice(1, -1));
    if (groups === null || isPrivateOrReservedIpv6(groups)) {
      throw ssrfRefusal(rawUrl, "Private or reserved IPv6 addresses are not allowed.");
    }
    return parsed;
  }

  const ipv4 = parseIpv4Quad(host);
  if (ipv4 !== null) {
    if (isPrivateOrReservedIpv4(ipv4)) {
      throw ssrfRefusal(rawUrl, "Private or reserved IPv4 addresses are not allowed.");
    }
    return parsed;
  }

  // Reject bare integer/hex/octal IPv4 obfuscation if any runtime left it un-normalized.
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    throw ssrfRefusal(rawUrl, "Numeric host literals are not allowed.");
  }

  return parsed;
}

function isMediaMime(value: string): value is MediaMime {
  return (
    value === "image/jpeg" ||
    value === "image/png" ||
    value === "image/webp" ||
    value === "image/avif"
  );
}

function isMediaSource(value: string): value is MediaSource {
  return value === "upload" || value === "url" || value === "studio";
}

function parseVariantsJson(raw: string): MediaVariant[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const variants: MediaVariant[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const candidate = item as { width?: unknown; format?: unknown; key?: unknown };
      if (
        typeof candidate.width === "number" &&
        (candidate.format === "avif" || candidate.format === "webp") &&
        typeof candidate.key === "string"
      ) {
        variants.push({
          width: candidate.width,
          format: candidate.format,
          key: candidate.key,
        });
      }
    }
    return variants;
  } catch {
    return [];
  }
}

function rowToRecord(row: MediaRow): MediaRecord {
  return {
    hash: row.hash,
    mime: isMediaMime(row.mime) ? row.mime : "image/jpeg",
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    alt: row.alt,
    source: isMediaSource(row.source) ? row.source : "upload",
    variants: parseVariantsJson(row.variants_json),
    createdAt: row.created_at,
  };
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null) {
    const declared = Number.parseInt(lengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new Refusal("FILE_TOO_LARGE", `Image exceeds the ${maxBytes} byte limit.`, {
        bytes: declared,
        maxBytes,
      });
    }
  }

  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Refusal("FILE_TOO_LARGE", `Image exceeds the ${maxBytes} byte limit.`, {
        bytes: bytes.byteLength,
        maxBytes,
      });
    }
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Refusal("FILE_TOO_LARGE", `Image exceeds the ${maxBytes} byte limit.`, {
          bytes: total,
          maxBytes,
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return concatBytes(chunks);
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export class MediaService {
  private readonly db: D1Database;
  private readonly bucket: MediaBucket | undefined;
  private readonly images: ImagesBinding | undefined;
  private readonly fetcher: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly now: () => number;
  private readonly origin: string;

  constructor(deps: MediaDeps) {
    this.db = deps.db;
    this.bucket = deps.bucket;
    this.images = deps.images;
    this.fetcher = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.now = deps.now ?? Date.now;
    this.origin = deps.origin.replace(/\/+$/, "");
  }

  async createUploadLink(
    altHint = "",
  ): Promise<{ readonly uploadUrl: string; readonly expiresAt: string }> {
    await ensureSchema(this.db);
    const token = randomToken(32, "base64url");
    const tokenHash = sha256Hex(token);
    const expiresAtMs = this.now() + UPLOAD_TOKEN_TTL_MS;
    const cleanHint = altHint.trim().slice(0, MAX_ALT_LENGTH);

    await this.db
      .prepare(
        "INSERT INTO upload_tokens (token_hash, expires_at, used, alt_hint) VALUES (?1, ?2, 0, ?3)",
      )
      .bind(tokenHash, expiresAtMs, cleanHint)
      .run();

    return {
      uploadUrl: `${this.origin}/upload/${token}`,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async validateUploadToken(
    token: string,
  ): Promise<{ readonly valid: boolean; readonly altHint: string }> {
    await ensureSchema(this.db);
    if (token === "") return { valid: false, altHint: "" };

    const row = await this.db
      .prepare("SELECT expires_at, used, alt_hint FROM upload_tokens WHERE token_hash = ?1")
      .bind(sha256Hex(token))
      .first<UploadTokenRow>();

    if (row === null || row.used !== 0 || row.expires_at <= this.now()) {
      return { valid: false, altHint: "" };
    }

    return { valid: true, altHint: row.alt_hint };
  }

  async ingestUploadedBytes(input: {
    readonly bytes: Uint8Array;
    readonly alt: string;
    readonly source: MediaSource;
  }): Promise<MediaRecord> {
    await ensureSchema(this.db);

    if (input.bytes.byteLength === 0) {
      throw new Refusal("BAD_CONTENT", "Uploaded file is empty.");
    }

    if (input.bytes.byteLength > MEDIA_MAX_BYTES) {
      throw new Refusal("FILE_TOO_LARGE", `Image exceeds the ${MEDIA_MAX_BYTES} byte limit.`, {
        bytes: input.bytes.byteLength,
        maxBytes: MEDIA_MAX_BYTES,
      });
    }

    const mime = sniffImageMime(input.bytes);
    if (mime === null) {
      throw new Refusal(
        "BAD_CONTENT",
        "Unsupported file format. Only JPEG, PNG, WebP, and AVIF images are allowed.",
      );
    }

    const stripped = stripImageMetadata(input.bytes, mime);
    const hash = sha256HexBytes(stripped);
    const { width, height } = readImageDimensions(stripped, mime);
    const origKey = `media/${hash}/orig`;

    if (this.bucket !== undefined) {
      await this.bucket.put(origKey, stripped, {
        httpMetadata: {
          contentType: mime,
          cacheControl: IMMUTABLE_CACHE_CONTROL,
        },
      });
    }

    const variants: MediaVariant[] = [];
    if (this.images !== undefined) {
      for (const targetWidth of MEDIA_WIDTHS) {
        for (const format of MEDIA_FORMATS) {
          const contentType = format === "avif" ? "image/avif" : "image/webp";
          const transformed = await this.images
            .input(stripped)
            .transform({ width: targetWidth, fit: "scale-down" })
            .output({ format: contentType, quality: format === "avif" ? 80 : 82 });
          const variantBytes = new Uint8Array(await transformed.response().arrayBuffer());
          const key = `media/${hash}/${targetWidth}.${format}`;

          if (this.bucket !== undefined) {
            await this.bucket.put(key, variantBytes, {
              httpMetadata: {
                contentType,
                cacheControl: IMMUTABLE_CACHE_CONTROL,
              },
            });
          }

          variants.push({ width: targetWidth, format, key });
        }
      }
    }

    const createdAt = new Date(this.now()).toISOString();
    const alt = input.alt.trim().slice(0, MAX_ALT_LENGTH);
    const variantsJson = JSON.stringify(variants);

    await this.db
      .prepare(
        `INSERT INTO media (hash, mime, width, height, bytes, alt, source, variants_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (hash) DO UPDATE SET
           alt = CASE WHEN excluded.alt <> '' THEN excluded.alt ELSE media.alt END,
           variants_json = CASE WHEN excluded.variants_json <> '[]' THEN excluded.variants_json ELSE media.variants_json END`,
      )
      .bind(
        hash,
        mime,
        width,
        height,
        stripped.byteLength,
        alt,
        input.source,
        variantsJson,
        createdAt,
      )
      .run();

    return {
      hash,
      mime,
      width,
      height,
      bytes: stripped.byteLength,
      alt,
      source: input.source,
      variants,
      createdAt,
    };
  }

  async completeUploadToken(token: string, bytes: Uint8Array, alt: string): Promise<MediaRecord> {
    await ensureSchema(this.db);

    if (token === "") {
      throw new Refusal("BAD_REQUEST", "Upload link is invalid, expired, or already used.", {
        reason: "upload_token_invalid",
      });
    }

    const result = await this.db
      .prepare(
        "UPDATE upload_tokens SET used = 1 WHERE token_hash = ?1 AND used = 0 AND expires_at > ?2",
      )
      .bind(sha256Hex(token), this.now())
      .run();

    if (result.meta.changes !== 1) {
      throw new Refusal("BAD_REQUEST", "Upload link is invalid, expired, or already used.", {
        reason: "upload_token_invalid",
      });
    }

    return this.ingestUploadedBytes({ bytes, alt, source: "upload" });
  }

  async ingestFromUrl(url: string, alt: string): Promise<MediaRecord> {
    let current = assertPublicHttpsUrl(url);
    let response: Response | null = null;

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      response = await this.fetcher(current.toString(), {
        method: "GET",
        redirect: "manual",
      });

      if (!isRedirectStatus(response.status)) break;

      await response.body?.cancel();

      const location = response.headers.get("location");
      if (location === null || location.trim() === "") {
        throw new Refusal("BAD_REQUEST", "Redirect response is missing a Location header.", {
          url: current.toString(),
        });
      }

      const resolved = new URL(location, current).toString();
      // Validate every hop before following so a public URL cannot redirect to private/metadata IPs.
      current = assertPublicHttpsUrl(resolved);

      if (redirects === MAX_REDIRECTS) {
        throw new Refusal("BAD_REQUEST", "Too many redirects while fetching image.", {
          url,
          maxRedirects: MAX_REDIRECTS,
        });
      }
    }

    if (response === null || !response.ok) {
      throw new Refusal("BAD_REQUEST", "Could not fetch image from the provided URL.", {
        url,
        status: response?.status ?? 0,
      });
    }

    const bytes = await readBoundedBytes(response, MEDIA_MAX_BYTES);
    return this.ingestUploadedBytes({ bytes, alt, source: "url" });
  }

  async listMedia(): Promise<MediaRecord[]> {
    await ensureSchema(this.db);
    const { results } = await this.db
      .prepare(
        "SELECT hash, mime, width, height, bytes, alt, source, variants_json, created_at FROM media ORDER BY created_at DESC",
      )
      .all<MediaRow>();
    return results.map(rowToRecord);
  }

  async getMediaMap(): Promise<Record<string, MediaRecord>> {
    const records = await this.listMedia();
    return Object.fromEntries(records.map((record) => [record.hash, record]));
  }

  async serveMedia(
    request: Request,
    referencedHashes: ReadonlySet<string>,
    opts?: { readonly allowUnreferenced?: boolean },
  ): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { allow: "GET, HEAD", "cache-control": "no-store" },
      });
    }

    const pathname = new URL(request.url).pathname;
    const match = MEDIA_PATH_REGEX.exec(pathname);
    if (match === null) {
      return new Response("Not found", {
        status: 404,
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }

    const hash = match[1] ?? "";
    const widthStr = match[2];
    const format = match[3] as MediaFormat | undefined;

    if (opts?.allowUnreferenced !== true && !referencedHashes.has(hash)) {
      return new Response("Not found", {
        status: 404,
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }

    if (this.bucket === undefined) {
      return new Response("Not found", {
        status: 404,
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }

    let object: MediaBucketObject | null = null;
    let contentType = "application/octet-stream";

    if (widthStr !== undefined && format !== undefined) {
      const width = Number.parseInt(widthStr, 10);
      if (!ALLOWED_WIDTHS.has(width)) {
        return new Response("Not found", {
          status: 404,
          headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
        });
      }

      const variantKey = `media/${hash}/${width}.${format}`;
      object = await this.bucket.get(variantKey);
      if (object !== null) {
        contentType =
          object.httpMetadata?.contentType ?? (format === "avif" ? "image/avif" : "image/webp");
      } else {
        if (format === "avif") {
          object = await this.bucket.get(`media/${hash}/${width}.webp`);
        }
        if (object !== null) {
          contentType = object.httpMetadata?.contentType ?? "image/webp";
        } else {
          object = await this.bucket.get(`media/${hash}/orig`);
          if (object !== null) {
            contentType = object.httpMetadata?.contentType ?? "application/octet-stream";
          }
        }
      }
    } else {
      object = await this.bucket.get(`media/${hash}/orig`);
      if (object !== null) {
        contentType = object.httpMetadata?.contentType ?? "application/octet-stream";
      }
    }

    if (object === null) {
      return new Response("Not found", {
        status: 404,
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
    }

    const headers = new Headers({
      "content-type": contentType,
      "cache-control": IMMUTABLE_CACHE_CONTROL,
      "x-content-type-options": "nosniff",
      etag: object.etag ?? `"${hash}"`,
    });

    if (request.method === "HEAD") {
      await object.body?.cancel();
      return new Response(null, { status: 200, headers });
    }

    const body = object.body ?? (await object.arrayBuffer());
    return new Response(body, { status: 200, headers });
  }

  renderUploadExpiredPage(): string {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Upload link expired</title><style>
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px 16px;font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;line-height:1.5;color:#141413;background:#fafaf8;-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:440px;background:#fff;border:1px solid #e6e5df;border-radius:16px;padding:28px 24px;box-shadow:0 1px 2px rgba(20,20,19,.04),0 8px 24px rgba(20,20,19,.05);text-align:center}
.icon{width:48px;height:48px;margin:0 auto 14px;border-radius:12px;background:#fffbeb;border:1px solid #fde68a;color:#b45309;display:grid;place-items:center}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:#f3f2ed;border:1px solid #e6e5df;color:#5c5b57;font-size:.75rem;font-weight:600;margin-bottom:12px}
h1{margin:0 0 8px;font-size:1.3rem;line-height:1.25;letter-spacing:-.02em}
p{margin:0;color:#5c5b57;font-size:.92rem}
</style></head><body><main class="card" role="main">
<div class="icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg></div>
<span class="pill">410 · Single-use link</span>
<h1>Upload link expired or already used</h1>
<p>This one-time photo link is no longer active. Ask your AI assistant for a fresh 30-minute upload link whenever you are ready.</p>
</main></body></html>`;
  }

  renderUploadPage(token: string, altHint: string): string {
    const safeToken = escapeHtml(encodeURIComponent(token));
    const safeAlt = escapeHtml(altHint);

    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Upload photo</title><style>
*{box-sizing:border-box}
:root{--ground:#fafaf8;--surface:#fff;--recessed:#f3f2ed;--ink:#141413;--muted:#5c5b57;--line:#e6e5df;--line-s:#d4d2c9;--indigo:#4338ca;--indigo-h:#3730a3;--indigo-bg:#eef2ff;--indigo-line:#c7d2fe;--ok:#15803d;--ok-bg:#ecfdf5;--ok-line:#bbf7d0;--err:#be123c}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px 14px 36px;font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;line-height:1.5;color:var(--ink);background:var(--ground);-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:460px;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:24px 20px;box-shadow:0 1px 2px rgba(20,20,19,.04),0 8px 28px rgba(20,20,19,.05)}
@media(min-width:520px){.card{padding:28px 26px}}
.meta-row{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px}
.chip{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;font-size:.74rem;font-weight:600;border:1px solid var(--line);background:var(--recessed);color:var(--muted)}
.chip-safe{background:var(--ok-bg);border-color:var(--ok-line);color:var(--ok)}
h1{font-size:1.4rem;line-height:1.2;letter-spacing:-.02em;margin:0 0 6px}
p.muted{color:var(--muted);font-size:.9rem;margin:0 0 18px}
.field-label{display:block;font-weight:600;margin:16px 0 6px;font-size:.88rem;color:var(--ink)}
.dropzone{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;width:100%;min-height:142px;padding:20px 16px;border:1.5px dashed var(--line-s);border-radius:12px;background:var(--ground);text-align:center;cursor:pointer;transition:border-color .15s,background .15s}
.dropzone:hover,.dropzone.drag,.dropzone:focus-within{border-color:var(--indigo);background:var(--indigo-bg)}
.dropzone-icon{width:42px;height:42px;border-radius:10px;background:var(--surface);border:1px solid var(--line);color:var(--indigo);display:grid;place-items:center;margin-bottom:2px}
.dropzone-title{font-size:.95rem;font-weight:600;color:var(--ink)}
.dropzone-sub{font-size:.8rem;color:var(--muted)}
.dropzone input[type=file]{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.file-meta{display:none;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding:8px 11px;border-radius:9px;background:var(--recessed);border:1px solid var(--line);font-size:.82rem;color:var(--ink)}
.file-meta span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.file-meta code{font-family:ui-monospace,Menlo,monospace;font-size:.76rem;color:var(--muted);flex-shrink:0}
#preview-wrap{margin-top:10px;display:none;border-radius:10px;overflow:hidden;border:1px solid var(--line);background:var(--recessed)}
#preview-wrap img{width:100%;max-height:240px;object-fit:contain;display:block}
textarea{width:100%;font:inherit;font-size:.95rem;line-height:1.45;padding:10px 12px;border:1px solid var(--line-s);border-radius:10px;background:var(--surface);color:var(--ink);resize:vertical;min-height:82px;transition:border-color .15s}
textarea:focus{outline:none;border-color:var(--indigo);box-shadow:0 0 0 3px rgba(67,56,202,.12)}
.field-hint{margin:5px 0 0;font-size:.78rem;color:var(--muted)}
button{width:100%;min-height:48px;font:inherit;font-size:.98rem;font-weight:700;padding:12px 16px;border-radius:10px;border:0;background:var(--indigo);color:#fff;margin-top:18px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:background .15s,transform .05s}
button:hover:not(:disabled){background:var(--indigo-h)}
button:active:not(:disabled){transform:translateY(1px)}
button:disabled{opacity:.55;cursor:not-allowed}
#progress-wrap{margin-top:14px;display:none}
progress{width:100%;height:7px;border-radius:999px;accent-color:var(--indigo)}
#status{margin:12px 0 0;font-size:.9rem;font-weight:600;min-height:1.25em}
#status:empty{margin-top:0;min-height:0}
#status[data-tone="ok"]{padding:11px 13px;border-radius:10px;background:var(--ok-bg);border:1px solid var(--ok-line);color:var(--ok)}
#status[data-tone="err"]{color:var(--err)}
</style></head><body>
<main class="card" role="main">
  <div class="meta-row">
    <span class="chip">Single-use · 30 min</span>
    <span class="chip chip-safe">EXIF &amp; GPS stripped</span>
  </div>
  <h1>Upload a photo</h1>
  <p class="muted">Choose a photo from your phone or computer. Location and camera metadata are removed automatically before it reaches your site.</p>
  <form id="upload-form" method="POST" action="/upload/${safeToken}" enctype="multipart/form-data">
    <label class="field-label" for="file">Photo</label>
    <div id="dropzone" class="dropzone">
      <div class="dropzone-icon" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
      </div>
      <span class="dropzone-title">Tap to choose or drop a photo</span>
      <span class="dropzone-sub">JPEG, PNG, WebP, or AVIF · up to 10 MB</span>
      <input id="file" name="file" type="file" accept="image/*" required>
    </div>
    <div id="file-meta" class="file-meta"><span id="file-name"></span><code id="file-size"></code></div>
    <div id="preview-wrap"></div>
    <label class="field-label" for="alt">Photo description (alt text)</label>
    <textarea id="alt" name="alt" rows="3" maxlength="500" placeholder="Describe what is in the photo for screen readers and search">${safeAlt}</textarea>
    <p class="field-hint">Clear, plain-English alt text helps visitors and search engines understand your work.</p>
    <button id="submit-btn" type="submit">Upload photo</button>
  </form>
  <div id="progress-wrap"><progress id="progress" max="100" value="0"></progress></div>
  <p id="status" role="status" aria-live="polite"></p>
</main>
<script>
const form = document.getElementById("upload-form");
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file");
const fileMeta = document.getElementById("file-meta");
const fileNameNode = document.getElementById("file-name");
const fileSizeNode = document.getElementById("file-size");
const altInput = document.getElementById("alt");
const previewWrap = document.getElementById("preview-wrap");
const progressWrap = document.getElementById("progress-wrap");
const progressBar = document.getElementById("progress");
const submitBtn = document.getElementById("submit-btn");
const statusNode = document.getElementById("status");
let previewUrl = null;

function formatSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

function showSelectedFile(file) {
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  previewWrap.innerHTML = "";
  if (!file) {
    previewWrap.style.display = "none";
    fileMeta.style.display = "none";
    return;
  }
  fileNameNode.textContent = file.name;
  fileSizeNode.textContent = formatSize(file.size);
  fileMeta.style.display = "flex";
  previewUrl = URL.createObjectURL(file);
  const img = document.createElement("img");
  img.alt = "Selected photo preview";
  img.src = previewUrl;
  previewWrap.appendChild(img);
  previewWrap.style.display = "block";
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  showSelectedFile(file || null);
});
dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
dropzone.addEventListener("drop", () => dropzone.classList.remove("drag"));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;
  submitBtn.disabled = true;
  progressWrap.style.display = "block";
  progressBar.removeAttribute("value");
  statusNode.removeAttribute("data-tone");
  statusNode.textContent = "Uploading and stripping metadata…";
  try {
    const data = new FormData();
    data.append("file", file);
    data.append("alt", altInput.value || "");
    const res = await fetch(form.action, { method: "POST", body: data });
    progressBar.value = 100;
    if (!res.ok) {
      let msg = "Upload failed.";
      try { const body = await res.json(); if (body && body.message) msg = body.message; } catch {}
      statusNode.dataset.tone = "err";
      statusNode.textContent = msg;
      submitBtn.disabled = false;
      return;
    }
    statusNode.dataset.tone = "ok";
    statusNode.textContent = "Uploaded! You can return to your chat now.";
    form.reset();
    showSelectedFile(null);
  } catch {
    statusNode.dataset.tone = "err";
    statusNode.textContent = "Network error. Please try again.";
    submitBtn.disabled = false;
  }
});
</script></body></html>`;
  }
}
