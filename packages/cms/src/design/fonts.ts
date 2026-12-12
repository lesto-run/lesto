export type FontId =
  | "instrument-serif"
  | "fraunces"
  | "newsreader"
  | "playfair"
  | "plus-jakarta-sans"
  | "inter"
  | "dm-sans"
  | "space-grotesk"
  | "manrope"
  | "jetbrains-mono"
  | "ibm-plex-mono";

export type FontCategory = "serif" | "sans" | "mono";

export interface FontFallbackMetrics {
  readonly baseFont: string;
  readonly sizeAdjust: string;
  readonly ascentOverride: string;
  readonly descentOverride: string;
  readonly lineGapOverride: string;
}

export interface FontSpec {
  readonly id: FontId;
  readonly label: string;
  readonly category: FontCategory;
  readonly cssFamily: string;
  readonly fallbackStack: string;
  readonly weights: readonly number[];
  readonly fallbackMetrics: FontFallbackMetrics;
  readonly woff2Path: (weight: number) => string;
}

export interface FontCssResult {
  readonly css: string;
  readonly preloads: readonly string[];
  readonly cssVars: {
    readonly fontHeading: string;
    readonly fontBody: string;
    readonly fontMono: string;
  };
}

export interface BuildFontCssOptions {
  readonly enableSelfHostedUrls?: boolean | undefined;
}

export interface ServeFontDeps {
  readonly bucket?: R2Bucket | undefined;
  readonly fetchUpstream?: ((url: string) => Promise<Response>) | undefined;
}

const FONT_ROUTE_PATTERN = /^\/fonts\/([a-z0-9-]+)-([1-9]00)\.woff2$/;
const UPSTREAM_FONT_BASE = "https://fonts.lesto.run/fonts";
const FONT_HEADERS = {
  "Content-Type": "font/woff2",
  "Cache-Control": "public, max-age=31536000, immutable",
  "X-Content-Type-Options": "nosniff",
} as const;

function defineFont(spec: Omit<FontSpec, "woff2Path">): FontSpec {
  return {
    ...spec,
    woff2Path: (weight: number): string => `/fonts/${spec.id}-${weight}.woff2`,
  };
}

export const CURATED_FONTS: Readonly<Record<FontId, FontSpec>> = {
  "instrument-serif": defineFont({
    id: "instrument-serif",
    label: "Instrument Serif",
    category: "serif",
    cssFamily: "Instrument Serif",
    fallbackStack: 'Georgia, "Times New Roman", serif',
    weights: [400],
    fallbackMetrics: {
      baseFont: "Georgia",
      sizeAdjust: "89.5%",
      ascentOverride: "106.2%",
      descentOverride: "27.8%",
      lineGapOverride: "0%",
    },
  }),
  fraunces: defineFont({
    id: "fraunces",
    label: "Fraunces",
    category: "serif",
    cssFamily: "Fraunces",
    fallbackStack: 'Georgia, "Times New Roman", serif',
    weights: [400, 600, 700],
    fallbackMetrics: {
      baseFont: "Georgia",
      sizeAdjust: "103.5%",
      ascentOverride: "94.4%",
      descentOverride: "24.6%",
      lineGapOverride: "0%",
    },
  }),
  newsreader: defineFont({
    id: "newsreader",
    label: "Newsreader",
    category: "serif",
    cssFamily: "Newsreader",
    fallbackStack: 'Georgia, "Times New Roman", serif',
    weights: [400, 500, 600, 700],
    fallbackMetrics: {
      baseFont: "Georgia",
      sizeAdjust: "97.2%",
      ascentOverride: "96.8%",
      descentOverride: "26.4%",
      lineGapOverride: "0%",
    },
  }),
  playfair: defineFont({
    id: "playfair",
    label: "Playfair Display",
    category: "serif",
    cssFamily: "Playfair Display",
    fallbackStack: 'Georgia, "Times New Roman", serif',
    weights: [400, 600, 700],
    fallbackMetrics: {
      baseFont: "Georgia",
      sizeAdjust: "101.8%",
      ascentOverride: "106.3%",
      descentOverride: "24.7%",
      lineGapOverride: "0%",
    },
  }),
  "plus-jakarta-sans": defineFont({
    id: "plus-jakarta-sans",
    label: "Plus Jakarta Sans",
    category: "sans",
    cssFamily: "Plus Jakarta Sans",
    fallbackStack: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    weights: [400, 500, 600, 700],
    fallbackMetrics: {
      baseFont: "Arial",
      sizeAdjust: "101.4%",
      ascentOverride: "96.7%",
      descentOverride: "27.6%",
      lineGapOverride: "0%",
    },
  }),
  inter: defineFont({
    id: "inter",
    label: "Inter",
    category: "sans",
    cssFamily: "Inter",
    fallbackStack: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    weights: [400, 500, 600, 700],
    fallbackMetrics: {
      baseFont: "Arial",
      sizeAdjust: "107.0%",
      ascentOverride: "90.2%",
      descentOverride: "22.5%",
      lineGapOverride: "0%",
    },
  }),
  "dm-sans": defineFont({
    id: "dm-sans",
    label: "DM Sans",
    category: "sans",
    cssFamily: "DM Sans",
    fallbackStack: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    weights: [400, 500, 700],
    fallbackMetrics: {
      baseFont: "Arial",
      sizeAdjust: "100.8%",
      ascentOverride: "98.4%",
      descentOverride: "30.8%",
      lineGapOverride: "0%",
    },
  }),
  "space-grotesk": defineFont({
    id: "space-grotesk",
    label: "Space Grotesk",
    category: "sans",
    cssFamily: "Space Grotesk",
    fallbackStack: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    weights: [400, 500, 700],
    fallbackMetrics: {
      baseFont: "Arial",
      sizeAdjust: "103.2%",
      ascentOverride: "93.9%",
      descentOverride: "29.6%",
      lineGapOverride: "0%",
    },
  }),
  manrope: defineFont({
    id: "manrope",
    label: "Manrope",
    category: "sans",
    cssFamily: "Manrope",
    fallbackStack: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    weights: [400, 500, 600, 700],
    fallbackMetrics: {
      baseFont: "Arial",
      sizeAdjust: "102.6%",
      ascentOverride: "103.9%",
      descentOverride: "29.2%",
      lineGapOverride: "0%",
    },
  }),
  "jetbrains-mono": defineFont({
    id: "jetbrains-mono",
    label: "JetBrains Mono",
    category: "mono",
    cssFamily: "JetBrains Mono",
    fallbackStack: 'ui-monospace, "SFMono-Regular", Menlo, monospace',
    weights: [400, 500, 700],
    fallbackMetrics: {
      baseFont: "Courier New",
      sizeAdjust: "100.2%",
      ascentOverride: "101.8%",
      descentOverride: "29.9%",
      lineGapOverride: "0%",
    },
  }),
  "ibm-plex-mono": defineFont({
    id: "ibm-plex-mono",
    label: "IBM Plex Mono",
    category: "mono",
    cssFamily: "IBM Plex Mono",
    fallbackStack: 'ui-monospace, "SFMono-Regular", Menlo, monospace',
    weights: [400, 500, 600],
    fallbackMetrics: {
      baseFont: "Courier New",
      sizeAdjust: "99.6%",
      ascentOverride: "102.9%",
      descentOverride: "27.6%",
      lineGapOverride: "0%",
    },
  }),
};

export const FONT_IDS = Object.keys(CURATED_FONTS) as readonly FontId[];

export function isFontId(value: string): value is FontId {
  return Object.hasOwn(CURATED_FONTS, value);
}

function fallbackFamilyName(spec: FontSpec): string {
  return `${spec.cssFamily} Fallback`;
}

function fontStackVar(spec: FontSpec): string {
  return `"${spec.cssFamily}","${fallbackFamilyName(spec)}",${spec.fallbackStack}`;
}

function renderFallbackFace(spec: FontSpec): string {
  const m = spec.fallbackMetrics;
  return `@font-face{font-family:"${fallbackFamilyName(spec)}";src:local("${m.baseFont}");size-adjust:${m.sizeAdjust};ascent-override:${m.ascentOverride};descent-override:${m.descentOverride};line-gap-override:${m.lineGapOverride}}`;
}

function renderSelfHostedFaces(spec: FontSpec): string {
  return spec.weights
    .map(
      (weight) =>
        `@font-face{font-family:"${spec.cssFamily}";font-weight:${weight};font-display:swap;src:url("${spec.woff2Path(weight)}") format("woff2")}`,
    )
    .join("");
}

function pickPrimaryWeight(spec: FontSpec, preferred: number): number {
  if (spec.weights.includes(preferred)) return preferred;
  return spec.weights[spec.weights.length - 1] ?? 400;
}

/**
 * Generates metric-matched fallback `@font-face` rules (zero CLS on swap) and, when
 * `enableSelfHostedUrls` is enabled, self-hosted `/fonts/<id>-<weight>.woff2` faces
 * plus at most two critical above-the-fold preload paths.
 */
export function buildFontCss(
  headingFont: FontId,
  bodyFont: FontId,
  monoFont: FontId = "jetbrains-mono",
  opts: BuildFontCssOptions = {},
): FontCssResult {
  const enableSelfHosted = opts.enableSelfHostedUrls === true;
  const headingSpec = CURATED_FONTS[headingFont];
  const bodySpec = CURATED_FONTS[bodyFont];
  const monoSpec = CURATED_FONTS[monoFont];

  const uniqueSpecs = Array.from(new Set([headingSpec, bodySpec, monoSpec]));

  const rules: string[] = [];
  for (const spec of uniqueSpecs) {
    rules.push(renderFallbackFace(spec));
    if (enableSelfHosted) {
      rules.push(renderSelfHostedFaces(spec));
    }
  }

  const preloads: string[] = [];
  if (enableSelfHosted) {
    const headingUrl = headingSpec.woff2Path(pickPrimaryWeight(headingSpec, 700));
    const bodyUrl = bodySpec.woff2Path(pickPrimaryWeight(bodySpec, 400));
    preloads.push(headingUrl);
    if (bodyUrl !== headingUrl) {
      preloads.push(bodyUrl);
    }
  }

  return {
    css: rules.join(""),
    preloads,
    cssVars: {
      fontHeading: fontStackVar(headingSpec),
      fontBody: fontStackVar(bodySpec),
      fontMono: fontStackVar(monoSpec),
    },
  };
}

/**
 * Serves allowlisted self-hosted `/fonts/<id>-<weight>.woff2` files from R2 or an
 * optional upstream fetcher with immutable cache headers. Rejects any unknown font,
 * unsupported weight, or path-traversal attempt with 404.
 */
export async function serveFontRequest(
  request: Request,
  deps: ServeFontDeps = {},
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" },
    });
  }

  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return new Response("Not Found", { status: 404 });
  }

  const match = pathname.match(FONT_ROUTE_PATTERN);
  if (match === null) {
    return new Response("Not Found", { status: 404 });
  }

  const fontId = match[1] ?? "";
  const weight = Number.parseInt(match[2] ?? "", 10);

  if (!isFontId(fontId)) {
    return new Response("Not Found", { status: 404 });
  }

  const spec = CURATED_FONTS[fontId];
  if (!spec.weights.includes(weight)) {
    return new Response("Not Found", { status: 404 });
  }

  const key = `fonts/${fontId}-${weight}.woff2`;

  if (deps.bucket !== undefined) {
    const cached = await deps.bucket.get(key);
    if (cached !== null) {
      return new Response(request.method === "HEAD" ? null : cached.body, {
        status: 200,
        headers: FONT_HEADERS,
      });
    }
  }

  if (deps.fetchUpstream !== undefined) {
    const upstream = await deps.fetchUpstream(`${UPSTREAM_FONT_BASE}/${fontId}-${weight}.woff2`);
    if (upstream.ok) {
      const bytes = await upstream.arrayBuffer();
      if (deps.bucket !== undefined) {
        await deps.bucket.put(key, bytes, {
          httpMetadata: {
            contentType: FONT_HEADERS["Content-Type"],
            cacheControl: FONT_HEADERS["Cache-Control"],
          },
        });
      }
      return new Response(request.method === "HEAD" ? null : bytes, {
        status: 200,
        headers: FONT_HEADERS,
      });
    }
  }

  return new Response("Not Found", { status: 404 });
}
