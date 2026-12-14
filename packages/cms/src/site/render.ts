// The site: renders versioned structured pages + legacy Markdown bundled into this Worker version.
// Zero client JS, inline <= 14 KB stylesheet, Speculation-Rules header, ETag/304, @lesto/seo JSON-LD/sitemap/robots/OG.
import {
  faqPageJsonLd,
  localBusinessJsonLd,
  metaTags,
  robots,
  sitemap,
  type SitemapUrl,
} from "@lesto/seo";

import { CONTROL_PATH_PREFIXES } from "../config";
import type { SiteContent } from "../content";
import { pageKeyToPathname } from "../content";
import {
  CURATED_FONTS,
  compileStylesheet,
  compileTheme,
  parseColor,
  type CompiledTheme,
  type Page,
  type Theme,
} from "../design";
import { isPreviewHost, previewGate, type PreviewEnv } from "./preview-gate";
import { safeMarkdown } from "./safe-markdown";
import {
  escapeHtml,
  renderFooter,
  renderHeader,
  renderSection,
  type MediaDimensions,
  type RenderContext,
} from "./sections";

const markdown = safeMarkdown();

const DEFAULT_THEME: Theme = { schemaVersion: 1, kit: "craft-trades" };

export interface SiteRenderOptions {
  readonly mediaMeta?: Readonly<Record<string, MediaDimensions>>;
  readonly mediaBasePath?: string;
  readonly leadToken?: string;
  readonly allowFrameAncestorSelf?: boolean;
  readonly enableSelfHostedFonts?: boolean;
}

export interface Site {
  readonly content: SiteContent;
  readonly referencedMedia: ReadonlySet<string>;
  readonly contactRoutes: ReadonlySet<string>;
  fetch(request: Request, gateEnv: PreviewEnv, opts?: SiteRenderOptions): Promise<Response>;
}

function keepPlaceholder(index: number): string {
  return `%%CMS_KEEP_${index}%%`;
}

/**
 * Minifies inter-tag HTML whitespace while preserving `<pre>`, `<code>`, `<textarea>`, `<script>`, and `<style>`.
 */
export function minifyHtml(html: string): string {
  const preserved: string[] = [];
  const masked = html.replace(
    /<(pre|code|textarea|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,
    (match) => {
      const idx = preserved.length;
      preserved.push(match);
      return keepPlaceholder(idx);
    },
  );
  const compact = masked.replace(/>\s+</g, "><").replace(/\n\s+/g, " ").trim();
  return compact.replace(/%%CMS_KEEP_(\d+)%%/g, (_m, idx) => preserved[Number(idx)] ?? "");
}

function simpleHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function buildSpeculationRulesJson(): string {
  const excludedHrefs = [
    ...CONTROL_PATH_PREFIXES.map((prefix) => (prefix.endsWith("/") ? `${prefix}*` : `${prefix}*`)),
    "/leads*",
    "/media/*",
    "/fonts/*",
    "*?map=1*",
  ];
  return JSON.stringify({
    prerender: [
      {
        where: {
          and: [
            { href_matches: "/*" },
            ...excludedHrefs.map((pattern) => ({ not: { href_matches: pattern } })),
          ],
        },
        eagerness: "moderate",
      },
    ],
  });
}

const SPECULATION_RULES_JSON = buildSpeculationRulesJson();

const MAP_HYDRATION_SCRIPT = `(()=>{const m=document.querySelector(".cms-map-facade[data-map-embed]");if(!m)return;const load=()=>{if(m.dataset.loaded)return;m.dataset.loaded="1";const f=document.createElement("iframe");f.className="cmf";f.src=m.dataset.mapEmbed||"";f.title=m.dataset.mapTitle||"Location map";f.loading="lazy";f.referrerPolicy="no-referrer-when-downgrade";const s=m.querySelector(".ms");if(s)s.replaceChildren(f);const b=m.querySelector(".mb");if(b)b.remove()};m.addEventListener("click",e=>{if(e.target.closest("a.ca"))return;if(e.target.closest(".mb")){e.preventDefault();load()}});if("IntersectionObserver"in window){const o=new IntersectionObserver(e=>{if(e.some(x=>x.isIntersecting)){o.disconnect();load()}},{threshold:0.15});o.observe(m)}else load()})();`;

const MAP_HYDRATION_CSP_HASH = "sha256-q+G54Rw+dj1gl+sVl/qC+61mTIQwIXz0qiL0+FJSxrE=";

function buildCsp(opts: {
  readonly needsMapFrame: boolean;
  readonly hasMapFacade: boolean;
  readonly allowFrameAncestorSelf: boolean;
}): string {
  const parts = [
    "default-src 'none'",
    "img-src 'self' https: data:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    opts.allowFrameAncestorSelf ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
  ];
  if (opts.hasMapFacade) {
    parts.push(`script-src '${MAP_HYDRATION_CSP_HASH}'`);
  }
  if (opts.needsMapFrame || opts.hasMapFacade) {
    parts.push("frame-src https://www.google.com");
  }
  return parts.join("; ");
}

function buildOpeningHoursStrings(content: SiteContent): string[] {
  const hours = content.business?.hours ?? [];
  return hours.map((h) => {
    const days = Array.isArray(h.days) ? h.days.join(",") : h.days;
    return `${days} ${h.opens}-${h.closes}`;
  });
}

function buildBusinessJsonLd(content: SiteContent, origin: string): string {
  const b = content.business;
  if (b === undefined) return "";
  const description = content.site.seoDescription ?? content.site.tagline;
  return localBusinessJsonLd({
    type: b.businessType,
    name: content.site.name ?? b.legalName ?? "Business",
    ...(description === undefined ? {} : { description }),
    url: origin,
    telephone: b.phone,
    email: b.email,
    image: `${origin}/og.svg`,
    ...(b.priceRange === undefined ? {} : { priceRange: b.priceRange }),
    address: {
      streetAddress: b.address.street,
      addressLocality: b.address.city,
      addressRegion: b.address.region,
      postalCode: b.address.postalCode,
      ...(b.address.country === undefined ? {} : { addressCountry: b.address.country }),
    },
    ...(b.geo === undefined ? {} : { geo: { latitude: b.geo.lat, longitude: b.geo.lng } }),
    openingHours: buildOpeningHoursStrings(content),
    areaServed: b.serviceAreas,
    ...(b.social === undefined ? {} : { sameAs: b.social.map((s) => s.url) }),
    services: b.services.map((s) => ({
      name: s.name,
      description: s.summary,
      ...(s.price === undefined ? {} : { price: s.price }),
    })),
    ...(b.aggregateRating === undefined
      ? {}
      : {
          aggregateRating: {
            ratingValue: b.aggregateRating.rating,
            reviewCount: b.aggregateRating.count,
          },
        }),
  });
}

function buildFaqJsonLdForPage(page: Page): string {
  const items = page.sections.flatMap((section) => (section.type === "faq" ? section.items : []));
  if (items.length === 0) return "";
  return faqPageJsonLd(items);
}

function leadStatusFromSearch(
  searchParams: URLSearchParams,
): "submitted" | "timing" | "rate_limit" | "missing" | null {
  if (searchParams.get("submitted") === "1") return "submitted";
  const err = searchParams.get("error");
  if (err === "timing" || err === "rate_limit" || err === "missing") return err;
  return null;
}

function normalizeRouteKey(pathname: string): string {
  if (pathname === "/" || pathname === "") return "home";
  const trimmed = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  return trimmed === "" ? "home" : trimmed;
}

function ogImageUrl(page: Page | undefined, origin: string): string {
  const candidate = page?.ogImage;
  if (candidate === undefined) return `${origin}/og.svg`;
  const mediaMatch = /^image:([0-9a-f]{64})$/.exec(candidate);
  if (mediaMatch?.[1] !== undefined) return `${origin}/media/${mediaMatch[1]}/1280.webp`;
  if (candidate.startsWith("/")) return `${origin}${candidate}`;
  return candidate;
}

function buildMetaBlock(input: {
  readonly title: string;
  readonly description: string;
  readonly canonical: string;
  readonly image: string;
  readonly type: string;
  readonly noindex: boolean;
}): string {
  const seo = metaTags({
    title: input.title,
    description: input.description,
    canonical: input.canonical,
    image: input.image,
    type: input.type,
  });
  const twitter = [
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(input.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(input.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(input.image)}" />`,
  ].join("");
  const robotsTag = input.noindex ? `<meta name="robots" content="noindex, nofollow" />` : "";
  return `${robotsTag}${seo}${twitter}`;
}

function colorToHex(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  const parsed = parseColor(raw);
  if (parsed === null) return fallback;
  const [r, g, b] = parsed.srgb;
  const hex = [r, g, b]
    .map((ch) =>
      Math.round(Math.max(0, Math.min(1, ch)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  return `#${hex}`;
}

function wrapSvgLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  let truncated = false;
  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;
    if (candidate.length <= maxChars || current === "") {
      current = candidate;
    } else if (lines.length < maxLines - 1) {
      lines.push(current);
      current = word;
    } else {
      truncated = true;
      break;
    }
  }
  if (current !== "") lines.push(current);
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1] ?? "";
    lines[lines.length - 1] = `${last.replace(/[.,;:\s]+$/, "")}…`;
  }
  return lines.slice(0, maxLines);
}

export function createSite(contentText: string): Site {
  const content = JSON.parse(contentText) as SiteContent;
  const pages: Readonly<Record<string, Page>> = content.pages ?? {};
  const hasStructuredPages = Object.keys(pages).length > 0 || content.theme !== undefined;
  const compiledTheme: CompiledTheme | null = hasStructuredPages
    ? compileTheme(content.theme ?? DEFAULT_THEME)
    : null;
  const hiddenFromSearch = content.site.noindex === "true";
  const referencedMedia = new Set<string>(content.referencedMedia ?? []);
  const contactRoutes = new Set<string>();
  for (const [routeKey, page] of Object.entries(pages)) {
    if (page.sections.some((section) => section.type === "contact")) {
      contactRoutes.add(pageKeyToPathname(routeKey));
    }
  }
  const contentHash = simpleHash(contentText);

  function renderLegacyPage(title: unknown, description: unknown, body: string): string {
    const robotsTag = hiddenFromSearch ? `<meta name="robots" content="noindex, nofollow">` : "";
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${robotsTag}<title>${escapeHtml(title)}</title><meta name="description" content="${escapeHtml(description)}"></head><body>${body}</body></html>`;
  }

  function renderLegacyHome(): string {
    const posts = Object.entries(content.posts)
      .toSorted(([, a], [, b]) => String(b.published).localeCompare(String(a.published)))
      .map(
        ([slug, entry]) =>
          `<li><a href="/posts/${escapeHtml(slug)}">${escapeHtml(entry.title)}</a></li>`,
      )
      .join("");
    return renderLegacyPage(
      content.site.seoTitle,
      content.site.seoDescription,
      `<h1>${escapeHtml(content.site.name)}</h1><p>${escapeHtml(content.site.tagline)}</p>${markdown.parse(content.site.body ?? "", { async: false })}<ul>${posts}</ul>`,
    );
  }

  function renderStructuredShell(input: {
    readonly title: string;
    readonly description: string;
    readonly origin: string;
    readonly pathname: string;
    readonly type: string;
    readonly noindex: boolean;
    readonly ogImageHref: string;
    readonly mainHtml: string;
    readonly headerHtml: string;
    readonly footerHtml: string;
    readonly preloads: readonly string[];
    readonly jsonLdBlocks: readonly string[];
    readonly theme: CompiledTheme;
    readonly enableSelfHostedFonts: boolean;
    readonly hasMapFacade?: boolean;
  }): string {
    const stylesheet = compileStylesheet(input.theme, {
      enableSelfHostedFonts: input.enableSelfHostedFonts,
    });
    const allPreloads = [...stylesheet.preloads, ...input.preloads].join("");
    const meta = buildMetaBlock({
      title: input.title,
      description: input.description,
      canonical: `${input.origin}${input.pathname}`,
      image: input.ogImageHref,
      type: input.type,
      noindex: input.noindex,
    });
    const bodyClasses = [
      input.theme.layout.headerStyle === "editorial-split"
        ? "hes"
        : input.theme.layout.headerStyle === "minimal-bar"
          ? "hmb"
          : input.theme.layout.headerStyle === "centered"
            ? "hct"
            : "",
      input.theme.layout.footerStyle === "compact" ? "fcp" : "",
      input.theme.layout.sectionRule === "hairline"
        ? "srh"
        : input.theme.layout.sectionRule === "band-contrast"
          ? "srb"
          : "",
    ]
      .filter(Boolean)
      .join(" ");
    const bodyClassAttr = bodyClasses === "" ? "" : `class="${bodyClasses}" `;
    const bodyAttrs = `${bodyClassAttr}data-header="${escapeHtml(input.theme.layout.headerStyle)}" data-footer="${escapeHtml(input.theme.layout.footerStyle)}" data-section-rule="${escapeHtml(input.theme.layout.sectionRule)}"`;
    const mapScript = input.hasMapFacade === true ? `<script>${MAP_HYDRATION_SCRIPT}</script>` : "";
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.svg" type="image/svg+xml">${meta}${allPreloads}<style>${stylesheet.css}</style>${input.jsonLdBlocks.join("")}</head><body ${bodyAttrs}><a class="cms-skip" href="#main">Skip to main content</a>${input.headerHtml}<main id="main">${input.mainHtml}</main>${input.footerHtml}${mapScript}</body></html>`;
    return minifyHtml(html);
  }

  function renderStructuredPage(
    page: Page,
    url: URL,
    theme: CompiledTheme,
    opts?: SiteRenderOptions,
  ): { readonly html: string; readonly needsMapFrame: boolean; readonly hasMapFacade: boolean } {
    const ctx: RenderContext = {
      siteName: content.site.name ?? "Site",
      tagline: content.site.tagline ?? "",
      pathname: url.pathname,
      ...(content.business === undefined ? {} : { business: content.business }),
      theme,
      ...(content.nav === undefined ? {} : { nav: content.nav }),
      ...(opts?.mediaMeta === undefined ? {} : { mediaMeta: opts.mediaMeta }),
      ...(opts?.mediaBasePath === undefined ? {} : { mediaBasePath: opts.mediaBasePath }),
      ...(opts?.leadToken === undefined ? {} : { leadToken: opts.leadToken }),
      leadStatus: leadStatusFromSearch(url.searchParams),
      showMapIframe: url.searchParams.get("map") === "1",
      preloads: [],
      h1Emitted: false,
      needsMapFrame: false,
      hasMapFacade: false,
    };

    const sectionsHtml = page.sections
      .map((section, idx) => renderSection(section, idx, ctx))
      .join("");
    const headerHtml = renderHeader(ctx);
    const footerHtml = renderFooter(ctx);
    const jsonLdBlocks = [
      buildBusinessJsonLd(content, url.origin),
      buildFaqJsonLdForPage(page),
    ].filter((block) => block.length > 0);

    const html = renderStructuredShell({
      title: page.title,
      description: page.description,
      origin: url.origin,
      pathname: url.pathname,
      type: "website",
      noindex: hiddenFromSearch || page.noindex === true,
      ogImageHref: ogImageUrl(page, url.origin),
      mainHtml: sectionsHtml,
      headerHtml,
      footerHtml,
      preloads: ctx.preloads,
      jsonLdBlocks,
      theme,
      enableSelfHostedFonts: opts?.enableSelfHostedFonts ?? false,
      hasMapFacade: ctx.hasMapFacade,
    });

    return { html, needsMapFrame: ctx.needsMapFrame, hasMapFacade: ctx.hasMapFacade };
  }

  function renderPostPage(slug: string, url: URL, opts?: SiteRenderOptions): string | null {
    if (!Object.hasOwn(content.posts, slug)) return null;
    const entry = content.posts[slug];
    if (entry === undefined) return null;

    const bodyHtml = markdown.parse(entry.body ?? "", { async: false });
    if (compiledTheme === null) {
      return renderLegacyPage(
        entry.seoTitle ?? entry.title,
        entry.summary,
        `<h1>${escapeHtml(entry.title)}</h1>${bodyHtml}`,
      );
    }

    const ctx: RenderContext = {
      siteName: content.site.name ?? "Site",
      tagline: content.site.tagline ?? "",
      pathname: url.pathname,
      ...(content.business === undefined ? {} : { business: content.business }),
      theme: compiledTheme,
      ...(content.nav === undefined ? {} : { nav: content.nav }),
      ...(opts?.mediaMeta === undefined ? {} : { mediaMeta: opts.mediaMeta }),
      ...(opts?.mediaBasePath === undefined ? {} : { mediaBasePath: opts.mediaBasePath }),
      preloads: [],
      h1Emitted: true,
      needsMapFrame: false,
      hasMapFacade: false,
    };

    const mainHtml = `<section data-surface="default" data-variant="article"><div class="cw"><article class="cpr"><p class="ce">Article · ${escapeHtml(entry.published ?? "")}</p><h1>${escapeHtml(entry.title ?? slug)}</h1><p class="cl">${escapeHtml(entry.summary ?? "")}</p>${bodyHtml}</article></div></section>`;
    return renderStructuredShell({
      title: entry.seoTitle ?? entry.title ?? slug,
      description: entry.summary ?? content.site.seoDescription ?? "",
      origin: url.origin,
      pathname: url.pathname,
      type: "article",
      noindex: hiddenFromSearch,
      ogImageHref: `${url.origin}/og.svg`,
      mainHtml,
      headerHtml: renderHeader(ctx),
      footerHtml: renderFooter(ctx),
      preloads: [],
      jsonLdBlocks: [buildBusinessJsonLd(content, url.origin)].filter(Boolean),
      theme: compiledTheme,
      enableSelfHostedFonts: opts?.enableSelfHostedFonts ?? false,
    });
  }

  function renderSitemapXml(origin: string): string {
    const urls: SitemapUrl[] = [];
    if (Object.keys(pages).length === 0) {
      urls.push({ loc: "/", priority: 1 });
    } else {
      for (const routeKey of Object.keys(pages).toSorted()) {
        const page = pages[routeKey];
        if (page === undefined || page.noindex === true) continue;
        urls.push({
          loc: pageKeyToPathname(routeKey),
          priority: routeKey === "home" ? 1 : 0.8,
        });
      }
    }
    for (const [slug, entry] of Object.entries(content.posts).toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      urls.push({
        loc: `/posts/${slug}`,
        ...(entry.published === undefined ? {} : { lastmod: entry.published }),
        priority: 0.6,
      });
    }
    return sitemap(urls, { baseUrl: origin });
  }

  function renderRobotsTxt(origin: string): string {
    if (hiddenFromSearch) {
      return robots({ disallow: ["/"] });
    }
    return robots({
      allow: ["/"],
      disallow: CONTROL_PATH_PREFIXES.filter((prefix) => !prefix.startsWith("/.well-known")),
      sitemap: `${origin}/sitemap.xml`,
    });
  }

  function renderFaviconSvg(): string {
    const bg = colorToHex(compiledTheme?.palette.primary, "#1b1b1b");
    const fg = colorToHex(compiledTheme?.palette.primaryForeground, "#ffffff");
    const radius = compiledTheme?.layout.radius === "none" ? 0 : 14;
    const headingSpec =
      compiledTheme === null ? undefined : CURATED_FONTS[compiledTheme.typography.headingFont];
    const fontFamily =
      headingSpec?.category === "serif" ? "Georgia,serif" : "system-ui,-apple-system,sans-serif";
    const initial = (content.site.name ?? "L").trim().charAt(0).toUpperCase() || "L";
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="${radius}" fill="${escapeHtml(bg)}"/><text x="32" y="34" text-anchor="middle" dominant-baseline="central" font-family="${fontFamily}" font-size="34" font-weight="700" fill="${escapeHtml(fg)}">${escapeHtml(initial)}</text></svg>`;
  }

  function renderOgSvg(origin: string): string {
    const title = content.site.name ?? "Lesto Site";
    const description = content.site.tagline ?? content.site.seoDescription ?? "";
    const host = new URL(origin).host;
    const bg = colorToHex(compiledTheme?.palette.darkBackground, "#141923");
    const fg = colorToHex(compiledTheme?.palette.darkForeground, "#f6f7f9");
    const muted = colorToHex(compiledTheme?.palette.darkMuted, "#b2bac8");
    const primary = colorToHex(compiledTheme?.palette.primary, "#2563eb");
    const primaryFg = colorToHex(compiledTheme?.palette.primaryForeground, "#ffffff");
    const accent = colorToHex(compiledTheme?.palette.accent, "#c26d2c");
    const border = colorToHex(compiledTheme?.palette.darkBorder, "#2b3342");
    const radius = compiledTheme?.layout.radius === "none" ? 0 : 14;
    const headingSpec =
      compiledTheme === null ? undefined : CURATED_FONTS[compiledTheme.typography.headingFont];
    const headingFamily =
      headingSpec?.category === "serif" ? "Georgia,serif" : "system-ui,-apple-system,sans-serif";
    const initial = title.trim().charAt(0).toUpperCase() || "L";
    const badge = compiledTheme?.brand.badgeText;

    const titleLines = wrapSvgLines(title, 26, 2);
    const descLines = wrapSvgLines(description, 52, 2);
    const titleStartY = titleLines.length > 1 ? 268 : 292;
    const descStartY = titleStartY + titleLines.length * 76 + 26;

    const titleSvg = titleLines
      .map(
        (line, idx) =>
          `<text x="88" y="${titleStartY + idx * 76}" font-family="${headingFamily}" font-size="64" font-weight="700" letter-spacing="-1.5" fill="${escapeHtml(fg)}">${escapeHtml(line)}</text>`,
      )
      .join("");
    const descSvg = descLines
      .map(
        (line, idx) =>
          `<text x="88" y="${descStartY + idx * 42}" font-family="system-ui,-apple-system,sans-serif" font-size="28" fill="${escapeHtml(muted)}">${escapeHtml(line)}</text>`,
      )
      .join("");
    const metaRight = badge === undefined ? host : `${badge}  ·  ${host}`;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="${escapeHtml(bg)}"/><rect x="0" y="0" width="1200" height="8" fill="${escapeHtml(primary)}"/><rect x="48" y="48" width="1104" height="534" rx="${radius}" fill="none" stroke="${escapeHtml(border)}" stroke-width="1.5"/><rect x="88" y="96" width="60" height="60" rx="${radius === 0 ? 0 : 12}" fill="${escapeHtml(primary)}"/><text x="118" y="128" text-anchor="middle" dominant-baseline="central" font-family="${headingFamily}" font-size="32" font-weight="700" fill="${escapeHtml(primaryFg)}">${escapeHtml(initial)}</text><rect x="88" y="192" width="56" height="4" fill="${escapeHtml(accent)}"/>${titleSvg}${descSvg}<line x1="88" y1="518" x2="1112" y2="518" stroke="${escapeHtml(border)}" stroke-width="1"/><text x="88" y="556" font-family="ui-monospace,Menlo,monospace" font-size="20" fill="${escapeHtml(muted)}">${escapeHtml(metaRight)}</text></svg>`;
  }

  function renderMapSvg(): string {
    const b = content.business;
    const land = colorToHex(compiledTheme?.palette.muted, "#edece6");
    const block = colorToHex(compiledTheme?.palette.background, "#f7f6f2");
    const road = colorToHex(compiledTheme?.palette.card, "#ffffff");
    const roadLine = colorToHex(compiledTheme?.palette.border, "#d6d4cc");
    const primary = colorToHex(compiledTheme?.palette.primary, "#2563eb");
    const primaryFg = colorToHex(compiledTheme?.palette.primaryForeground, "#ffffff");
    const fg = colorToHex(compiledTheme?.palette.foreground, "#18181b");
    const muted = colorToHex(compiledTheme?.palette.mutedForeground, "#5c5b57");
    const cityLabel = b
      ? `${b.address.city}, ${b.address.region}`
      : (content.site.name ?? "Location");
    const streetLabel = b ? b.address.street : "";
    const coordLabel = b?.geo
      ? `${Math.abs(b.geo.lat).toFixed(4)}° ${b.geo.lat >= 0 ? "N" : "S"}, ${Math.abs(b.geo.lng).toFixed(4)}° ${b.geo.lng >= 0 ? "E" : "W"}`
      : cityLabel;

    const roadName = streetLabel ? streetLabel.replace(/^\d+\s+/, "").replace(/,.*$/, "") : "";

    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="440" viewBox="0 0 800 440">
<rect width="800" height="440" fill="${escapeHtml(land)}"/>
<path d="M-20 336 Q180 288 330 338 T680 318 L820 344 L820 460 L-20 460 Z" fill="${escapeHtml(primary)}" fill-opacity="0.1"/>
<path d="M40 35 L210 20 L255 150 L90 175 Z" fill="#4f7c58" fill-opacity="0.1"/>
<path d="M560 40 L760 25 L780 185 L590 165 Z" fill="#4f7c58" fill-opacity="0.09"/>
<g fill="${escapeHtml(block)}" opacity="0.88">
  <rect x="76" y="74" width="112" height="62" rx="4"/>
  <rect x="218" y="66" width="134" height="72" rx="4"/>
  <rect x="406" y="54" width="128" height="82" rx="4"/>
  <rect x="570" y="64" width="144" height="70" rx="4"/>
  <rect x="92" y="176" width="98" height="84" rx="4"/>
  <rect x="224" y="174" width="126" height="88" rx="4"/>
  <rect x="408" y="172" width="124" height="90" rx="4"/>
  <rect x="568" y="174" width="148" height="82" rx="4"/>
  <rect x="222" y="294" width="130" height="76" rx="4"/>
  <rect x="410" y="294" width="132" height="76" rx="4"/>
</g>
<g stroke="${escapeHtml(roadLine)}" stroke-linecap="round" fill="none">
  <path d="M0 156 L800 152" stroke-width="14"/>
  <path d="M0 278 L800 274" stroke-width="10"/>
  <path d="M204 0 L198 440" stroke-width="10"/>
  <path d="M378 0 L386 440" stroke-width="16"/>
  <path d="M550 0 L554 440" stroke-width="10"/>
  <path d="M62 0 L74 440" stroke-width="7"/>
  <path d="M726 0 L718 440" stroke-width="8"/>
  <path d="M0 54 L800 46" stroke-width="7"/>
</g>
<g stroke="${escapeHtml(road)}" stroke-linecap="round" fill="none">
  <path d="M0 156 L800 152" stroke-width="11"/>
  <path d="M0 278 L800 274" stroke-width="8"/>
  <path d="M204 0 L198 440" stroke-width="8"/>
  <path d="M378 0 L386 440" stroke-width="13"/>
  <path d="M550 0 L554 440" stroke-width="8"/>
  <path d="M62 0 L74 440" stroke-width="5"/>
  <path d="M726 0 L718 440" stroke-width="6"/>
  <path d="M0 54 L800 46" stroke-width="5"/>
</g>${roadName ? `\n<text x="585" y="156" font-family="system-ui,-apple-system,sans-serif" font-size="9.5" font-weight="600" letter-spacing="0.8" fill="${escapeHtml(muted)}" opacity="0.8">${escapeHtml(roadName.toUpperCase())}</text>` : ""}
<circle cx="384" cy="206" r="88" fill="${escapeHtml(primary)}" fill-opacity="0.08" stroke="${escapeHtml(primary)}" stroke-opacity="0.24" stroke-width="1.5" stroke-dasharray="5 5"/>
<circle cx="384" cy="206" r="36" fill="${escapeHtml(primary)}" fill-opacity="0.14"/>
<ellipse cx="384" cy="212" rx="14" ry="5" fill="#000000" fill-opacity="0.2"/>
<path d="M384 150 C366 150 352 164 352 182 C352 204 384 214 384 214 C384 214 416 204 416 182 C416 164 402 150 384 150 Z" fill="${escapeHtml(primary)}" stroke="${escapeHtml(road)}" stroke-width="3"/>
<circle cx="384" cy="181" r="10" fill="${escapeHtml(primaryFg)}"/>
<rect x="20" y="20" width="286" height="58" rx="10" fill="${escapeHtml(road)}" fill-opacity="0.96" stroke="${escapeHtml(roadLine)}" stroke-width="1"/>
<text x="36" y="45" font-family="system-ui,-apple-system,sans-serif" font-size="14" font-weight="700" fill="${escapeHtml(fg)}">${escapeHtml(streetLabel || cityLabel)}</text>
<text x="36" y="64" font-family="ui-monospace,Menlo,monospace" font-size="11.5" fill="${escapeHtml(muted)}">${escapeHtml(coordLabel)}</text>
</svg>`;
  }

  function htmlResponse(
    request: Request,
    html: string,
    opts: {
      readonly status: number;
      readonly versionId: string;
      readonly isPreview: boolean;
      readonly hasDynamicQuery: boolean;
      readonly needsMapFrame: boolean;
      readonly hasMapFacade?: boolean;
      readonly allowFrameAncestorSelf: boolean;
      readonly pageNoindex: boolean;
    },
  ): Response {
    const etag = `W/"${opts.versionId}-${contentHash}-${simpleHash(html)}"`;
    const cacheControl =
      opts.isPreview || opts.hasDynamicQuery || opts.allowFrameAncestorSelf
        ? "no-store"
        : "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400";

    const headers: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": buildCsp({
        needsMapFrame: opts.needsMapFrame,
        hasMapFacade: opts.hasMapFacade === true,
        allowFrameAncestorSelf: opts.allowFrameAncestorSelf,
      }),
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
      "cache-control": cacheControl,
      etag,
      ...(opts.isPreview || opts.allowFrameAncestorSelf
        ? {}
        : { "speculation-rules": '"/_speculation.json"' }),
      ...(hiddenFromSearch || opts.pageNoindex ? { "x-robots-tag": "noindex, nofollow" } : {}),
    };

    if (
      opts.status === 200 &&
      !opts.isPreview &&
      !opts.hasDynamicQuery &&
      request.headers.get("if-none-match") === etag
    ) {
      return new Response(null, { status: 304, headers });
    }

    return new Response(html, { status: opts.status, headers });
  }

  return {
    content,
    referencedMedia,
    contactRoutes,

    async fetch(request, gateEnv, opts) {
      const gated = await previewGate(request, gateEnv, Date.now());
      if (gated !== null) return gated;

      const url = new URL(request.url);
      const isPreview = isPreviewHost(url.hostname, gateEnv.SITE_HOST);
      const versionId = gateEnv.CF_VERSION_METADATA?.id ?? "dev";
      const allowFrameAncestorSelf = opts?.allowFrameAncestorSelf ?? false;

      if (url.pathname === "/_speculation.json") {
        return new Response(SPECULATION_RULES_JSON, {
          status: 200,
          headers: {
            "content-type": "application/speculationrules+json; charset=utf-8",
            "cache-control": "public, max-age=3600",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (url.pathname === "/sitemap.xml") {
        return new Response(renderSitemapXml(url.origin), {
          status: 200,
          headers: {
            "content-type": "application/xml; charset=utf-8",
            "cache-control": isPreview ? "no-store" : "public, max-age=3600",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (url.pathname === "/robots.txt") {
        return new Response(renderRobotsTxt(url.origin), {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": isPreview ? "no-store" : "public, max-age=3600",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (url.pathname === "/favicon.svg" || url.pathname === "/favicon.ico") {
        return new Response(renderFaviconSvg(), {
          status: 200,
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": isPreview ? "no-store" : "public, max-age=86400",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (url.pathname === "/og.svg") {
        return new Response(renderOgSvg(url.origin), {
          status: 200,
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": isPreview ? "no-store" : "public, max-age=86400",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (url.pathname === "/map.svg") {
        return new Response(renderMapSvg(), {
          status: 200,
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": isPreview ? "no-store" : "public, max-age=86400",
            "x-content-type-options": "nosniff",
          },
        });
      }

      const hasDynamicQuery =
        url.searchParams.has("submitted") ||
        url.searchParams.has("error") ||
        url.searchParams.has("map");

      const postSlug = url.pathname.match(/^\/posts\/([a-z0-9-]+)$/)?.[1];
      if (postSlug !== undefined) {
        const html = renderPostPage(postSlug, url, opts);
        if (html !== null) {
          return htmlResponse(request, html, {
            status: 200,
            versionId,
            isPreview,
            hasDynamicQuery,
            needsMapFrame: false,
            allowFrameAncestorSelf,
            pageNoindex: false,
          });
        }
      }

      const routeKey = normalizeRouteKey(url.pathname);
      if (Object.hasOwn(pages, routeKey)) {
        const page = pages[routeKey];
        if (page !== undefined && compiledTheme !== null) {
          const rendered = renderStructuredPage(page, url, compiledTheme, opts);
          return htmlResponse(request, rendered.html, {
            status: 200,
            versionId,
            isPreview,
            hasDynamicQuery,
            needsMapFrame: rendered.needsMapFrame,
            hasMapFacade: rendered.hasMapFacade,
            allowFrameAncestorSelf,
            pageNoindex: page.noindex === true,
          });
        }
      }

      if (url.pathname === "/" && !Object.hasOwn(pages, "home")) {
        return htmlResponse(request, renderLegacyHome(), {
          status: 200,
          versionId,
          isPreview,
          hasDynamicQuery,
          needsMapFrame: false,
          allowFrameAncestorSelf,
          pageNoindex: false,
        });
      }

      const notFoundHtml =
        compiledTheme === null
          ? renderLegacyPage("Not found", content.site.seoDescription, "<h1>Not found</h1>")
          : renderStructuredShell({
              title: "Page not found",
              description: content.site.seoDescription ?? "The requested page could not be found.",
              origin: url.origin,
              pathname: url.pathname,
              type: "website",
              noindex: true,
              ogImageHref: `${url.origin}/og.svg`,
              mainHtml: `<section class="vct" data-surface="default" data-variant="centered"><div class="cw"><div class="cc"><p class="ce">404</p><h1>Page not found</h1><p class="cl">The page you requested does not exist or has moved.</p><div class="cr"><a class="bt b1" href="/">Return home</a></div></div></div></section>`,
              headerHtml: renderHeader({
                siteName: content.site.name ?? "Site",
                tagline: content.site.tagline ?? "",
                pathname: url.pathname,
                ...(content.business === undefined ? {} : { business: content.business }),
                theme: compiledTheme,
                ...(content.nav === undefined ? {} : { nav: content.nav }),
                preloads: [],
                h1Emitted: true,
                needsMapFrame: false,
                hasMapFacade: false,
              }),
              footerHtml: renderFooter({
                siteName: content.site.name ?? "Site",
                tagline: content.site.tagline ?? "",
                pathname: url.pathname,
                ...(content.business === undefined ? {} : { business: content.business }),
                theme: compiledTheme,
                ...(content.nav === undefined ? {} : { nav: content.nav }),
                preloads: [],
                h1Emitted: true,
                needsMapFrame: false,
                hasMapFacade: false,
              }),
              preloads: [],
              jsonLdBlocks: [],
              theme: compiledTheme,
              enableSelfHostedFonts: opts?.enableSelfHostedFonts ?? false,
            });

      return htmlResponse(request, notFoundHtml, {
        status: 404,
        versionId,
        isPreview,
        hasDynamicQuery: true,
        needsMapFrame: false,
        allowFrameAncestorSelf,
        pageNoindex: true,
      });
    },
  };
}
