import type { Business, CompiledTheme, Cta, MediaRef, Nav, Section } from "../design";
import { MEDIA_REF_REGEX, MEDIA_WIDTHS } from "../media";
import { safeMarkdown } from "./safe-markdown";

const markdown = safeMarkdown();

export interface MediaDimensions {
  readonly width: number;
  readonly height: number;
  readonly variants?: readonly { readonly width: number; readonly format: "avif" | "webp" }[];
}

export interface RenderContext {
  readonly siteName: string;
  readonly tagline: string;
  readonly pathname: string;
  readonly business?: Business;
  readonly theme: CompiledTheme;
  readonly nav?: Nav;
  readonly mediaMeta?: Readonly<Record<string, MediaDimensions>>;
  readonly mediaBasePath?: string;
  readonly leadToken?: string;
  readonly leadStatus?: "submitted" | "timing" | "rate_limit" | "missing" | null;
  readonly showMapIframe?: boolean;
  readonly preloads: string[];
  h1Emitted: boolean;
  needsMapFrame: boolean;
  hasMapFacade: boolean;
}

export function escapeHtml(text: unknown): string {
  return String(text).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );
}

function aspectDimensions(aspectRatio: MediaRef["aspectRatio"]): readonly [number, number] {
  switch (aspectRatio) {
    case "16/9":
      return [1280, 720];
    case "4/3":
      return [1200, 900];
    case "4/5":
      return [960, 1200];
    case "1/1":
      return [960, 960];
    case "21/9":
      return [1470, 630];
    case "3/2":
    default:
      return [1200, 800];
  }
}

function renderPicture(
  ref: MediaRef,
  ctx: RenderContext,
  opts: {
    readonly sizes: string;
    readonly priority: boolean;
    readonly className?: string;
    readonly fieldPrefix?: string;
  },
): string {
  const basePath = ctx.mediaBasePath ?? "/media";
  const match = MEDIA_REF_REGEX.exec(ref.image.trim());
  const hash = match?.[1];
  const stored = hash === undefined ? undefined : ctx.mediaMeta?.[hash];
  const [fallbackW, fallbackH] = aspectDimensions(ref.aspectRatio);
  const width = ref.width ?? stored?.width ?? fallbackW;
  const height = ref.height ?? stored?.height ?? fallbackH;
  const ratioStyle =
    ref.aspectRatio === undefined
      ? `aspect-ratio:${width}/${height}`
      : `aspect-ratio:${ref.aspectRatio}`;
  const loading = opts.priority
    ? 'loading="eager" fetchpriority="high" decoding="sync"'
    : 'loading="lazy" fetchpriority="low" decoding="async"';
  const cls = opts.className === undefined ? "" : ` class="${escapeHtml(opts.className)}"`;
  const dataField =
    opts.fieldPrefix === undefined ? "" : ` data-cms-field="${escapeHtml(opts.fieldPrefix)}"`;

  if (hash !== undefined) {
    const widths = MEDIA_WIDTHS.filter((w) => w <= Math.max(width, 960));
    const effectiveWidths = widths.length > 0 ? widths : [320, 640, 960];
    const avifSrcset = effectiveWidths.map((w) => `${basePath}/${hash}/${w}.avif ${w}w`).join(", ");
    const webpSrcset = effectiveWidths.map((w) => `${basePath}/${hash}/${w}.webp ${w}w`).join(", ");
    const fallbackWidth = effectiveWidths.includes(960) ? 960 : (effectiveWidths.at(-1) ?? 960);
    const fallbackSrc = `${basePath}/${hash}/${fallbackWidth}.webp`;

    if (opts.priority) {
      ctx.preloads.push(
        `<link rel="preload" as="image" type="image/avif" imagesrcset="${escapeHtml(avifSrcset)}" imagesizes="${escapeHtml(opts.sizes)}" fetchpriority="high">`,
      );
    }

    const img = `<img${cls} src="${escapeHtml(fallbackSrc)}" alt="${escapeHtml(ref.alt)}" width="${width}" height="${height}" style="${ratioStyle}" sizes="${escapeHtml(opts.sizes)}" ${loading}${dataField}>`;
    return `<picture><source type="image/avif" srcset="${escapeHtml(avifSrcset)}" sizes="${escapeHtml(opts.sizes)}"><source type="image/webp" srcset="${escapeHtml(webpSrcset)}" sizes="${escapeHtml(opts.sizes)}">${img}</picture>`;
  }

  if (opts.priority) {
    ctx.preloads.push(
      `<link rel="preload" as="image" href="${escapeHtml(ref.image)}" fetchpriority="high">`,
    );
  }

  return `<img${cls} src="${escapeHtml(ref.image)}" alt="${escapeHtml(ref.alt)}" width="${width}" height="${height}" style="${ratioStyle}" ${loading}${dataField}>`;
}

function renderMediaFigure(
  ref: MediaRef,
  ctx: RenderContext,
  opts: { readonly sizes: string; readonly priority: boolean; readonly fieldPrefix?: string },
): string {
  const picture = renderPicture(ref, ctx, opts);
  const caption =
    ref.caption === undefined
      ? ""
      : `<figcaption class="cm csm">${escapeHtml(ref.caption)}</figcaption>`;
  return `<figure class="cm2">${picture}${caption}</figure>`;
}

const CTA_STYLE_CLASS: Readonly<Record<string, string>> = {
  primary: "bt b1",
  secondary: "bt b2",
  ghost: "bt bg",
  phone: "bt bp",
  outline: "bt",
};

function renderCta(
  cta: Cta,
  defaultStyle: "primary" | "secondary" | "outline" | "ghost" = "primary",
  fieldPrefix?: string,
): string {
  const style = cta.style ?? defaultStyle;
  const cls = CTA_STYLE_CLASS[style] ?? "bt";
  const dataField =
    fieldPrefix === undefined ? "" : ` data-cms-field="${escapeHtml(fieldPrefix)}.label"`;
  return `<a class="${cls}" href="${escapeHtml(cta.href)}"${dataField}>${escapeHtml(cta.label)}</a>`;
}

const VARIANT_CLASS: Readonly<Record<string, string>> = {
  centered: "vct",
  editorial: "ved",
  "full-bleed": "vfb",
  asymmetric: "vas",
  "offset-grid": "vog",
  "editorial-pull": "vep",
  bento: "vbn",
  "editorial-list": "vel",
  monumental: "vmn",
  "split-cta": "vsc",
  "editorial-quote": "veq",
  masonry: "vms",
  "split-story": "vst",
  grid: "vgr",
  "two-column": "v2c",
  split: "vsp",
  "editorial-banner": "veb",
  "case-study": "vlg",
};

const SURFACE_CLASS: Readonly<Record<string, string>> = {
  default: "sfb",
  muted: "sfm",
  dark: "sfd",
  primary: "sfp",
  accent: "sfa",
};

const SPACING_CLASS: Readonly<Record<string, string>> = {
  tight: "spt",
  generous: "spg",
};

function sectionAttrs(
  section: Section,
  index: number,
  extraClass: string,
  variant: string,
): string {
  const idAttr = section.id === undefined ? "" : ` id="${escapeHtml(section.id)}"`;
  const surface = section.surface ?? "default";
  const spacing =
    section.spacing === undefined ? "" : ` data-spacing="${escapeHtml(section.spacing)}"`;
  const align = section.align === undefined ? "" : ` data-align="${escapeHtml(section.align)}"`;
  const classes = [
    extraClass,
    SURFACE_CLASS[surface],
    VARIANT_CLASS[variant],
    section.spacing === undefined ? undefined : SPACING_CLASS[section.spacing],
    section.align === "center" ? "alc" : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  const classAttr = classes === "" ? "" : ` class="${classes}"`;
  return `${idAttr}${classAttr} data-surface="${escapeHtml(surface)}" data-variant="${escapeHtml(variant)}"${spacing}${align} data-cms-section-index="${index}" data-cms-section-type="${escapeHtml(section.type)}"`;
}

function takeHeadingTag(ctx: RenderContext): "h1" | "h2" {
  if (!ctx.h1Emitted) {
    ctx.h1Emitted = true;
    return "h1";
  }
  return "h2";
}

function renderSectionHeader(
  ctx: RenderContext,
  eyebrow: string | undefined,
  heading: string,
  lead: string | undefined,
  allowH1 = false,
): string {
  const tag = allowH1 ? takeHeadingTag(ctx) : "h2";
  const eyebrowHtml =
    eyebrow === undefined
      ? ""
      : `<p class="ce" data-cms-field="eyebrow">${escapeHtml(eyebrow)}</p>`;
  const leadHtml =
    lead === undefined ? "" : `<p class="cl" data-cms-field="lead">${escapeHtml(lead)}</p>`;
  return `<div class="ch">${eyebrowHtml}<${tag} data-cms-field="heading">${escapeHtml(heading)}</${tag}>${leadHtml}</div>`;
}

function formatDays(days: string | readonly string[]): string {
  return Array.isArray(days) ? days.join(", ") : String(days);
}

// --- Header & Footer ---

export function renderHeader(ctx: RenderContext): string {
  const nav = ctx.nav;
  const brandMark = ctx.theme.brand.markText ?? ctx.siteName;
  const badgeHtml =
    ctx.theme.brand.badgeText === undefined
      ? ""
      : `<span class="cbg csm">${escapeHtml(ctx.theme.brand.badgeText)}</span>`;

  let logoHtml = "";
  if (ctx.theme.brand.logoMediaHash !== undefined) {
    const logoRef: MediaRef = {
      image: ctx.theme.brand.logoMediaHash,
      alt: ctx.theme.brand.logoAlt ?? ctx.siteName,
      width: 36,
      height: 36,
      aspectRatio: "1/1",
    };
    logoHtml = renderPicture(logoRef, ctx, { sizes: "36px", priority: false });
  }

  const headerLinks = nav?.header ?? [{ label: "Home", href: "/" }];
  const desktopNavItems = headerLinks
    .map((item) => {
      if (item.children !== undefined && item.children.length > 0) {
        const subItems = item.children
          .map(
            (child) =>
              `<a href="${escapeHtml(child.href)}"><span>${escapeHtml(child.label)}</span>${child.description === undefined ? "" : `<span class="cm csm" style="font-weight:400">${escapeHtml(child.description)}</span>`}</a>`,
          )
          .join("");
        return `<details class="cms-dropdown"><summary>${escapeHtml(item.label)}</summary><div><a href="${escapeHtml(item.href)}"><strong>All ${escapeHtml(item.label)}</strong></a>${subItems}</div></details>`;
      }
      const current = ctx.pathname === item.href ? ' aria-current="page"' : "";
      return `<a href="${escapeHtml(item.href)}"${current}>${escapeHtml(item.label)}</a>`;
    })
    .join("");

  const mobileNavItems = headerLinks
    .map((item) => {
      const parent = `<a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a>`;
      const children =
        item.children
          ?.map(
            (child) =>
              `<a href="${escapeHtml(child.href)}" style="padding-left:1rem;font-size:.95rem">${escapeHtml(child.label)}</a>`,
          )
          .join("") ?? "";
      return parent + children;
    })
    .join("");

  const cta =
    nav?.headerCta ??
    (ctx.business === undefined
      ? undefined
      : {
          label: ctx.business.phone,
          href: `tel:${ctx.business.phone.replace(/[^\d+]/g, "")}`,
          style: "phone" as const,
        });

  const ctaClass = cta?.style === "outline" ? "bt" : cta?.style === "phone" ? "bt bp" : "bt b1";
  const ctaHtml =
    cta === undefined
      ? ""
      : `<div class="chc"><a class="${ctaClass}" href="${escapeHtml(cta.href)}">${escapeHtml(cta.label)}</a></div>`;
  const mobileCtaHtml =
    cta === undefined
      ? ""
      : `<div style="margin-top:1rem"><a class="${ctaClass}" style="width:100%" href="${escapeHtml(cta.href)}">${escapeHtml(cta.label)}</a></div>`;

  return `<header><div class="cw cb"><a class="cbr" href="/">${logoHtml}<span>${escapeHtml(brandMark)}</span>${badgeHtml}</a><nav class="cn" aria-label="Primary">${desktopNavItems}</nav>${ctaHtml}<details class="cms-drawer"><summary aria-label="Open menu">Menu</summary><nav aria-label="Mobile">${mobileNavItems}${mobileCtaHtml}</nav></details></div></header>`;
}

export function renderFooter(ctx: RenderContext): string {
  const nav = ctx.nav;
  const business = ctx.business;
  const year = new Date().getUTCFullYear();
  const isEditorial = ctx.theme.layout.footerStyle === "editorial-statement";

  const businessLines: string[] = [];
  if (business !== undefined) {
    const telHref = `tel:${business.phone.replace(/[^\d+]/g, "")}`;
    businessLines.push(`<a href="${escapeHtml(telHref)}">${escapeHtml(business.phone)}</a>`);
    businessLines.push(
      `<a href="mailto:${escapeHtml(business.email)}">${escapeHtml(business.email)}</a>`,
    );
    businessLines.push(
      `<p class="csm" style="color:var(--dark-muted)">${escapeHtml(business.address.street)}, ${escapeHtml(business.address.city)}, ${escapeHtml(business.address.region)} ${escapeHtml(business.address.postalCode)}</p>`,
    );
    if (business.licenseNumber !== undefined) {
      businessLines.push(
        `<p class="csm" style="color:var(--dark-muted)">License ${escapeHtml(business.licenseNumber)}</p>`,
      );
    }
  }

  const brandBlock = isEditorial
    ? `<div class="cc"><p class="cfs">${escapeHtml(ctx.tagline)}</p><p class="csm" style="color:var(--dark-muted)">${escapeHtml(ctx.siteName)}</p>${businessLines.join("")}</div>`
    : `<div class="cc"><p class="cbr">${escapeHtml(ctx.siteName)}</p><p class="csm" style="color:var(--dark-muted)">${escapeHtml(ctx.tagline)}</p>${businessLines.join("")}</div>`;

  const columnsHtml = (nav?.footerColumns ?? [])
    .map((col) => {
      const links = col.links
        .map((link) => `<li><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`)
        .join("");
      return `<div class="cc"><h2 class="cfh">${escapeHtml(col.heading)}</h2><ul class="cli">${links}</ul></div>`;
    })
    .join("");

  const legalLinks = (nav?.legalLinks ?? [])
    .map((link) => `<a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`)
    .join("");

  return `<footer class="ft"><div class="cw"><div class="cfg">${brandBlock}${columnsHtml}</div><div class="cfbt cb"><p>© ${year} ${escapeHtml(business?.legalName ?? ctx.siteName)}. All rights reserved.</p><div class="cr">${legalLinks}</div></div></div></footer>`;
}

// --- 11 Section Renderers ---

function renderHero(
  section: Extract<Section, { type: "hero" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "split";
  const tag = takeHeadingTag(ctx);
  const priority = index === 0;

  const announcementHtml =
    section.announcement === undefined
      ? ""
      : `<p class="cbg cp" data-cms-field="announcement">${escapeHtml(section.announcement)}</p>`;
  const eyebrowHtml =
    section.eyebrow === undefined
      ? ""
      : `<p class="ce" data-cms-field="eyebrow">${escapeHtml(section.eyebrow)}</p>`;
  const badgesHtml =
    section.badges === undefined || section.badges.length === 0
      ? ""
      : `<div class="chb">${section.badges.map((b) => `<span>${escapeHtml(b)}</span>`).join("")}</div>`;
  const ctasHtml = `<div class="cr" style="margin-top:.35rem">${renderCta(section.primaryCta, "primary", "primaryCta")}${section.secondaryCta === undefined ? "" : renderCta(section.secondaryCta, "outline", "secondaryCta")}</div>`;
  const statsHtml =
    section.stats === undefined || section.stats.length === 0
      ? ""
      : `<div class="cst" style="margin-top:1rem;padding-top:1rem;border-top:1px solid var(--_bd)">${section.stats.map((s) => `<div class="cc" style="gap:.2rem"><span class="csv">${escapeHtml(s.value)}</span><span class="cm csm">${escapeHtml(s.label)}</span></div>`).join("")}</div>`;

  const copyCol =
    variant === "editorial"
      ? `<div class="cc">${announcementHtml}${eyebrowHtml}<${tag} data-cms-field="headline">${escapeHtml(section.headline)}</${tag}><div class="cdk"><p class="cl" data-cms-field="subheadline">${escapeHtml(section.subheadline)}</p>${ctasHtml}</div>${badgesHtml}${statsHtml}</div>`
      : `<div class="cc">${announcementHtml}${eyebrowHtml}<${tag} data-cms-field="headline">${escapeHtml(section.headline)}</${tag}><p class="cl" data-cms-field="subheadline">${escapeHtml(section.subheadline)}</p>${badgesHtml}${ctasHtml}${statsHtml}</div>`;

  if (variant === "full-bleed") {
    const bgHtml =
      section.media === undefined
        ? ""
        : renderPicture(section.media, ctx, {
            sizes: "100vw",
            priority,
            className: "chbg",
          });
    return `<section${sectionAttrs(section, index, "ch0", variant)}>${bgHtml}<div class="cw">${copyCol}</div></section>`;
  }

  if (variant === "centered" || variant === "editorial") {
    const mediaSizes =
      variant === "editorial" ? "(min-width:900px) 82vw, 100vw" : "(min-width:900px) 72vw, 100vw";
    const mediaHtml =
      section.media === undefined
        ? ""
        : `<div style="margin-top:1.5rem;width:100%">${renderMediaFigure(section.media, ctx, { sizes: mediaSizes, priority, fieldPrefix: "media.alt" })}</div>`;
    return `<section${sectionAttrs(section, index, "ch0", variant)}><div class="cw">${copyCol}${mediaHtml}</div></section>`;
  }

  const mediaSizes =
    variant === "asymmetric" ? "(min-width:900px) 40vw, 100vw" : "(min-width:900px) 46vw, 100vw";
  const mediaHtml =
    section.media === undefined
      ? ""
      : renderMediaFigure(section.media, ctx, {
          sizes: mediaSizes,
          priority,
          fieldPrefix: "media.alt",
        });
  const inner = mediaHtml === "" ? copyCol : `<div class="cs">${copyCol}${mediaHtml}</div>`;
  return `<section${sectionAttrs(section, index, "ch0", variant)}><div class="cw">${inner}</div></section>`;
}

function renderIntro(
  section: Extract<Section, { type: "intro" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "split";
  const tag = index === 0 ? takeHeadingTag(ctx) : "h2";
  const eyebrowHtml =
    section.eyebrow === undefined
      ? ""
      : `<p class="ce" data-cms-field="eyebrow">${escapeHtml(section.eyebrow)}</p>`;
  const highlightsHtml =
    section.highlights === undefined || section.highlights.length === 0
      ? ""
      : `<ul class="cli chl">${section.highlights.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  const statHtml =
    section.statCallout === undefined
      ? ""
      : `<div class="cis"><span class="csv">${escapeHtml(section.statCallout.value)}</span><span class="cm csm">${escapeHtml(section.statCallout.label)}</span></div>`;
  const ctaHtml =
    section.cta === undefined
      ? ""
      : `<div class="cr" style="margin-top:.5rem">${renderCta(section.cta, "outline", "cta")}</div>`;

  const copyCol = `<div class="cc">${eyebrowHtml}<${tag} data-cms-field="heading">${escapeHtml(section.heading)}</${tag}><p class="cl" data-cms-field="body">${escapeHtml(section.body)}</p>${highlightsHtml}${statHtml}${ctaHtml}</div>`;
  const mediaHtml =
    section.media === undefined
      ? ""
      : renderMediaFigure(section.media, ctx, {
          sizes: "(min-width:900px) 46vw, 100vw",
          priority: index === 0,
        });

  const inner =
    mediaHtml === "" || variant === "centered" || variant === "editorial-pull"
      ? `${copyCol}${mediaHtml === "" ? "" : `<div style="margin-top:1.75rem">${mediaHtml}</div>`}`
      : `<div class="cs">${variant === "offset-grid" ? `${mediaHtml}${copyCol}` : `${copyCol}${mediaHtml}`}</div>`;

  return `<section${sectionAttrs(section, index, "", variant)}><div class="cw">${inner}</div></section>`;
}

function renderServices(
  section: Extract<Section, { type: "services" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "grid-3";
  const gridClass =
    variant === "grid-2" || variant === "bento"
      ? "cg cg2"
      : variant === "editorial-list"
        ? "cg"
        : "cg cg3";
  const mediaSizes =
    variant === "grid-3"
      ? "(min-width:900px) 31vw, (min-width:640px) 47vw, 100vw"
      : "(min-width:640px) 47vw, 100vw";

  const sectionUsesH1 = index === 0 && !ctx.h1Emitted;
  const cardTag = sectionUsesH1 ? "h2" : "h3";
  const cardHeadingCls = sectionUsesH1 ? ' class="cch"' : "";
  const cards = section.items
    .map((item, i) => {
      const mediaHtml =
        item.media === undefined
          ? ""
          : renderMediaFigure(item.media, ctx, { sizes: mediaSizes, priority: false });
      const badgeHtml =
        item.badge === undefined ? "" : `<span class="cbg">${escapeHtml(item.badge)}</span>`;
      const priceHtml =
        item.price === undefined ? "" : `<span class="ca">${escapeHtml(item.price)}</span>`;
      const topMeta =
        badgeHtml !== "" || priceHtml !== ""
          ? `<div class="cb">${badgeHtml}${priceHtml}</div>`
          : "";
      const featuresHtml =
        item.features === undefined || item.features.length === 0
          ? ""
          : `<ul class="cli chl csm">${item.features.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>`;
      const linkHtml =
        item.href === undefined
          ? ""
          : `<div style="margin-top:auto;padding-top:.5rem"><a class="bt bg" href="${escapeHtml(item.href)}">Explore ${escapeHtml(item.title)} →</a></div>`;

      return `<article class="cd">${mediaHtml}<div class="cc">${topMeta}<${cardTag}${cardHeadingCls} data-cms-field="items[${i}].title">${escapeHtml(item.title)}</${cardTag}><p class="cm" data-cms-field="items[${i}].summary">${escapeHtml(item.summary)}</p>${featuresHtml}${linkHtml}</div></article>`;
    })
    .join("");

  return `<section${sectionAttrs(section, index, "csc", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, section.lead, index === 0)}<div class="${gridClass}">${cards}</div></div></section>`;
}

function renderProofBand(
  section: Extract<Section, { type: "proof-band" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "stat-strip";
  const eyebrowHtml =
    section.eyebrow === undefined
      ? ""
      : `<p class="ce" data-cms-field="eyebrow">${escapeHtml(section.eyebrow)}</p>`;
  const subtextHtml =
    section.subtext === undefined
      ? ""
      : `<p class="cl" data-cms-field="subtext">${escapeHtml(section.subtext)}</p>`;
  const statsHtml = `<div class="cst">${section.stats.map((s) => `<div class="cc" style="gap:.2rem"><span class="csv">${escapeHtml(s.value)}</span><span class="cm csm">${escapeHtml(s.label)}</span></div>`).join("")}</div>`;
  const ctasHtml =
    section.cta === undefined && section.secondaryCta === undefined
      ? ""
      : `<div class="cr">${section.cta === undefined ? "" : renderCta(section.cta, "primary", "cta")}${section.secondaryCta === undefined ? "" : renderCta(section.secondaryCta, "outline", "secondaryCta")}</div>`;

  const headTag = index === 0 ? takeHeadingTag(ctx) : "h2";
  const inner =
    variant === "split-cta"
      ? `<div class="cs"><div class="cc">${eyebrowHtml}<${headTag} data-cms-field="heading">${escapeHtml(section.heading)}</${headTag}>${subtextHtml}</div>${ctasHtml}</div><div style="margin-top:2rem;padding-top:1.75rem;border-top:1px solid var(--_bd)">${statsHtml}</div>`
      : `<div class="cc" style="gap:1.5rem"><div class="ch" style="margin-bottom:0">${eyebrowHtml}<${headTag} data-cms-field="heading">${escapeHtml(section.heading)}</${headTag}>${subtextHtml}</div>${statsHtml}${ctasHtml}</div>`;

  return `<section${sectionAttrs(section, index, "", variant)}><div class="cw">${inner}</div></section>`;
}

function renderReviews(
  section: Extract<Section, { type: "reviews" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "cards";
  const gridClass = variant === "editorial-quote" ? "cg cg2" : "cg cg3";

  const cards = section.items
    .map((item, i) => {
      const rating = item.rating ?? 5;
      const stars = "★".repeat(rating) + "☆".repeat(5 - rating);
      const topMark =
        variant === "editorial-quote"
          ? `<div class="cqm" aria-hidden="true"></div>`
          : `<p class="cstr" aria-label="${rating} out of 5 stars">${stars}</p>`;
      const metaParts = [item.role, item.location, item.service].filter(
        (v): v is string => v !== undefined,
      );
      const metaHtml =
        metaParts.length === 0
          ? ""
          : `<span class="cm">${escapeHtml(metaParts.join(" · "))}</span>`;
      return `<article class="cd">${topMark}<blockquote class="cq" data-cms-field="items[${i}].quote">“${escapeHtml(item.quote)}”</blockquote><footer class="crv cc" style="gap:.15rem"><strong data-cms-field="items[${i}].author">${escapeHtml(item.author)}</strong>${metaHtml}</footer></article>`;
    })
    .join("");

  return `<section${sectionAttrs(section, index, "crw", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, section.ratingSummary, index === 0)}<div class="${gridClass}">${cards}</div></div></section>`;
}

function renderValues(
  section: Extract<Section, { type: "values" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "numbered";
  const sectionUsesH1 = index === 0 && !ctx.h1Emitted;
  const cardTag = sectionUsesH1 ? "h2" : "h3";
  const cardHeadingCls = sectionUsesH1 ? ' class="cch"' : "";
  const itemsHtml = section.items
    .map((item, i) => {
      const num = item.number ?? String(i + 1).padStart(2, "0");
      const numHtml =
        variant === "numbered" || item.number !== undefined
          ? `<span class="ca">${escapeHtml(num)}</span>`
          : "";
      return `<article class="cd">${numHtml}<${cardTag}${cardHeadingCls} data-cms-field="items[${i}].title">${escapeHtml(item.title)}</${cardTag}><p class="cm" data-cms-field="items[${i}].description">${escapeHtml(item.description)}</p></article>`;
    })
    .join("");

  if (variant === "split-story" && section.media !== undefined) {
    const mediaHtml = renderMediaFigure(section.media, ctx, {
      sizes: "(min-width:900px) 44vw, 100vw",
      priority: false,
    });
    return `<section${sectionAttrs(section, index, "cva", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, section.lead, index === 0)}<div class="cs">${mediaHtml}<div class="cg">${itemsHtml}</div></div></div></section>`;
  }

  return `<section${sectionAttrs(section, index, "cva", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, section.lead, index === 0)}<div class="cg cg3">${itemsHtml}</div></div></section>`;
}

function renderLogos(
  section: Extract<Section, { type: "logos" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "strip";
  const itemsHtml = section.items
    .map((item) => {
      const mediaHtml =
        item.media === undefined
          ? ""
          : renderPicture(item.media, ctx, { sizes: "160px", priority: false });
      const label = mediaHtml === "" ? `<strong>${escapeHtml(item.name)}</strong>` : mediaHtml;
      const caption =
        item.caption === undefined ? "" : `<span class="cm csm">${escapeHtml(item.caption)}</span>`;
      return `<div class="cd" style="align-items:center;justify-content:center;text-align:center;min-height:4.5rem">${label}${caption}</div>`;
    })
    .join("");

  const containerCls = variant === "grid" ? "cr" : "cst";
  return `<section${sectionAttrs(section, index, "clo", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, undefined, index === 0)}<div class="${containerCls}">${itemsHtml}</div></div></section>`;
}

function renderFaq(
  section: Extract<Section, { type: "faq" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "accordion";
  const itemsHtml = section.items
    .map(
      (item, i) =>
        `<details class="cms-faq-item"${i === 0 ? " open" : ""}><summary data-cms-field="items[${i}].question">${escapeHtml(item.question)}</summary><div class="cfb"><p data-cms-field="items[${i}].answer">${escapeHtml(item.answer)}</p></div></details>`,
    )
    .join("");

  return `<section${sectionAttrs(section, index, "cfq", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, section.lead, index === 0)}<div class="cg">${itemsHtml}</div></div></section>`;
}

function renderCtaBand(
  section: Extract<Section, { type: "cta-band" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "centered";
  const tag = index === 0 ? takeHeadingTag(ctx) : "h2";
  const eyebrowHtml =
    section.eyebrow === undefined
      ? ""
      : `<p class="ce" data-cms-field="eyebrow">${escapeHtml(section.eyebrow)}</p>`;
  const bodyHtml =
    section.body === undefined
      ? ""
      : `<p class="cl" data-cms-field="body">${escapeHtml(section.body)}</p>`;
  const actionsHtml = `<div class="cr">${renderCta(section.primaryCta, "primary", "primaryCta")}${section.secondaryCta === undefined ? "" : renderCta(section.secondaryCta, "outline", "secondaryCta")}</div>`;

  const inner =
    variant === "split"
      ? `<div class="cs"><div class="cc">${eyebrowHtml}<${tag} data-cms-field="heading">${escapeHtml(section.heading)}</${tag}>${bodyHtml}</div>${actionsHtml}</div>`
      : `<div class="cc">${eyebrowHtml}<${tag} data-cms-field="heading">${escapeHtml(section.heading)}</${tag}>${bodyHtml}${actionsHtml}</div>`;

  return `<section${sectionAttrs(section, index, "cct", variant)}><div class="cw">${inner}</div></section>`;
}

function renderContact(
  section: Extract<Section, { type: "contact" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "split-form-map";
  const business = ctx.business;

  let statusBanner = "";
  if (ctx.leadStatus === "submitted") {
    statusBanner = `<div id="contact-status" role="status" class="cal ok">Thank you — your message has been received. We will follow up shortly.</div>`;
  } else if (ctx.leadStatus === "missing") {
    statusBanner = `<div id="contact-status" role="alert" class="cal er">Please fill in your name, email address, and project details before submitting.</div>`;
  } else if (ctx.leadStatus === "rate_limit") {
    statusBanner = `<div id="contact-status" role="alert" class="cal er">Too many requests from this network. Please call us directly or try again in an hour.</div>`;
  } else if (ctx.leadStatus === "timing") {
    statusBanner = `<div id="contact-status" role="alert" class="cal er">Please wait a moment and submit the form again.</div>`;
  }

  const serviceOptions = section.serviceOptions ??
    business?.services.map((s) => s.name) ?? ["General Inquiry", "Project Estimate", "Maintenance"];
  const optionsHtml = serviceOptions
    .map((opt) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`)
    .join("");

  const tokenField =
    ctx.leadToken === undefined
      ? ""
      : `<input type="hidden" name="_lt" value="${escapeHtml(ctx.leadToken)}">`;

  const privacyNote =
    section.privacyNote ??
    "We only use your contact details to respond to your request — never sold or shared.";

  const phonePlaceholder = business?.phone ?? "(555) 012-3456";
  const cityPlaceholder = business?.address.city
    ? `e.g. ${business.address.city} — target timeline`
    : "City or neighborhood — target timeline";

  const formHtml = `
<form class="cd" method="post" action="/leads">
  ${statusBanner}
  <input type="hidden" name="returnTo" value="${escapeHtml(ctx.pathname)}">
  ${tokenField}
  <div class="cms-hp" aria-hidden="true">
    <label for="cms-company-website">Website</label>
    <input id="cms-company-website" name="company_website" type="text" tabindex="-1" autocomplete="off">
  </div>
  <div class="cg cg2">
    <div class="cc" style="gap:.3rem">
      <label for="lead-name">Full name</label>
      <input class="ci" id="lead-name" name="name" type="text" required autocomplete="name" placeholder="Jordan Avery">
    </div>
    <div class="cc" style="gap:.3rem">
      <label for="lead-phone">Phone number</label>
      <input class="ci" id="lead-phone" name="phone" type="tel" autocomplete="tel" placeholder="${escapeHtml(phonePlaceholder)}">
    </div>
  </div>
  <div class="cg cg2">
    <div class="cc" style="gap:.3rem">
      <label for="lead-email">Email address</label>
      <input class="ci" id="lead-email" name="email" type="email" required autocomplete="email" placeholder="jordan@example.com">
    </div>
    <div class="cc" style="gap:.3rem">
      <label for="lead-service">Service needed</label>
      <select class="ci" id="lead-service" name="service">${optionsHtml}</select>
    </div>
  </div>
  <div class="cc" style="gap:.3rem">
    <label for="lead-timeline">Project location &amp; timeline</label>
    <input class="ci" id="lead-timeline" name="timeline" type="text" placeholder="${escapeHtml(cityPlaceholder)}">
  </div>
  <div class="cc" style="gap:.3rem">
    <label for="lead-message">Project details</label>
    <textarea class="ci" id="lead-message" name="message" required aria-describedby="lead-privacy" placeholder="Tell us about your project, scope, or questions."></textarea>
  </div>
  <p id="lead-privacy" class="cm csm">${escapeHtml(privacyNote)}</p>
  <div><button class="bt b1" type="submit">${escapeHtml(section.submitLabel ?? "Send message")}</button></div>
</form>`;

  const contactUsesH1 = index === 0 && !ctx.h1Emitted;
  const infoTag = contactUsesH1 ? "h2" : "h3";
  const infoHeadingCls = contactUsesH1 ? ' class="cch"' : "";
  const infoCards: string[] = [];
  if (business !== undefined) {
    const telHref = `tel:${business.phone.replace(/[^\d+]/g, "")}`;
    infoCards.push(
      `<div class="ci2"><${infoTag}${infoHeadingCls}>Direct contact</${infoTag}><div class="cc" style="gap:.1rem"><a class="cph" href="${escapeHtml(telHref)}">${escapeHtml(business.phone)}</a><a href="mailto:${escapeHtml(business.email)}">${escapeHtml(business.email)}</a></div><p class="cm">${escapeHtml(business.address.street)}, ${escapeHtml(business.address.city)}, ${escapeHtml(business.address.region)} ${escapeHtml(business.address.postalCode)}</p></div>`,
    );

    if (section.showHours !== false && business.hours.length > 0) {
      const hoursList = business.hours
        .map(
          (h) =>
            `<li class="cb"><span>${escapeHtml(h.label ?? formatDays(h.days))}</span><span class="cm">${escapeHtml(h.opens)} – ${escapeHtml(h.closes)}</span></li>`,
        )
        .join("");
      infoCards.push(
        `<div class="ci2"><${infoTag}${infoHeadingCls}>Hours</${infoTag}><ul class="cli">${hoursList}</ul></div>`,
      );
    }

    if (section.showServiceAreas !== false && business.serviceAreas.length > 0) {
      infoCards.push(
        `<div class="ci2"><${infoTag}${infoHeadingCls}>Service areas</${infoTag}><div class="cr">${business.serviceAreas.map((area) => `<span class="cbg">${escapeHtml(area)}</span>`).join("")}</div></div>`,
      );
    }

    if (section.showMap !== false && business.mapEmbedUrl !== undefined) {
      const addressLabel =
        section.mapAddressLabel ??
        `${business.address.street}, ${business.address.city}, ${business.address.region} ${business.address.postalCode}`;
      const mapsSearchHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressLabel)}`;
      if (ctx.showMapIframe === true) {
        ctx.needsMapFrame = true;
        infoCards.push(
          `<figure id="contact-map" class="cms-map-facade"><iframe class="cmf" title="Map showing ${escapeHtml(addressLabel)}" src="${escapeHtml(business.mapEmbedUrl)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe><figcaption class="cb csm"><span class="cm">${escapeHtml(addressLabel)}</span><a class="cml" href="${escapeHtml(mapsSearchHref)}" target="_blank" rel="noopener">Open in Google Maps ↗</a></figcaption></figure>`,
        );
      } else {
        ctx.hasMapFacade = true;
        const staticSrc = business.mapStaticUrl ?? "/map.svg";
        infoCards.push(
          `<figure id="contact-map" class="cms-map-facade" data-map-embed="${escapeHtml(business.mapEmbedUrl)}" data-map-title="Map showing ${escapeHtml(addressLabel)}"><div class="ms"><img src="${escapeHtml(staticSrc)}" alt="Static map showing ${escapeHtml(addressLabel)}" width="800" height="440" loading="lazy" decoding="async"><a class="bt mb" href="${escapeHtml(ctx.pathname)}?map=1#contact-map">Load interactive map</a></div><figcaption class="cb csm"><span class="cm">${escapeHtml(addressLabel)}</span><a class="cml" href="${escapeHtml(mapsSearchHref)}" target="_blank" rel="noopener">Open in Google Maps ↗</a></figcaption></figure>`,
        );
      }
    }
  }

  const infoCol = infoCards.length === 0 ? "" : `<div class="cc">${infoCards.join("")}</div>`;
  const inner =
    infoCol === "" || variant === "stacked"
      ? `<div class="cc" style="gap:1.5rem">${formHtml}${infoCol}</div>`
      : `<div class="cs">${formHtml}${infoCol}</div>`;

  return `<section${sectionAttrs(section, index, "cco", variant)}><div class="cw">${renderSectionHeader(ctx, section.eyebrow, section.heading, section.lead, index === 0)}${inner}</div></section>`;
}

function renderProse(
  section: Extract<Section, { type: "prose" }>,
  index: number,
  ctx: RenderContext,
): string {
  const variant = section.variant ?? "article";
  const tag = index === 0 ? takeHeadingTag(ctx) : "h2";
  const eyebrowHtml =
    section.eyebrow === undefined
      ? ""
      : `<p class="ce" data-cms-field="eyebrow">${escapeHtml(section.eyebrow)}</p>`;
  const subtitleHtml =
    section.subtitle === undefined
      ? ""
      : `<p class="cl" data-cms-field="subtitle">${escapeHtml(section.subtitle)}</p>`;
  const updatedHtml =
    section.updatedAt === undefined
      ? ""
      : `<p class="cm csm">Updated ${escapeHtml(section.updatedAt)}</p>`;
  const bodyHtml = markdown.parse(section.markdown, { async: false });

  return `<section${sectionAttrs(section, index, "", variant)}><div class="cw"><article class="cpr">${eyebrowHtml}<${tag} data-cms-field="heading">${escapeHtml(section.heading)}</${tag}>${subtitleHtml}${updatedHtml}${bodyHtml}</article></div></section>`;
}

export function renderSection(section: Section, index: number, ctx: RenderContext): string {
  switch (section.type) {
    case "hero":
      return renderHero(section, index, ctx);
    case "intro":
      return renderIntro(section, index, ctx);
    case "services":
      return renderServices(section, index, ctx);
    case "proof-band":
      return renderProofBand(section, index, ctx);
    case "reviews":
      return renderReviews(section, index, ctx);
    case "values":
      return renderValues(section, index, ctx);
    case "logos":
      return renderLogos(section, index, ctx);
    case "faq":
      return renderFaq(section, index, ctx);
    case "cta-band":
      return renderCtaBand(section, index, ctx);
    case "contact":
      return renderContact(section, index, ctx);
    case "prose":
      return renderProse(section, index, ctx);
  }
}
