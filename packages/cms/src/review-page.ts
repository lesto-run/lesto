import type { SiteCheckReport, SiteFinding } from "./check";
import { BUSINESS_FILE, EDITABLE_EXTENSION, POSTS_DIR, SITE_FILE, THEME_FILE } from "./config";
import { pageKeyToPathname, pageRouteOf, type Files } from "./content";
import type { AffectedRouteLink, FileEdit, PlanView } from "./core";
import {
  ART_DIRECTION_KITS,
  auditPaletteNonThrowing,
  parseColor,
  type ContrastCheck,
  type KitId,
  type ResolvedLayout,
  type ResolvedPalette,
  type ResolvedTypography,
  type ThemeColorsInput,
} from "./design";

export interface ColorChange {
  readonly token: string;
  readonly before: string | null;
  readonly after: string;
  readonly contrastRatio?: number;
  readonly passAA?: boolean;
  readonly passAAA?: boolean;
  readonly contrastPair?: string;
}

export interface DesignChange {
  readonly field: string;
  readonly before: string | null;
  readonly after: string;
}

export interface SectionChange {
  readonly pagePath: string;
  readonly route: string;
  readonly kind: "added" | "removed" | "modified" | "reordered";
  readonly sectionType: string;
  readonly title: string;
  readonly detail: string;
  readonly beforeExcerpt?: string;
  readonly afterExcerpt?: string;
}

export interface BusinessChange {
  readonly field: string;
  readonly before: string | null;
  readonly after: string | null;
}

export interface PostChange {
  readonly path: string;
  readonly change: "added" | "modified" | "deleted";
  readonly title: string;
}

export type SemanticChange =
  | ({ readonly category: "color" } & ColorChange)
  | ({ readonly category: "design" } & DesignChange)
  | ({ readonly category: "section" } & SectionChange)
  | ({ readonly category: "business" } & BusinessChange)
  | ({ readonly category: "post" } & PostChange);

export interface SemanticDiffSummary {
  readonly colorChanges: readonly ColorChange[];
  readonly designChanges: readonly DesignChange[];
  readonly sectionChanges: readonly SectionChange[];
  readonly businessChanges: readonly BusinessChange[];
  readonly postChanges: readonly PostChange[];
  readonly allChanges: readonly SemanticChange[];
}

export interface ReviewPageInput {
  readonly view: PlanView;
  readonly edits: readonly FileEdit[];
  readonly previewLink: string;
  readonly affectedRoutes?: readonly AffectedRouteLink[];
  readonly beforeFiles?: Files;
  readonly afterFiles?: Files;
  readonly checkReport?: SiteCheckReport;
  /** Optional same-origin preview route prefix (e.g. "/api/review-preview/<planId>") for embedded live iframes when available. */
  readonly embeddedPreviewBase?: string;
  readonly embeddedBeforeBase?: string;
}

const FRONTMATTER_PATTERN = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const MAX_EXCERPT_LENGTH = 180;

const PALETTE_TOKEN_ORDER: readonly (keyof ResolvedPalette)[] = [
  "background",
  "foreground",
  "primary",
  "primaryForeground",
  "accent",
  "accentForeground",
  "muted",
  "mutedForeground",
  "card",
  "cardForeground",
  "border",
  "darkBackground",
  "darkForeground",
  "darkMuted",
  "darkBorder",
];

const PALETTE_TOKEN_LABELS: Readonly<Record<string, string>> = {
  background: "Canvas background",
  foreground: "Body text",
  primary: "Primary brand",
  primaryForeground: "Text on primary",
  accent: "Accent",
  accentForeground: "Text on accent",
  muted: "Muted surface",
  mutedForeground: "Muted text",
  card: "Card surface",
  cardForeground: "Card text",
  border: "Border hairline",
  darkBackground: "Dark band surface",
  darkForeground: "Dark band text",
  darkMuted: "Dark band muted",
  darkBorder: "Dark band border",
};

const DESIGN_FIELD_LABELS: Readonly<Record<string, string>> = {
  kit: "Art direction kit",
  headingFont: "Heading font",
  bodyFont: "Body font",
  monoFont: "Mono font",
  scale: "Type scale",
  headingWeight: "Heading weight",
  headingTracking: "Heading tracking",
  headingCase: "Heading case",
  bodyLeading: "Body line height",
  containerWidth: "Container width",
  radius: "Corner radius",
  density: "Spacing density",
  borderStyle: "Border style",
  elevation: "Card elevation",
  headerStyle: "Header style",
  footerStyle: "Footer style",
  sectionRule: "Section divider",
  "brand.logoMediaHash": "Brand logo",
  "brand.logoAlt": "Logo alt text",
  "brand.markText": "Brand mark text",
  "brand.badgeText": "Brand badge",
};

const TYPOGRAPHY_KEYS: readonly (keyof ResolvedTypography)[] = [
  "headingFont",
  "bodyFont",
  "monoFont",
  "scale",
  "headingWeight",
  "headingTracking",
  "headingCase",
  "bodyLeading",
];

const LAYOUT_KEYS: readonly (keyof ResolvedLayout)[] = [
  "containerWidth",
  "radius",
  "density",
  "borderStyle",
  "elevation",
  "headerStyle",
  "footerStyle",
  "sectionRule",
];

const BRAND_KEYS = ["logoMediaHash", "logoAlt", "markText", "badgeText"] as const;

const BUSINESS_SCALAR_KEYS = [
  "businessType",
  "legalName",
  "foundedYear",
  "licenseNumber",
  "phone",
  "email",
  "priceRange",
  "mapEmbedUrl",
] as const;

const SITE_META_KEYS = ["name", "tagline", "seoTitle", "seoDescription", "noindex"] as const;

const SECTION_COPY_PRIORITY = [
  "headline",
  "heading",
  "subheadline",
  "lead",
  "body",
  "subtext",
  "subtitle",
  "markdown",
  "announcement",
  "ratingSummary",
  "eyebrow",
] as const;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function safeExternalHttpUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function safePreviewHref(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return safeExternalHttpUrl(trimmed) ?? "#";
}

function safeCssColor(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "transparent";
  const parsed = parseColor(raw);
  return parsed === null ? "transparent" : parsed.raw;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isKitId(value: unknown): value is KitId {
  return typeof value === "string" && Object.hasOwn(ART_DIRECTION_KITS, value);
}

function safeParseJsonRecord(raw: string | undefined): Record<string, unknown> | null {
  if (raw === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseFrontmatterFields(raw: string | undefined): Record<string, string> {
  if (raw === undefined) return {};
  const match = raw.match(FRONTMATTER_PATTERN);
  if (match === null) return {};
  const block = match[1] ?? "";
  const fields: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const sep = line.indexOf(":");
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim();
    const val = line.slice(sep + 1).trim();
    if (key.length > 0) fields[key] = val;
  }
  return fields;
}

function truncateExcerpt(text: string, maxLength: number = MAX_EXCERPT_LENGTH): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}

function buildThemeColorsInput(doc: Record<string, unknown>): ThemeColorsInput {
  const kitId: KitId = isKitId(doc.kit) ? doc.kit : "craft-trades";
  const kit = ART_DIRECTION_KITS[kitId];
  const rawColors = isPlainRecord(doc.colors) ? doc.colors : {};

  return {
    background: asNonEmptyString(rawColors.background) ?? kit.colors.background,
    foreground: asNonEmptyString(rawColors.foreground) ?? kit.colors.foreground,
    primary: asNonEmptyString(rawColors.primary) ?? kit.colors.primary,
    accent: asNonEmptyString(rawColors.accent) ?? kit.colors.accent,
    primaryForeground:
      asNonEmptyString(rawColors.primaryForeground) ?? kit.colors.primaryForeground,
    accentForeground: asNonEmptyString(rawColors.accentForeground) ?? kit.colors.accentForeground,
    muted: asNonEmptyString(rawColors.muted) ?? kit.colors.muted,
    mutedForeground: asNonEmptyString(rawColors.mutedForeground) ?? kit.colors.mutedForeground,
    card: asNonEmptyString(rawColors.card) ?? kit.colors.card,
    cardForeground: asNonEmptyString(rawColors.cardForeground) ?? kit.colors.cardForeground,
    border: asNonEmptyString(rawColors.border) ?? kit.colors.border,
    darkBackground: asNonEmptyString(rawColors.darkBackground) ?? kit.colors.darkBackground,
    darkForeground: asNonEmptyString(rawColors.darkForeground) ?? kit.colors.darkForeground,
    darkMuted: asNonEmptyString(rawColors.darkMuted) ?? kit.colors.darkMuted,
    darkBorder: asNonEmptyString(rawColors.darkBorder) ?? kit.colors.darkBorder,
  };
}

function findContrastCheckForToken(
  token: keyof ResolvedPalette,
  checks: readonly ContrastCheck[],
): ContrastCheck | undefined {
  const byFg = (fgPath: string, bgPath?: string): ContrastCheck | undefined =>
    checks.find(
      (check) =>
        check.foregroundPath === fgPath &&
        (bgPath === undefined || check.backgroundPath === bgPath),
    );

  switch (token) {
    case "background":
    case "foreground":
      return byFg("colors.foreground", "colors.background");
    case "primary":
    case "primaryForeground":
      return byFg("colors.primaryForeground", "colors.primary");
    case "accent":
    case "accentForeground":
      return byFg("colors.accentForeground", "colors.accent");
    case "muted":
      return byFg("colors.mutedForeground", "colors.muted");
    case "mutedForeground":
      return byFg("colors.mutedForeground", "colors.background");
    case "card":
    case "cardForeground":
      return byFg("colors.cardForeground", "colors.card");
    case "darkBackground":
    case "darkForeground":
      return byFg("colors.darkForeground", "colors.darkBackground");
    case "darkMuted":
      return byFg("colors.darkMuted", "colors.darkBackground");
    case "border":
    case "darkBorder":
      return undefined;
  }
}

function diffColors(
  beforeDoc: Record<string, unknown> | null,
  afterDoc: Record<string, unknown> | null,
): ColorChange[] {
  if (afterDoc === null) return [];

  try {
    const afterAudit = auditPaletteNonThrowing(buildThemeColorsInput(afterDoc), THEME_FILE);
    const beforeAudit =
      beforeDoc === null
        ? null
        : auditPaletteNonThrowing(buildThemeColorsInput(beforeDoc), THEME_FILE);

    const changes: ColorChange[] = [];
    const tokensToCheck: readonly (keyof ResolvedPalette)[] =
      beforeAudit === null
        ? ["background", "foreground", "primary", "accent", "darkBackground", "darkForeground"]
        : PALETTE_TOKEN_ORDER;

    for (const token of tokensToCheck) {
      const beforeVal = beforeAudit === null ? null : beforeAudit.palette[token];
      const afterVal = afterAudit.palette[token];
      if (beforeVal === afterVal) continue;

      const check = findContrastCheckForToken(token, afterAudit.checks);
      changes.push({
        token,
        before: beforeVal,
        after: afterVal,
        ...(check === undefined
          ? {}
          : {
              contrastRatio: Number(check.ratio.toFixed(2)),
              passAA: check.pass,
              passAAA: check.aaa,
              contrastPair: check.pair,
            }),
      });
    }

    return changes;
  } catch {
    // Non-throwing fallback when a colour string is invalid: compare raw strings directly.
    const beforeRaw = isPlainRecord(beforeDoc?.colors) ? beforeDoc.colors : {};
    const afterRaw = isPlainRecord(afterDoc.colors) ? afterDoc.colors : {};
    const keys = [...new Set([...Object.keys(beforeRaw), ...Object.keys(afterRaw)])].toSorted();
    const changes: ColorChange[] = [];
    for (const key of keys) {
      const beforeVal = asNonEmptyString(beforeRaw[key]) ?? null;
      const afterVal = asNonEmptyString(afterRaw[key]);
      if (afterVal !== undefined && beforeVal !== afterVal) {
        changes.push({ token: key, before: beforeVal, after: afterVal });
      }
    }
    return changes;
  }
}

function resolveDesignValues(doc: Record<string, unknown>): Record<string, string | null> {
  const kitId: KitId = isKitId(doc.kit) ? doc.kit : "craft-trades";
  const kit = ART_DIRECTION_KITS[kitId];
  const rawTypo = isPlainRecord(doc.typography) ? doc.typography : {};
  const rawLayout = isPlainRecord(doc.layout) ? doc.layout : {};
  const rawBrand = isPlainRecord(doc.brand) ? doc.brand : {};

  const resolved: Record<string, string | null> = { kit: kitId };

  for (const key of TYPOGRAPHY_KEYS) {
    const val = rawTypo[key];
    resolved[key] = val !== undefined && val !== null ? String(val) : String(kit.typography[key]);
  }

  for (const key of LAYOUT_KEYS) {
    const val = rawLayout[key];
    resolved[key] = val !== undefined && val !== null ? String(val) : String(kit.layout[key]);
  }

  for (const key of BRAND_KEYS) {
    const val = asNonEmptyString(rawBrand[key]);
    resolved[`brand.${key}`] = val ?? null;
  }

  return resolved;
}

function diffDesign(
  beforeDoc: Record<string, unknown> | null,
  afterDoc: Record<string, unknown> | null,
): DesignChange[] {
  if (afterDoc === null) return [];

  if (beforeDoc === null) {
    const changes: DesignChange[] = [];
    const kit = asNonEmptyString(afterDoc.kit);
    if (kit !== undefined) changes.push({ field: "kit", before: null, after: kit });

    const rawTypo = isPlainRecord(afterDoc.typography) ? afterDoc.typography : {};
    for (const key of TYPOGRAPHY_KEYS) {
      const val = rawTypo[key];
      if (val !== undefined && val !== null) {
        changes.push({ field: key, before: null, after: String(val) });
      }
    }

    const rawLayout = isPlainRecord(afterDoc.layout) ? afterDoc.layout : {};
    for (const key of LAYOUT_KEYS) {
      const val = rawLayout[key];
      if (val !== undefined && val !== null) {
        changes.push({ field: key, before: null, after: String(val) });
      }
    }

    const rawBrand = isPlainRecord(afterDoc.brand) ? afterDoc.brand : {};
    for (const key of BRAND_KEYS) {
      const val = asNonEmptyString(rawBrand[key]);
      if (val !== undefined) {
        changes.push({ field: `brand.${key}`, before: null, after: val });
      }
    }

    return changes;
  }

  const beforeVals = resolveDesignValues(beforeDoc);
  const afterVals = resolveDesignValues(afterDoc);
  const fieldOrder = [
    "kit",
    ...TYPOGRAPHY_KEYS,
    ...LAYOUT_KEYS,
    ...BRAND_KEYS.map((key) => `brand.${key}`),
  ];

  const changes: DesignChange[] = [];
  for (const field of fieldOrder) {
    const beforeVal = beforeVals[field] ?? null;
    const afterVal = afterVals[field] ?? null;
    if (beforeVal !== afterVal && afterVal !== null) {
      changes.push({ field, before: beforeVal, after: afterVal });
    }
  }
  return changes;
}

function sectionTypeOf(section: Record<string, unknown>): string {
  return asNonEmptyString(section.type) ?? "section";
}

function sectionTitleOf(section: Record<string, unknown>): string {
  for (const key of ["headline", "heading", "title", "eyebrow"]) {
    const val = asNonEmptyString(section[key]);
    if (val !== undefined) return truncateExcerpt(val, 90);
  }
  const type = sectionTypeOf(section);
  return type.replaceAll("-", " ").replace(/^\w/, (ch) => ch.toUpperCase());
}

function sectionExcerptOf(section: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  for (const key of SECTION_COPY_PRIORITY) {
    const val = asNonEmptyString(section[key]);
    if (val !== undefined) {
      parts.push(val);
      if (parts.length >= 2) break;
    }
  }
  if (parts.length > 0) return truncateExcerpt(parts.join(" — "));

  if (Array.isArray(section.items) && section.items.length > 0) {
    const labels = section.items
      .filter(isPlainRecord)
      .map(
        (item) =>
          asNonEmptyString(item.title) ??
          asNonEmptyString(item.question) ??
          asNonEmptyString(item.quote) ??
          asNonEmptyString(item.name),
      )
      .filter((label): label is string => label !== undefined)
      .slice(0, 3);
    if (labels.length > 0) return truncateExcerpt(labels.join(" · "));
  }

  return undefined;
}

function stringifyConciseValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (isPlainRecord(value)) {
    const label = asNonEmptyString(value.label);
    const href = asNonEmptyString(value.href);
    if (label !== undefined && href !== undefined) return `${label} (${href})`;
    const title =
      asNonEmptyString(value.title) ??
      asNonEmptyString(value.heading) ??
      asNonEmptyString(value.question) ??
      asNonEmptyString(value.quote) ??
      asNonEmptyString(value.name);
    if (title !== undefined) return title;
    const alt = asNonEmptyString(value.alt);
    if (alt !== undefined) return `Image: ${alt}`;
  }
  if (Array.isArray(value)) {
    const summaries = value
      .map((entry) => stringifyConciseValue(entry))
      .filter((entry) => entry.length > 0)
      .slice(0, 3);
    if (summaries.length > 0) {
      return value.length > 3
        ? `${summaries.join(" · ")} (+${value.length - 3} more)`
        : summaries.join(" · ");
    }
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  return JSON.stringify(value);
}

function summarizeArrayEntries(entries: readonly unknown[]): string {
  const summaries = entries
    .map((entry) => {
      if (isPlainRecord(entry)) {
        const quote = asNonEmptyString(entry.quote);
        const author = asNonEmptyString(entry.author);
        if (quote !== undefined && author !== undefined) {
          return `"${quote}" — ${author}`;
        }
      }
      return stringifyConciseValue(entry);
    })
    .filter((entry) => entry.length > 0);
  if (summaries.length === 0) {
    return `${entries.length} item${entries.length === 1 ? "" : "s"}`;
  }
  const preview = summaries.slice(0, 2).join(" · ");
  return summaries.length > 2 ? `${preview} (+${summaries.length - 2} more)` : preview;
}

function diffArrayExcerpts(
  beforeArr: readonly unknown[],
  afterArr: readonly unknown[],
): { readonly beforeExcerpt?: string; readonly afterExcerpt?: string } {
  const beforeCounts = new Map<string, number>();
  for (const item of beforeArr) {
    const key = JSON.stringify(item);
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);
  }
  const added: unknown[] = [];
  const remainingBefore = new Map(beforeCounts);
  for (const item of afterArr) {
    const key = JSON.stringify(item);
    const count = remainingBefore.get(key) ?? 0;
    if (count > 0) {
      remainingBefore.set(key, count - 1);
    } else {
      added.push(item);
    }
  }

  const afterCounts = new Map<string, number>();
  for (const item of afterArr) {
    const key = JSON.stringify(item);
    afterCounts.set(key, (afterCounts.get(key) ?? 0) + 1);
  }
  const removed: unknown[] = [];
  const remainingAfter = new Map(afterCounts);
  for (const item of beforeArr) {
    const key = JSON.stringify(item);
    const count = remainingAfter.get(key) ?? 0;
    if (count > 0) {
      remainingAfter.set(key, count - 1);
    } else {
      removed.push(item);
    }
  }

  if (added.length > 0 && removed.length === 0) {
    return {
      beforeExcerpt: `${beforeArr.length} item${beforeArr.length === 1 ? "" : "s"}`,
      afterExcerpt: truncateExcerpt(`+ ${summarizeArrayEntries(added)}`),
    };
  }
  if (removed.length > 0 && added.length === 0) {
    return {
      beforeExcerpt: truncateExcerpt(`− ${summarizeArrayEntries(removed)}`),
      afterExcerpt: `${afterArr.length} item${afterArr.length === 1 ? "" : "s"}`,
    };
  }
  if (added.length > 0 && removed.length > 0) {
    return {
      beforeExcerpt: truncateExcerpt(summarizeArrayEntries(removed)),
      afterExcerpt: truncateExcerpt(summarizeArrayEntries(added)),
    };
  }
  return {
    beforeExcerpt: truncateExcerpt(stringifyConciseValue(beforeArr)),
    afterExcerpt: truncateExcerpt(stringifyConciseValue(afterArr)),
  };
}

function describeSectionModification(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  movedNote: string | null,
): { detail: string; beforeExcerpt?: string; afterExcerpt?: string } {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => key !== "type",
  );
  const changedKeys: string[] = [];

  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      changedKeys.push(key);
    }
  }

  const labelMap: Readonly<Record<string, string>> = {
    primaryCta: "primary CTA",
    secondaryCta: "secondary CTA",
    cta: "CTA",
    subheadline: "subheadline",
    ratingSummary: "rating summary",
    statCallout: "stat callout",
  };

  const humanKeys = changedKeys.slice(0, 4).map((key) => labelMap[key] ?? key);
  const overflow = changedKeys.length > 4 ? ` (+${changedKeys.length - 4} more)` : "";
  const baseDetail =
    humanKeys.length > 0 ? `Updated ${humanKeys.join(", ")}${overflow}` : "Updated section content";
  const detail = movedNote === null ? baseDetail : `${baseDetail} · ${movedNote}`;

  const primaryCopyKey =
    SECTION_COPY_PRIORITY.find((key) => changedKeys.includes(key)) ?? changedKeys[0];

  if (primaryCopyKey === undefined) {
    return { detail };
  }

  const rawBefore = before[primaryCopyKey];
  const rawAfter = after[primaryCopyKey];
  if (Array.isArray(rawBefore) && Array.isArray(rawAfter)) {
    const arrayDiff = diffArrayExcerpts(rawBefore, rawAfter);
    return {
      detail,
      ...(arrayDiff.beforeExcerpt === undefined || arrayDiff.beforeExcerpt === ""
        ? {}
        : { beforeExcerpt: arrayDiff.beforeExcerpt }),
      ...(arrayDiff.afterExcerpt === undefined || arrayDiff.afterExcerpt === ""
        ? {}
        : { afterExcerpt: arrayDiff.afterExcerpt }),
    };
  }
  const beforeText =
    rawBefore === undefined ? undefined : truncateExcerpt(stringifyConciseValue(rawBefore));
  const afterText =
    rawAfter === undefined ? undefined : truncateExcerpt(stringifyConciseValue(rawAfter));

  return {
    detail,
    ...(beforeText === undefined || beforeText === "" ? {} : { beforeExcerpt: beforeText }),
    ...(afterText === undefined || afterText === "" ? {} : { afterExcerpt: afterText }),
  };
}

function extractSections(doc: Record<string, unknown> | null): Record<string, unknown>[] {
  if (doc === null || !Array.isArray(doc.sections)) return [];
  return doc.sections.filter(isPlainRecord);
}

function diffPageSections(
  pagePath: string,
  route: string,
  beforeSections: readonly Record<string, unknown>[],
  afterSections: readonly Record<string, unknown>[],
): SectionChange[] {
  const matchedBefore = new Set<number>();
  const matchedAfter = new Map<number, number>(); // afterIndex -> beforeIndex

  // Pass 1: match by explicit section id.
  for (let ai = 0; ai < afterSections.length; ai++) {
    const afterSec = afterSections[ai];
    if (afterSec === undefined) continue;
    const afterId = asNonEmptyString(afterSec.id);
    if (afterId === undefined) continue;
    for (let bi = 0; bi < beforeSections.length; bi++) {
      if (matchedBefore.has(bi)) continue;
      const beforeSec = beforeSections[bi];
      if (beforeSec !== undefined && asNonEmptyString(beforeSec.id) === afterId) {
        matchedBefore.add(bi);
        matchedAfter.set(ai, bi);
        break;
      }
    }
  }

  // Pass 2: exact JSON equality (catches pure reorders cleanly).
  for (let ai = 0; ai < afterSections.length; ai++) {
    if (matchedAfter.has(ai)) continue;
    const afterSec = afterSections[ai];
    if (afterSec === undefined) continue;
    const afterJson = JSON.stringify(afterSec);
    for (let bi = 0; bi < beforeSections.length; bi++) {
      if (matchedBefore.has(bi)) continue;
      const beforeSec = beforeSections[bi];
      if (beforeSec !== undefined && JSON.stringify(beforeSec) === afterJson) {
        matchedBefore.add(bi);
        matchedAfter.set(ai, bi);
        break;
      }
    }
  }

  // Pass 3: match by (type, title).
  for (let ai = 0; ai < afterSections.length; ai++) {
    if (matchedAfter.has(ai)) continue;
    const afterSec = afterSections[ai];
    if (afterSec === undefined) continue;
    const afterType = sectionTypeOf(afterSec);
    const afterTitle = sectionTitleOf(afterSec);
    for (let bi = 0; bi < beforeSections.length; bi++) {
      if (matchedBefore.has(bi)) continue;
      const beforeSec = beforeSections[bi];
      if (
        beforeSec !== undefined &&
        sectionTypeOf(beforeSec) === afterType &&
        sectionTitleOf(beforeSec) === afterTitle
      ) {
        matchedBefore.add(bi);
        matchedAfter.set(ai, bi);
        break;
      }
    }
  }

  // Pass 4: match remaining by type in order.
  for (let ai = 0; ai < afterSections.length; ai++) {
    if (matchedAfter.has(ai)) continue;
    const afterSec = afterSections[ai];
    if (afterSec === undefined) continue;
    const afterType = sectionTypeOf(afterSec);
    for (let bi = 0; bi < beforeSections.length; bi++) {
      if (matchedBefore.has(bi)) continue;
      const beforeSec = beforeSections[bi];
      if (beforeSec !== undefined && sectionTypeOf(beforeSec) === afterType) {
        matchedBefore.add(bi);
        matchedAfter.set(ai, bi);
        break;
      }
    }
  }

  // Determine which matched pairs broke relative ordering (moved relative to an earlier surviving section).
  const survivingPairs: Array<{ readonly ai: number; readonly bi: number }> = [];
  for (let ai = 0; ai < afterSections.length; ai++) {
    const bi = matchedAfter.get(ai);
    if (bi !== undefined) survivingPairs.push({ ai, bi });
  }
  const reorderedAfterIndices = new Set<number>();
  let maxSeenBefore = -1;
  for (const pair of survivingPairs) {
    if (pair.bi < maxSeenBefore) {
      reorderedAfterIndices.add(pair.ai);
    } else {
      maxSeenBefore = pair.bi;
    }
  }

  const changes: SectionChange[] = [];

  for (let ai = 0; ai < afterSections.length; ai++) {
    const afterSec = afterSections[ai];
    if (afterSec === undefined) continue;
    const bi = matchedAfter.get(ai);

    if (bi === undefined) {
      const excerpt = sectionExcerptOf(afterSec);
      changes.push({
        pagePath,
        route,
        kind: "added",
        sectionType: sectionTypeOf(afterSec),
        title: sectionTitleOf(afterSec),
        detail: `Added ${sectionTypeOf(afterSec)} section at position ${ai + 1}`,
        ...(excerpt === undefined ? {} : { afterExcerpt: excerpt }),
      });
      continue;
    }

    const beforeSec = beforeSections[bi];
    if (beforeSec === undefined) continue;

    const moved = reorderedAfterIndices.has(ai);
    const movedNote = moved ? `Moved from position ${bi + 1} to ${ai + 1}` : null;
    const isContentModified = JSON.stringify(beforeSec) !== JSON.stringify(afterSec);

    if (isContentModified) {
      const mod = describeSectionModification(beforeSec, afterSec, movedNote);
      changes.push({
        pagePath,
        route,
        kind: "modified",
        sectionType: sectionTypeOf(afterSec),
        title: sectionTitleOf(afterSec),
        detail: mod.detail,
        ...(mod.beforeExcerpt === undefined ? {} : { beforeExcerpt: mod.beforeExcerpt }),
        ...(mod.afterExcerpt === undefined ? {} : { afterExcerpt: mod.afterExcerpt }),
      });
    } else if (moved) {
      const excerpt = sectionExcerptOf(afterSec);
      changes.push({
        pagePath,
        route,
        kind: "reordered",
        sectionType: sectionTypeOf(afterSec),
        title: sectionTitleOf(afterSec),
        detail: movedNote ?? `Reordered to position ${ai + 1}`,
        ...(excerpt === undefined ? {} : { afterExcerpt: excerpt }),
      });
    }
  }

  for (let bi = 0; bi < beforeSections.length; bi++) {
    if (matchedBefore.has(bi)) continue;
    const beforeSec = beforeSections[bi];
    if (beforeSec === undefined) continue;
    const excerpt = sectionExcerptOf(beforeSec);
    changes.push({
      pagePath,
      route,
      kind: "removed",
      sectionType: sectionTypeOf(beforeSec),
      title: sectionTitleOf(beforeSec),
      detail: `Removed ${sectionTypeOf(beforeSec)} section from position ${bi + 1}`,
      ...(excerpt === undefined ? {} : { beforeExcerpt: excerpt }),
    });
  }

  return changes;
}

function diffAllPages(beforeFiles: Files, afterFiles: Files): SectionChange[] {
  const paths = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])]
    .filter((path) => pageRouteOf(path) !== null)
    .toSorted();

  const changes: SectionChange[] = [];
  for (const path of paths) {
    const beforeRaw = beforeFiles[path];
    const afterRaw = afterFiles[path];
    if (beforeRaw === afterRaw) continue;

    const routeKey = pageRouteOf(path);
    if (routeKey === null) continue;
    const route = pageKeyToPathname(routeKey);

    const beforeDoc = safeParseJsonRecord(beforeRaw);
    const afterDoc = safeParseJsonRecord(afterRaw);
    changes.push(
      ...diffPageSections(path, route, extractSections(beforeDoc), extractSections(afterDoc)),
    );
  }
  return changes;
}

function formatAddress(value: unknown): string | null {
  if (!isPlainRecord(value)) return null;
  const parts = [
    asNonEmptyString(value.street),
    asNonEmptyString(value.city),
    asNonEmptyString(value.region),
    asNonEmptyString(value.postalCode),
    asNonEmptyString(value.country),
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join(", ") : null;
}

function formatHours(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const entries = value
    .filter(isPlainRecord)
    .map((entry) => {
      const days = Array.isArray(entry.days)
        ? entry.days.filter((d): d is string => typeof d === "string").join(", ")
        : asNonEmptyString(entry.days);
      const opens = asNonEmptyString(entry.opens);
      const closes = asNonEmptyString(entry.closes);
      const label = asNonEmptyString(entry.label);
      if (days === undefined || opens === undefined || closes === undefined) return label ?? null;
      return `${days} ${opens}–${closes}`;
    })
    .filter((line): line is string => line !== null);
  return entries.length > 0 ? entries.join(" · ") : null;
}

function formatServices(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items = value
    .filter(isPlainRecord)
    .map((svc) => {
      const name = asNonEmptyString(svc.name);
      if (name === undefined) return null;
      const price = asNonEmptyString(svc.price);
      return price === undefined ? name : `${name} (${price})`;
    })
    .filter((item): item is string => item !== null);
  return items.length > 0 ? items.join(", ") : null;
}

function formatSocial(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items = value
    .filter(isPlainRecord)
    .map((item) => {
      const platform = asNonEmptyString(item.platform);
      const url = asNonEmptyString(item.url);
      if (platform !== undefined && url !== undefined) return `${platform}: ${url}`;
      return platform ?? url ?? null;
    })
    .filter((item): item is string => item !== null);
  return items.length > 0 ? items.join(", ") : null;
}

function formatAggregateRating(value: unknown): string | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.rating !== "number" || typeof value.count !== "number") return null;
  return `${value.rating} (${value.count} reviews)`;
}

function formatGeo(value: unknown): string | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.lat !== "number" || typeof value.lng !== "number") return null;
  return `${value.lat}, ${value.lng}`;
}

function formatStringArray(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const strings = value.filter((item): item is string => typeof item === "string");
  return strings.length > 0 ? strings.join(", ") : null;
}

function diffBusiness(beforeFiles: Files, afterFiles: Files): BusinessChange[] {
  const changes: BusinessChange[] = [];

  const beforeBizRaw = beforeFiles[BUSINESS_FILE];
  const afterBizRaw = afterFiles[BUSINESS_FILE];
  if (beforeBizRaw !== afterBizRaw) {
    const beforeDoc = safeParseJsonRecord(beforeBizRaw) ?? {};
    const afterDoc = safeParseJsonRecord(afterBizRaw) ?? {};

    for (const key of BUSINESS_SCALAR_KEYS) {
      const beforeVal =
        beforeDoc[key] !== undefined && beforeDoc[key] !== null ? String(beforeDoc[key]) : null;
      const afterVal =
        afterDoc[key] !== undefined && afterDoc[key] !== null ? String(afterDoc[key]) : null;
      if (beforeVal !== afterVal) {
        changes.push({ field: key, before: beforeVal, after: afterVal });
      }
    }

    const structuredExtractors: readonly (readonly [string, (v: unknown) => string | null])[] = [
      ["address", formatAddress],
      ["geo", formatGeo],
      ["hours", formatHours],
      ["serviceAreas", formatStringArray],
      ["services", formatServices],
      ["social", formatSocial],
      ["aggregateRating", formatAggregateRating],
    ];

    for (const [field, format] of structuredExtractors) {
      const beforeVal = format(beforeDoc[field]);
      const afterVal = format(afterDoc[field]);
      if (beforeVal !== afterVal) {
        changes.push({ field, before: beforeVal, after: afterVal });
      }
    }
  }

  const beforeSiteRaw = beforeFiles[SITE_FILE];
  const afterSiteRaw = afterFiles[SITE_FILE];
  if (beforeSiteRaw !== afterSiteRaw) {
    const beforeFields = parseFrontmatterFields(beforeSiteRaw);
    const afterFields = parseFrontmatterFields(afterSiteRaw);
    for (const key of SITE_META_KEYS) {
      const beforeVal = beforeFields[key] ?? null;
      const afterVal = afterFields[key] ?? null;
      if (beforeVal !== afterVal) {
        changes.push({ field: `site.${key}`, before: beforeVal, after: afterVal });
      }
    }
  }

  return changes;
}

function postTitleFrom(path: string, raw: string | undefined): string {
  const fields = parseFrontmatterFields(raw);
  const title = asNonEmptyString(fields.title);
  if (title !== undefined) return title;
  const slug = path.slice(POSTS_DIR.length, -EDITABLE_EXTENSION.length);
  return slug.replaceAll("-", " ");
}

function diffPosts(beforeFiles: Files, afterFiles: Files): PostChange[] {
  const paths = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])]
    .filter((path) => path.startsWith(POSTS_DIR) && path.endsWith(EDITABLE_EXTENSION))
    .toSorted();

  const changes: PostChange[] = [];
  for (const path of paths) {
    const beforeRaw = beforeFiles[path];
    const afterRaw = afterFiles[path];
    if (beforeRaw === afterRaw) continue;

    if (beforeRaw === undefined && afterRaw !== undefined) {
      changes.push({ path, change: "added", title: postTitleFrom(path, afterRaw) });
    } else if (beforeRaw !== undefined && afterRaw === undefined) {
      changes.push({ path, change: "deleted", title: postTitleFrom(path, beforeRaw) });
    } else {
      changes.push({ path, change: "modified", title: postTitleFrom(path, afterRaw) });
    }
  }
  return changes;
}

/**
 * Pure, non-throwing semantic diff across before/after site files.
 * Produces scannable cards for palette/contrast, typography/layout, page sections, business facts, and posts.
 */
export function computeSemanticDiff(beforeFiles: Files, afterFiles: Files): SemanticDiffSummary {
  const beforeThemeRaw = beforeFiles[THEME_FILE];
  const afterThemeRaw = afterFiles[THEME_FILE];
  const themeChanged = beforeThemeRaw !== afterThemeRaw;

  const beforeThemeDoc = themeChanged ? safeParseJsonRecord(beforeThemeRaw) : null;
  const afterThemeDoc = themeChanged ? safeParseJsonRecord(afterThemeRaw) : null;

  const colorChanges = themeChanged ? diffColors(beforeThemeDoc, afterThemeDoc) : [];
  const designChanges = themeChanged ? diffDesign(beforeThemeDoc, afterThemeDoc) : [];
  const sectionChanges = diffAllPages(beforeFiles, afterFiles);
  const businessChanges = diffBusiness(beforeFiles, afterFiles);
  const postChanges = diffPosts(beforeFiles, afterFiles);

  const allChanges: SemanticChange[] = [
    ...colorChanges.map((item) => ({ category: "color" as const, ...item })),
    ...designChanges.map((item) => ({ category: "design" as const, ...item })),
    ...sectionChanges.map((item) => ({ category: "section" as const, ...item })),
    ...businessChanges.map((item) => ({ category: "business" as const, ...item })),
    ...postChanges.map((item) => ({ category: "post" as const, ...item })),
  ];

  return {
    colorChanges,
    designChanges,
    sectionChanges,
    businessChanges,
    postChanges,
    allChanges,
  };
}

// --- Review Page HTML Rendering ---

function statusBadgeMeta(status: PlanView["status"]): {
  readonly label: string;
  readonly tone: string;
} {
  switch (status) {
    case "planned":
      return { label: "Waiting for approval", tone: "indigo" };
    case "publishing":
      return { label: "Publishing…", tone: "amber" };
    case "published":
      return { label: "Published live", tone: "emerald" };
    case "discarded":
      return { label: "Discarded", tone: "muted" };
  }
}

function statusLine(view: PlanView): string {
  switch (view.status) {
    case "planned":
      return "";
    case "publishing":
      return `Approved. Publishing did not finish yet.${view.publishError === undefined ? "" : ` (${escapeHtml(view.publishError)})`}`;
    case "published":
      return "This change is live.";
    case "discarded":
      return "This plan was dropped. Your site did not change.";
  }
}

function normalizeBasePrefix(base: string | undefined): string | null {
  if (base === undefined) return null;
  const trimmed = base.trim();
  if (trimmed === "") return null;
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function joinEmbeddedRoute(base: string, route: string): string {
  const cleanRoute = route.startsWith("/") ? route : `/${route}`;
  return `${base}${cleanRoute}`;
}

function colorToHexAndName(raw: string): {
  readonly hex: string | null;
  readonly name: string | null;
} {
  const parsed = parseColor(raw);
  if (parsed === null) return { hex: null, name: null };
  const [r, g, b] = parsed.srgb;
  const hex =
    "#" +
    [r, g, b]
      .map((ch) =>
        Math.round(Math.max(0, Math.min(1, ch)) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase();

  const { l, c, h } = parsed;
  if (c < 0.018) {
    if (l >= 0.96) return { hex, name: "Warm White" };
    if (l >= 0.88) return { hex, name: "Soft Ivory" };
    if (l >= 0.72) return { hex, name: "Light Stone" };
    if (l >= 0.5) return { hex, name: "Warm Gray" };
    if (l >= 0.28) return { hex, name: "Charcoal" };
    return { hex, name: "Obsidian" };
  }

  const hue = ((h % 360) + 360) % 360;
  let family = "Slate";
  if (hue < 25 || hue >= 345) family = "Crimson";
  else if (hue < 55) family = "Terracotta";
  else if (hue < 85) family = "Amber";
  else if (hue < 115) family = "Ochre";
  else if (hue < 145) family = "Olive";
  else if (hue < 175) family = "Forest";
  else if (hue < 210) family = "Teal";
  else if (hue < 250) family = "Cobalt";
  else if (hue < 285) family = "Indigo";
  else if (hue < 320) family = "Plum";
  else family = "Rose";

  const tone = l >= 0.82 ? "Pale" : l >= 0.62 ? "Soft" : l >= 0.4 ? "Rich" : "Deep";
  return { hex, name: `${tone} ${family}` };
}

function renderColorSwatchValue(raw: string, muted: boolean): string {
  const safeBg = safeCssColor(raw);
  const info = colorToHexAndName(raw);
  const showRaw = info.hex === null || info.hex.toLowerCase() !== raw.trim().toLowerCase();
  const titleHtml =
    info.name !== null && info.hex !== null
      ? `<span class="color-human"><strong class="color-name">${escapeHtml(info.name)}</strong> <code class="color-hex">${escapeHtml(info.hex)}</code></span>`
      : `<code class="token-val${muted ? " muted-val" : ""}">${escapeHtml(raw)}</code>`;
  const rawHtml =
    showRaw && info.hex !== null ? `<code class="token-val-sub">${escapeHtml(raw)}</code>` : "";
  return `<span class="swatch-pair"><span class="swatch" style="background:${escapeHtml(safeBg)}"></span><span class="swatch-meta">${titleHtml}${rawHtml}</span></span>`;
}

function renderColorChangesCard(colorChanges: readonly ColorChange[]): string {
  if (colorChanges.length === 0) return "";
  const rows = colorChanges
    .map((item) => {
      const label = PALETTE_TOKEN_LABELS[item.token] ?? item.token;
      const contrastBadge =
        item.contrastRatio === undefined
          ? ""
          : item.passAAA === true
            ? `<span class="badge badge-emerald" title="${escapeHtml(item.contrastPair ?? "Contrast")}">AAA ${item.contrastRatio.toFixed(1)}:1</span>`
            : item.passAA === true
              ? `<span class="badge badge-emerald" title="${escapeHtml(item.contrastPair ?? "Contrast")}">AA ${item.contrastRatio.toFixed(1)}:1</span>`
              : `<span class="badge badge-rose" title="${escapeHtml(item.contrastPair ?? "Contrast")}">Low ${item.contrastRatio.toFixed(1)}:1</span>`;

      const beforePart =
        item.before === null
          ? `<span class="swatch-empty">New</span>`
          : renderColorSwatchValue(item.before, true);

      return `<div class="color-row">
  <div class="color-meta">
    <span class="color-label">${escapeHtml(label)}</span>
    <code class="token-key">${escapeHtml(item.token)}</code>
  </div>
  <div class="color-transition">
    ${beforePart}
    <span class="arrow" aria-hidden="true">→</span>
    ${renderColorSwatchValue(item.after, false)}
  </div>
  <div class="color-badge-col">${contrastBadge}</div>
</div>`;
    })
    .join("");

  return `<section class="card" aria-labelledby="heading-palette">
  <div class="card-head">
    <h2 id="heading-palette">Palette &amp; Contrast</h2>
    <span class="pill-count">${colorChanges.length} ${colorChanges.length === 1 ? "colour" : "colours"}</span>
  </div>
  <div class="color-list">${rows}</div>
</section>`;
}

function renderDesignChangesCard(designChanges: readonly DesignChange[]): string {
  if (designChanges.length === 0) return "";
  const pills = designChanges
    .map((item) => {
      const label = DESIGN_FIELD_LABELS[item.field] ?? item.field;
      const beforeHtml =
        item.before === null
          ? `<span class="token-before">default</span>`
          : `<span class="token-before">${escapeHtml(item.before)}</span>`;
      return `<div class="design-pill">
  <span class="design-field">${escapeHtml(label)}</span>
  <span class="design-values">${beforeHtml}<span class="arrow" aria-hidden="true">→</span><strong class="token-after">${escapeHtml(item.after)}</strong></span>
</div>`;
    })
    .join("");

  return `<section class="card" aria-labelledby="heading-design">
  <div class="card-head">
    <h2 id="heading-design">Typography &amp; Layout</h2>
    <span class="pill-count">${designChanges.length} ${designChanges.length === 1 ? "token" : "tokens"}</span>
  </div>
  <div class="design-grid">${pills}</div>
</section>`;
}

function sectionBadgeTone(kind: SectionChange["kind"]): {
  readonly label: string;
  readonly tone: string;
} {
  switch (kind) {
    case "added":
      return { label: "Added", tone: "emerald" };
    case "removed":
      return { label: "Removed", tone: "rose" };
    case "modified":
      return { label: "Modified", tone: "amber" };
    case "reordered":
      return { label: "Reordered", tone: "indigo" };
  }
}

function renderSectionChangesCard(sectionChanges: readonly SectionChange[]): string {
  if (sectionChanges.length === 0) return "";
  const cards = sectionChanges
    .map((item) => {
      const badge = sectionBadgeTone(item.kind);
      const routeLabel = item.route === "/" ? "Home (/)" : item.route;
      const hasExcerpts = item.beforeExcerpt !== undefined || item.afterExcerpt !== undefined;
      const excerptHtml = hasExcerpts
        ? `<div class="excerpt-grid">
  ${item.beforeExcerpt === undefined ? "" : `<div class="excerpt excerpt-before"><span class="excerpt-tag">Before</span><p>${escapeHtml(item.beforeExcerpt)}</p></div>`}
  ${item.afterExcerpt === undefined ? "" : `<div class="excerpt excerpt-after"><span class="excerpt-tag">After</span><p>${escapeHtml(item.afterExcerpt)}</p></div>`}
</div>`
        : "";

      return `<article class="section-change-item">
  <div class="section-change-top">
    <span class="badge badge-${badge.tone}">${badge.label}</span>
    <span class="route-tag">${escapeHtml(routeLabel)}</span>
    <code class="section-type">${escapeHtml(item.sectionType)}</code>
  </div>
  <h3 class="section-change-title">${escapeHtml(item.title)}</h3>
  <p class="section-change-detail">${escapeHtml(item.detail)}</p>
  ${excerptHtml}
</article>`;
    })
    .join("");

  return `<section class="card" aria-labelledby="heading-sections">
  <div class="card-head">
    <h2 id="heading-sections">Section &amp; Copy Changes</h2>
    <span class="pill-count">${sectionChanges.length} ${sectionChanges.length === 1 ? "section" : "sections"}</span>
  </div>
  <div class="section-change-list">${cards}</div>
</section>`;
}

function renderBusinessChangesCard(businessChanges: readonly BusinessChange[]): string {
  if (businessChanges.length === 0) return "";
  const rows = businessChanges
    .map(
      (item) => `<div class="kv-row">
  <span class="kv-field">${escapeHtml(item.field)}</span>
  <div class="kv-diff">
    ${item.before === null ? "" : `<span class="kv-before">${escapeHtml(item.before)}</span>`}
    ${item.before !== null && item.after !== null ? `<span class="arrow" aria-hidden="true">→</span>` : ""}
    ${item.after === null ? `<span class="kv-removed">Removed</span>` : `<span class="kv-after">${escapeHtml(item.after)}</span>`}
  </div>
</div>`,
    )
    .join("");

  return `<section class="card" aria-labelledby="heading-business">
  <div class="card-head">
    <h2 id="heading-business">Business &amp; Site Details</h2>
    <span class="pill-count">${businessChanges.length} ${businessChanges.length === 1 ? "field" : "fields"}</span>
  </div>
  <div class="kv-list">${rows}</div>
</section>`;
}

function renderPostChangesCard(postChanges: readonly PostChange[]): string {
  if (postChanges.length === 0) return "";
  const rows = postChanges
    .map((item) => {
      const tone =
        item.change === "added" ? "emerald" : item.change === "deleted" ? "rose" : "amber";
      const label =
        item.change === "added" ? "Added" : item.change === "deleted" ? "Removed" : "Updated";
      return `<div class="post-row">
  <span class="badge badge-${tone}">${label}</span>
  <div class="post-info">
    <strong>${escapeHtml(item.title)}</strong>
    <code class="post-path">${escapeHtml(item.path)}</code>
  </div>
</div>`;
    })
    .join("");

  return `<section class="card" aria-labelledby="heading-posts">
  <div class="card-head">
    <h2 id="heading-posts">Posts &amp; Articles</h2>
    <span class="pill-count">${postChanges.length} ${postChanges.length === 1 ? "post" : "posts"}</span>
  </div>
  <div class="post-list">${rows}</div>
</section>`;
}

function findingSeverityTone(severity: SiteFinding["severity"]): {
  readonly label: string;
  readonly tone: string;
} {
  switch (severity) {
    case "error":
      return { label: "Error", tone: "rose" };
    case "warning":
      return { label: "Warning", tone: "amber" };
    case "info":
      return { label: "Note", tone: "emerald" };
  }
}

function renderSiteHealthCard(
  checkReport: SiteCheckReport | undefined,
  fallbackWarnings: readonly SiteFinding[] | undefined,
): string {
  if (
    checkReport === undefined &&
    (fallbackWarnings === undefined || fallbackWarnings.length === 0)
  ) {
    return "";
  }

  const findings = checkReport !== undefined ? checkReport.findings : (fallbackWarnings ?? []);
  const score = checkReport?.score;
  const errors =
    checkReport?.summary.errors ?? findings.filter((f) => f.severity === "error").length;
  const warnings =
    checkReport?.summary.warnings ?? findings.filter((f) => f.severity === "warning").length;

  const statusTone = errors > 0 ? "rose" : warnings > 0 ? "amber" : "emerald";
  const statusText =
    errors > 0
      ? `${errors} ${errors === 1 ? "issue" : "issues"} to review`
      : warnings > 0
        ? `${warnings} non-blocking ${warnings === 1 ? "suggestion" : "suggestions"}`
        : "All checks look healthy";

  const scorePill =
    score === undefined
      ? ""
      : `<span class="health-score badge badge-${statusTone}">${score}/100</span>`;

  const itemsHtml =
    findings.length === 0
      ? `<p class="muted">No accessibility, SEO, or conversion issues detected on this version.</p>`
      : `<ul class="finding-list">${findings
          .map((finding) => {
            const sev = findingSeverityTone(finding.severity);
            return `<li class="finding-item">
  <div class="finding-top">
    <span class="badge badge-${sev.tone}">${sev.label}</span>
    <code class="finding-path">${escapeHtml(finding.path)}</code>
  </div>
  <p class="finding-msg">${escapeHtml(finding.message)}</p>
  <p class="finding-hint">${escapeHtml(finding.hint)}</p>
</li>`;
          })
          .join("")}</ul>`;

  return `<section class="card health-card" aria-labelledby="heading-health">
  <div class="card-head">
    <div>
      <h2 id="heading-health">Site Health Check</h2>
      <p class="card-sub">${escapeHtml(statusText)}</p>
    </div>
    ${scorePill}
  </div>
  ${itemsHtml}
</section>`;
}

interface UnifiedDiffOp {
  readonly kind: "ctx" | "add" | "del";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

function computeUnifiedDiff(before: string | null, after: string | null): UnifiedDiffOp[] {
  const a = before === null ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const b = after === null ? [] : after.replace(/\r\n/g, "\n").split("\n");

  if (before === null) {
    return b.map((text, idx) => ({ kind: "add", oldLine: null, newLine: idx + 1, text }));
  }
  if (after === null) {
    return a.map((text, idx) => ({ kind: "del", oldLine: idx + 1, newLine: null, text }));
  }

  // Trim common prefix and suffix first so LCS only runs on the changed core.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const ops: UnifiedDiffOp[] = [];
  for (let i = 0; i < start; i += 1) {
    ops.push({ kind: "ctx", oldLine: i + 1, newLine: i + 1, text: a[i] ?? "" });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n === 0) {
    // identical
  } else if (m * n > 200_000) {
    for (let i = 0; i < m; i += 1) {
      ops.push({ kind: "del", oldLine: start + i + 1, newLine: null, text: midA[i] ?? "" });
    }
    for (let j = 0; j < n; j += 1) {
      ops.push({ kind: "add", oldLine: null, newLine: start + j + 1, text: midB[j] ?? "" });
    }
  } else {
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[i * stride + j] = (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + (j + 1)] ?? 0;
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({
          kind: "ctx",
          oldLine: start + i + 1,
          newLine: start + j + 1,
          text: midA[i] ?? "",
        });
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
        ops.push({ kind: "del", oldLine: start + i + 1, newLine: null, text: midA[i] ?? "" });
        i += 1;
      } else {
        ops.push({ kind: "add", oldLine: null, newLine: start + j + 1, text: midB[j] ?? "" });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ kind: "del", oldLine: start + i + 1, newLine: null, text: midA[i] ?? "" });
      i += 1;
    }
    while (j < n) {
      ops.push({ kind: "add", oldLine: null, newLine: start + j + 1, text: midB[j] ?? "" });
      j += 1;
    }
  }

  for (let i = endA + 1, j = endB + 1; i < a.length && j < b.length; i += 1, j += 1) {
    ops.push({ kind: "ctx", oldLine: i + 1, newLine: j + 1, text: a[i] ?? "" });
  }

  return ops;
}

function renderUnifiedDiffHtml(ops: readonly UnifiedDiffOp[]): string {
  const CONTEXT = 3;
  const keep = new Uint8Array(ops.length);
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]?.kind !== "ctx") {
      const from = Math.max(0, idx - CONTEXT);
      const to = Math.min(ops.length - 1, idx + CONTEXT);
      for (let k = from; k <= to; k += 1) keep[k] = 1;
    }
  }

  const rows: string[] = [];
  let hiddenCount = 0;
  const flushHidden = (): void => {
    if (hiddenCount > 0) {
      rows.push(
        `<tr class="ud-gap-row"><td colspan="3" class="ud-gap">··· ${hiddenCount} unchanged ${hiddenCount === 1 ? "line" : "lines"} ···</td></tr>`,
      );
      hiddenCount = 0;
    }
  };

  for (let idx = 0; idx < ops.length; idx += 1) {
    const op = ops[idx];
    if (op === undefined) continue;
    if (keep[idx] !== 1) {
      hiddenCount += 1;
      continue;
    }
    flushHidden();
    const mark = op.kind === "add" ? "+" : op.kind === "del" ? "−" : " ";
    const ln = op.kind === "del" ? op.oldLine : op.newLine;
    rows.push(
      `<tr class="ud-row ud-${op.kind}"><td class="ud-ln">${ln === null ? "" : String(ln)}</td><td class="ud-sig">${mark}</td><td class="ud-txt">${escapeHtml(op.text)}</td></tr>`,
    );
  }
  flushHidden();

  if (rows.length === 0) {
    return `<p class="muted" style="margin:0">No line differences.</p>`;
  }
  return `<div class="ud-wrap" role="region" aria-label="Unified file diff"><table class="ud-code"><tbody>${rows.join("")}</tbody></table></div>`;
}

function renderRawFileEdit(edit: FileEdit): string {
  const tone = edit.change === "added" ? "emerald" : edit.change === "deleted" ? "rose" : "amber";
  const ops = computeUnifiedDiff(edit.before, edit.after);
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.kind === "add") added += 1;
    else if (op.kind === "del") removed += 1;
  }

  const bodyHtml =
    edit.after === null
      ? `<p class="raw-removed">This file is removed.</p>${renderUnifiedDiffHtml(ops)}`
      : renderUnifiedDiffHtml(ops);

  return `<details class="diff-file">
  <summary>
    <span class="diff-summary-left">
      <span class="badge badge-${tone}">${escapeHtml(edit.change)}</span>
      <code class="diff-path">${escapeHtml(edit.path)}</code>
    </span>
    <span class="diff-delta" aria-label="${added} lines added, ${removed} lines removed">
      ${added > 0 ? `<span class="delta-add">+${added}</span>` : ""}
      ${removed > 0 ? `<span class="delta-del">-${removed}</span>` : ""}
    </span>
  </summary>
  <div class="diff-body">${bodyHtml}</div>
</details>`;
}

interface RouteStageEntry {
  readonly route: string;
  readonly label: string;
  readonly previewLink: string;
  readonly embeddedAfter: string;
  readonly embeddedBefore: string | null;
}

function buildRouteEntries(input: ReviewPageInput): RouteStageEntry[] {
  const embeddedAfterBase = normalizeBasePrefix(input.embeddedPreviewBase);
  const embeddedBeforeBase = normalizeBasePrefix(input.embeddedBeforeBase);
  const liveOrigin = safeExternalHttpUrl(input.view.productionUrl);

  const rawRoutes: readonly AffectedRouteLink[] =
    input.affectedRoutes !== undefined && input.affectedRoutes.length > 0
      ? input.affectedRoutes
      : [{ route: "/", label: "Home (/)", previewLink: input.previewLink }];

  return rawRoutes.map((entry) => {
    const safeLink = safePreviewHref(entry.previewLink);
    const embeddedAfter =
      embeddedAfterBase !== null ? joinEmbeddedRoute(embeddedAfterBase, entry.route) : safeLink;
    const embeddedBefore =
      embeddedBeforeBase !== null
        ? joinEmbeddedRoute(embeddedBeforeBase, entry.route)
        : liveOrigin !== null
          ? new URL(entry.route, liveOrigin).toString()
          : null;

    return {
      route: entry.route,
      label: entry.label,
      previewLink: safeLink,
      embeddedAfter,
      embeddedBefore,
    };
  });
}

const REVIEW_STYLE = `
*,*::before,*::after{box-sizing:border-box}
:root{
  --ground:#fafaf8;
  --surface:#ffffff;
  --recessed:#f3f2ed;
  --ink:#141413;
  --muted:#5c5b57;
  --line:#e6e5df;
  --line-strong:#d4d2c9;
  --emerald:#15803d;
  --emerald-bg:#ecfdf5;
  --emerald-line:#bbf7d0;
  --amber:#b45309;
  --amber-bg:#fffbeb;
  --amber-line:#fde68a;
  --rose:#be123c;
  --rose-bg:#fff1f2;
  --rose-line:#fecdd3;
  --indigo:#4338ca;
  --indigo-hover:#3730a3;
  --indigo-bg:#eef2ff;
  --indigo-line:#c7d2fe;
  --radius:14px;
  --radius-sm:9px;
  --shadow:0 1px 2px rgba(20,20,19,.04),0 4px 14px rgba(20,20,19,.03);
}
html,body{margin:0;padding:0;background:var(--ground);color:var(--ink);font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased;overflow-x:clip}
a{color:var(--indigo);text-decoration-thickness:1px;text-underline-offset:2px}
code,pre{font-family:ui-monospace,"SFMono-Regular",Menlo,Monaco,Consolas,monospace}

.shell{max-width:1240px;margin:0 auto;padding:18px 16px 156px}
@media(min-width:960px){.shell{padding:28px 28px 64px}}

/* Top Editorial Header */
.hero-header{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:20px;box-shadow:var(--shadow);margin-bottom:20px}
@media(min-width:768px){.hero-header{padding:26px 28px}}
.header-meta{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
.header-meta-left{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.header-meta-right{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.plan-id-chip{font-size:.75rem;color:var(--muted);background:var(--recessed);border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-variant-numeric:tabular-nums}
.status-pill{display:inline-flex;align-items:center;gap:7px;font-size:.78rem;font-weight:600;padding:4px 11px;border-radius:999px;border:1px solid transparent}
.status-dot{width:7px;height:7px;border-radius:999px;background:currentColor}
.status-pill-indigo{color:var(--indigo);background:var(--indigo-bg);border-color:var(--indigo-line)}
.status-pill-amber{color:var(--amber);background:var(--amber-bg);border-color:var(--amber-line)}
.status-pill-emerald{color:var(--emerald);background:var(--emerald-bg);border-color:var(--emerald-line)}
.status-pill-muted{color:var(--muted);background:var(--recessed);border-color:var(--line-strong)}
.hero-header h1{margin:0 0 12px;font-size:clamp(1.35rem,2.4vw,1.85rem);line-height:1.2;letter-spacing:-0.02em;font-weight:700}
.change-summary{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.change-summary li{position:relative;padding-left:20px;color:var(--ink);font-size:.96rem}
.change-summary li::before{content:"";position:absolute;left:0;top:.58em;width:7px;height:7px;border-radius:999px;background:var(--indigo)}

.btn-studio{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:7px 14px;border-radius:999px;background:var(--indigo-bg);color:var(--indigo);border:1px solid var(--indigo-line);font-size:.84rem;font-weight:600;text-decoration:none;transition:background .15s ease,border-color .15s ease}
.btn-studio:hover{background:#e0e7ff;border-color:#a5b4fc}
.btn-live-link{display:inline-flex;align-items:center;gap:5px;min-height:44px;padding:7px 13px;border-radius:999px;background:var(--surface);color:var(--muted);border:1px solid var(--line);font-size:.82rem;font-weight:500;text-decoration:none}
.btn-live-link:hover{color:var(--ink);border-color:var(--line-strong)}

/* Interactive Preview Stage */
.stage-card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);margin-bottom:22px;overflow:hidden}
.stage-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line);background:var(--surface)}
@media(min-width:768px){.stage-toolbar{padding:14px 20px}}
.device-tabs{display:inline-flex;flex-wrap:nowrap;gap:4px;background:var(--recessed);padding:4px;border-radius:10px;border:1px solid var(--line);max-width:100%}
.device-tab{appearance:none;border:0;background:transparent;color:var(--muted);font:inherit;font-size:.82rem;font-weight:600;min-height:38px;padding:6px 12px;border-radius:7px;cursor:pointer;font-variant-numeric:tabular-nums;transition:background .15s ease,color .15s ease;white-space:nowrap}
.device-tab:hover{color:var(--ink)}
.device-tab[aria-selected="true"]{background:var(--surface);color:var(--ink);box-shadow:0 1px 2px rgba(20,20,19,.08)}
@media(max-width:639px){
  .device-tabs{display:grid;grid-template-columns:repeat(3,1fr);width:100%}
  .device-tab{min-height:44px;padding:6px;font-size:.76rem;line-height:1.2;white-space:normal;text-align:center}
  .btn-preview{width:100%}
}

.btn-preview{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:8px 14px;border-radius:9px;border:1px solid var(--ink);background:var(--surface);color:var(--ink);font-size:.86rem;font-weight:600;text-decoration:none;white-space:nowrap;transition:background .15s ease,color .15s ease}
.btn-preview:hover{background:var(--ink);color:#fff}

.route-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--line);background:#fcfcfa;overflow-x:auto;-webkit-overflow-scrolling:touch}
@media(min-width:768px){.route-bar{padding:10px 20px}}
.route-bar-label{font-size:.75rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);flex:0 0 auto}
.route-pill-wrap{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:999px;background:var(--surface);flex:0 0 auto;overflow:hidden}
.route-pill-wrap[data-active="true"]{border-color:var(--indigo);background:var(--indigo-bg)}
.route-pill-btn{appearance:none;border:0;background:transparent;color:var(--ink);font:inherit;font-size:.82rem;font-weight:600;min-height:38px;padding:5px 10px 5px 12px;cursor:pointer;white-space:nowrap}
.route-pill-wrap[data-active="true"] .route-pill-btn{color:var(--indigo)}
.route-pill-ext{display:inline-flex;align-items:center;justify-content:center;min-height:38px;min-width:34px;padding:5px 10px 5px 6px;font-size:.8rem;color:var(--muted);text-decoration:none;border-left:1px solid var(--line)}
.route-pill-wrap[data-active="true"] .route-pill-ext{border-left-color:var(--indigo-line);color:var(--indigo)}
.route-pill-ext:hover{color:var(--ink)}
@media(max-width:959px){.route-pill-btn,.route-pill-ext,.frame-ext-link{min-height:44px}}

.stage-canvas{background:var(--recessed);padding:10px;min-height:460px}
@media(min-width:768px){.stage-canvas{padding:22px}}
.stage-single{display:flex;justify-content:center;width:100%}
.device-frame{background:var(--surface);border:1px solid var(--line-strong);border-radius:14px;overflow:hidden;box-shadow:0 8px 28px rgba(20,20,19,.07);width:100%;max-width:390px}
.device-frame[data-mode="desktop"]{max-width:100%}
.frame-chrome{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 12px;min-height:40px;background:#f7f6f2;border-bottom:1px solid var(--line);font-size:.76rem;color:var(--muted)}
.frame-dots{display:inline-flex;gap:5px;flex:0 0 auto}
.frame-dots span{width:8px;height:8px;border-radius:999px;background:#d7d5cc}
.frame-url{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center;font-family:ui-monospace,Menlo,monospace;color:var(--muted)}
.frame-ext-link{display:inline-flex;align-items:center;flex:0 0 auto;font-size:.78rem;font-weight:600;color:var(--indigo);text-decoration:none}
.frame-viewport{position:relative;width:100%;height:560px;overflow:hidden;background:#fff}
.frame-viewport iframe{display:block;border:0;width:100%;height:100%;background:#fff;transform-origin:top left}
.device-frame[data-mode="desktop"] .frame-viewport{height:600px}

.stage-split{display:grid;grid-template-columns:1fr;gap:14px;width:100%}
@media(min-width:860px){.stage-split{grid-template-columns:1fr 1fr}}
.stage-split[hidden],.stage-single[hidden]{display:none}
.split-pane{background:var(--surface);border:1px solid var(--line-strong);border-radius:12px;overflow:hidden;min-width:0;display:flex;flex-direction:column}
.split-pane-head{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#f7f6f2;border-bottom:1px solid var(--line);font-size:.8rem;font-weight:600}
.split-viewport{position:relative;width:100%;height:520px;background:#fff;overflow:hidden}
.split-viewport iframe{display:block;border:0;width:100%;height:100%;background:#fff;transform-origin:top left}
.split-empty{padding:36px 20px;text-align:center;color:var(--muted);font-size:.9rem}

.stage-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:11px 16px;border-top:1px solid var(--line);background:var(--surface);font-size:.82rem;color:var(--muted)}
@media(min-width:768px){.stage-foot{padding:11px 20px}}

/* Main 2-column content layout */
.workspace-grid{display:grid;grid-template-columns:1fr;gap:20px;align-items:start}
@media(min-width:960px){.workspace-grid{grid-template-columns:minmax(0,1.65fr) minmax(300px,1fr);gap:24px}}
.main-col,.side-col{display:grid;gap:18px;min-width:0}
@media(min-width:960px){.side-col{position:sticky;top:20px}}

/* Cards */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:18px;box-shadow:var(--shadow);min-width:0}
@media(min-width:768px){.card{padding:22px}}
.card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px}
.card h2{margin:0;font-size:1.05rem;font-weight:700;letter-spacing:-0.01em}
.card-sub{margin:3px 0 0;font-size:.84rem;color:var(--muted)}
.pill-count{font-size:.76rem;font-weight:600;color:var(--muted);background:var(--recessed);border:1px solid var(--line);border-radius:999px;padding:2px 9px;white-space:nowrap;font-variant-numeric:tabular-nums}

/* Badges */
.badge{display:inline-flex;align-items:center;gap:4px;font-size:.73rem;font-weight:700;letter-spacing:.01em;padding:3px 8px;border-radius:999px;border:1px solid transparent;white-space:nowrap;font-variant-numeric:tabular-nums}
.badge-emerald{color:var(--emerald);background:var(--emerald-bg);border-color:var(--emerald-line)}
.badge-amber{color:var(--amber);background:var(--amber-bg);border-color:var(--amber-line)}
.badge-rose{color:var(--rose);background:var(--rose-bg);border-color:var(--rose-line)}
.badge-indigo{color:var(--indigo);background:var(--indigo-bg);border-color:var(--indigo-line)}
.badge-muted{color:var(--muted);background:var(--recessed);border-color:var(--line-strong)}

/* Palette & Contrast Card */
.color-list{display:grid;gap:10px}
.color-row{display:grid;grid-template-columns:1fr;gap:10px;padding:12px 14px;border:1px solid var(--line);border-radius:var(--radius-sm);background:#fcfcfa}
@media(min-width:680px){.color-row{grid-template-columns:minmax(115px,.85fr) minmax(0,2.5fr) auto;align-items:center;gap:12px}}
.color-meta{display:flex;flex-direction:column;min-width:0}
.color-label{font-size:.88rem;font-weight:600;color:var(--ink)}
.token-key{font-size:.73rem;color:var(--muted)}
.color-transition{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;min-width:0}
@media(min-width:680px){.color-transition{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:8px}}
.swatch-pair{display:inline-flex;align-items:center;gap:8px;min-width:0}
.swatch{width:24px;height:24px;border-radius:7px;border:1px solid rgba(20,20,19,.18);flex:0 0 auto;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
.swatch-meta{display:flex;flex-direction:column;gap:1px;min-width:0;line-height:1.25}
.color-human{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:4px}
.color-name{font-size:.8rem;font-weight:600;color:var(--ink);white-space:nowrap}
.color-hex{font-size:.71rem;color:var(--muted);background:var(--recessed);padding:1px 4px;border-radius:4px}
.token-val-sub{font-size:.67rem;color:var(--muted);opacity:.85;white-space:nowrap}
.swatch-empty{font-size:.76rem;font-weight:600;color:var(--emerald);background:var(--emerald-bg);padding:2px 7px;border-radius:6px}
.token-val{font-size:.76rem;color:var(--ink);word-break:break-all}
.muted-val{color:var(--muted)}
.arrow{color:var(--muted);font-weight:600}
.color-badge-col{display:flex;justify-content:flex-start}
@media(min-width:680px){.color-badge-col{justify-content:flex-end}}

/* Typography & Layout Card */
.design-grid{display:grid;grid-template-columns:1fr;gap:8px}
@media(min-width:560px){.design-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.design-pill{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-sm);background:#fcfcfa;min-width:0}
.design-field{font-size:.76rem;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.design-values{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:.86rem}
.token-before{color:var(--muted);text-decoration:line-through;background:var(--recessed);padding:1px 7px;border-radius:6px;font-family:ui-monospace,Menlo,monospace;font-size:.79rem}
.token-after{color:var(--ink);background:var(--indigo-bg);border:1px solid var(--indigo-line);padding:1px 7px;border-radius:6px;font-family:ui-monospace,Menlo,monospace;font-size:.79rem}

/* Section & Copy Changes */
.section-change-list{display:grid;gap:12px}
.section-change-item{border:1px solid var(--line);border-radius:var(--radius-sm);padding:14px;background:#fcfcfa;min-width:0}
.section-change-top{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px}
.route-tag{font-size:.75rem;font-weight:600;color:var(--ink);background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:2px 7px}
.section-type{font-size:.74rem;color:var(--muted);background:var(--recessed);padding:2px 7px;border-radius:6px}
.section-change-title{margin:0 0 4px;font-size:.95rem;font-weight:700;color:var(--ink)}
.section-change-detail{margin:0;font-size:.84rem;color:var(--muted)}
.excerpt-grid{display:grid;grid-template-columns:1fr;gap:8px;margin-top:10px}
@media(min-width:640px){.excerpt-grid{grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}}
.excerpt{padding:9px 11px;border-radius:8px;border:1px solid var(--line);font-size:.84rem;min-width:0}
.excerpt p{margin:3px 0 0;word-wrap:break-word}
.excerpt-tag{font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
.excerpt-before{background:var(--rose-bg);border-color:var(--rose-line)}
.excerpt-before .excerpt-tag{color:var(--rose)}
.excerpt-after{background:var(--emerald-bg);border-color:var(--emerald-line)}
.excerpt-after .excerpt-tag{color:var(--emerald)}

/* Business & Post Lists */
.kv-list,.post-list{display:grid;gap:8px}
.kv-row{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-sm);background:#fcfcfa}
.kv-field{font-size:.76rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
.kv-diff{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:.86rem}
.kv-before{color:var(--muted);text-decoration:line-through}
.kv-after{color:var(--ink);font-weight:600}
.kv-removed{color:var(--rose);font-weight:600}
.post-row{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-sm);background:#fcfcfa}
.post-info{display:flex;flex-direction:column;min-width:0}
.post-path{font-size:.75rem;color:var(--muted);word-break:break-all}

/* Site Health Card */
.finding-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.finding-item{padding:11px 12px;border:1px solid var(--line);border-radius:var(--radius-sm);background:#fcfcfa}
.finding-top{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:5px}
.finding-path{font-size:.73rem;color:var(--muted);word-break:break-all}
.finding-msg{margin:0 0 3px;font-size:.85rem;color:var(--ink);font-weight:500}
.finding-hint{margin:0;font-size:.8rem;color:var(--muted)}

/* Collapsible Raw Exact Diff */
.diff-list{display:grid;gap:8px;min-width:0}
details.diff-file{border:1px solid var(--line);border-radius:var(--radius-sm);background:#fcfcfa;overflow:hidden;min-width:0}
details.diff-file summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px;padding:10px 13px;font-size:.85rem;user-select:none}
details.diff-file summary::-webkit-details-marker{display:none}
details.diff-file[open] summary{border-bottom:1px solid var(--line);background:var(--surface)}
.diff-summary-left{display:flex;align-items:center;gap:8px;min-width:0}
.diff-path{font-size:.8rem;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diff-delta{display:inline-flex;gap:6px;font-family:ui-monospace,Menlo,monospace;font-size:.76rem;font-weight:700;flex:0 0 auto}
.delta-add{color:var(--emerald)}
.delta-del{color:var(--rose)}
.diff-body{padding:10px;display:grid;gap:8px;background:var(--surface);min-width:0}
.ud-wrap{border:1px solid var(--line);border-radius:8px;overflow:auto;max-height:360px;background:#fbfbfa;max-width:100%}
.ud-code{width:100%;border-collapse:collapse;font-family:ui-monospace,"SFMono-Regular",Menlo,Monaco,Consolas,monospace;font-size:.75rem;line-height:1.5}
.ud-row.ud-add{background:#ecfdf5}
.ud-row.ud-del{background:#fff1f2}
.ud-ln,.ud-sig,.ud-txt{padding:1px 6px;vertical-align:top}
.ud-ln{width:40px;min-width:40px;text-align:right;color:var(--muted);opacity:.65;user-select:none;border-right:1px solid var(--line);font-variant-numeric:tabular-nums}
.ud-sig{width:20px;min-width:20px;text-align:center;font-weight:700;user-select:none}
.ud-add .ud-sig{color:var(--emerald)}
.ud-del .ud-sig{color:var(--rose)}
.ud-txt{white-space:pre;color:var(--ink);padding-right:12px}
.ud-gap{padding:5px 14px;font-family:ui-monospace,Menlo,monospace;font-size:.72rem;color:var(--muted);background:var(--recessed);border-top:1px solid var(--line);border-bottom:1px solid var(--line);text-align:left}
.raw-removed{margin:0;font-size:.84rem;color:var(--rose);font-weight:600}

/* Sticky Mobile-First Passkey Approve Dock */
.approve-dock{background:var(--surface);border:1px solid var(--line-strong);border-radius:var(--radius);padding:18px;box-shadow:var(--shadow)}
@media(max-width:959px){
  .approve-dock{
    position:fixed;left:0;right:0;bottom:0;z-index:40;
    border-radius:16px 16px 0 0;border-left:0;border-right:0;border-bottom:0;
    padding:14px 16px calc(14px + env(safe-area-inset-bottom,0px));
    box-shadow:0 -6px 24px rgba(20,20,19,.12);
    background:rgba(255,255,255,.97);backdrop-filter:blur(10px);
  }
}
.approve-title{margin:0 0 4px;font-size:.98rem;font-weight:700}
@media(max-width:959px){.approve-title{display:none}}
.btn-approve{width:100%;appearance:none;border:0;border-radius:10px;padding:13px 16px;font:inherit;font-size:.98rem;font-weight:700;background:var(--indigo);color:#fff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:background .15s ease,transform .05s ease}
.btn-approve:hover:not(:disabled){background:var(--indigo-hover)}
.btn-approve:active:not(:disabled){transform:translateY(1px)}
.btn-approve:disabled{opacity:.55;cursor:not-allowed}
#status{margin:10px 0 0;font-size:.88rem;font-weight:600;min-height:1.25em}
#status:empty{margin-top:0;min-height:0}
#status[data-state="published"]{color:var(--emerald)}
#status[data-state="refused"]{color:var(--rose)}
#status[data-state="pending"],#status[data-state="publishing"]{color:var(--amber)}
#status[data-state="discarded"]{color:var(--muted)}
.security-note{margin:10px 0 0;font-size:.77rem;color:var(--muted);display:flex;align-items:center;gap:6px}
.published-followup{margin-top:12px;padding-top:12px;border-top:1px solid var(--line);display:grid;gap:8px}
.published-followup[hidden]{display:none}
.btn-live-primary{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:10px 14px;border-radius:9px;background:var(--emerald);color:#fff;font-size:.9rem;font-weight:700;text-decoration:none}
.btn-live-primary:hover{background:#166534}
.undo-hint{margin:0;font-size:.8rem;color:var(--muted)}
.muted{color:var(--muted);font-size:.88rem}
`;

const WEBAUTHN_AND_STAGE_HELPERS = `
async function postJson(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const json = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(json.message ?? "refused"), {
      code: json.refused,
      status: response.status,
    });
  }
  return json;
}
async function assertWith(options) {
  const credential = await navigator.credentials.get({
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
  });
  return credential.toJSON();
}
function setStatus(text, state) {
  const node = document.getElementById("status");
  if (!node) return;
  node.textContent = text;
  node.dataset.state = state;
}
`;

/**
 * Renders the self-contained `/review/:planId` HTML experience with:
 * - Responsive preview switcher (Mobile 390px, Desktop 1440px, Split Before vs. After)
 * - Affected route pills & signed external preview links
 * - Visual semantic change cards (palette/contrast, typography/layout, sections, business, posts)
 * - Non-blocking site health (`site_check`) insights
 * - Collapsible raw exact diffs
 * - Sticky mobile-first passkey approval bar wired to the exact CMS approve/retry APIs
 */
export function renderReviewPage(input: ReviewPageInput): string {
  const { view, edits, previewLink } = input;
  const isUndo = view.kind === "undo";
  const badge = statusBadgeMeta(view.status);
  const safeMainPreviewLink = safePreviewHref(previewLink);
  const safeProductionUrl = safeExternalHttpUrl(view.productionUrl);
  const studioUrl = `/studio?planId=${encodeURIComponent(view.planId)}`;

  const semanticDiff =
    input.beforeFiles !== undefined || input.afterFiles !== undefined
      ? computeSemanticDiff(input.beforeFiles ?? {}, input.afterFiles ?? {})
      : null;

  const routeEntries = buildRouteEntries(input);
  const firstRoute = routeEntries[0] ?? {
    route: "/",
    label: "Home (/)",
    previewLink: safeMainPreviewLink,
    embeddedAfter: safeMainPreviewLink,
    embeddedBefore: safeProductionUrl,
  };

  const changesListHtml = view.changes.map((change) => `<li>${escapeHtml(change)}</li>`).join("");

  const routePillsHtml = routeEntries
    .map(
      (
        entry,
        index,
      ) => `<span class="route-pill-wrap" data-route-wrap="${index}" data-active="${index === 0 ? "true" : "false"}">
  <button type="button" class="route-pill-btn" data-route-index="${index}">${escapeHtml(entry.label)}</button>
  <a class="route-pill-ext" href="${escapeHtml(entry.previewLink)}" target="_blank" rel="noopener" title="Open ${escapeHtml(entry.label)} preview in new tab" aria-label="Open ${escapeHtml(entry.label)} preview in new tab">↗</a>
</span>`,
    )
    .join("");

  const semanticSectionsHtml =
    semanticDiff === null
      ? ""
      : [
          renderColorChangesCard(semanticDiff.colorChanges),
          renderDesignChangesCard(semanticDiff.designChanges),
          renderSectionChangesCard(semanticDiff.sectionChanges),
          renderBusinessChangesCard(semanticDiff.businessChanges),
          renderPostChangesCard(semanticDiff.postChanges),
        ].join("");

  const siteHealthHtml = renderSiteHealthCard(input.checkReport, view.warnings);

  const rawEditsHtml =
    edits.length === 0
      ? `<p class="muted">No raw file diffs recorded for this plan.</p>`
      : `<div class="diff-list">${edits.map(renderRawFileEdit).join("")}</div>`;

  const actionButtonHtml =
    view.status === "planned"
      ? `<button id="approve" class="btn-approve" type="button">${isUndo ? "Approve undo" : "Approve and publish"}</button>`
      : view.status === "publishing"
        ? `<button id="retry" class="btn-approve" type="button">Try publishing again</button>`
        : "";

  const liveSiteFollowupHidden = view.status === "published" ? "" : " hidden";
  const liveSiteAnchor =
    safeProductionUrl === null
      ? ""
      : `<a class="btn-live-primary" href="${escapeHtml(safeProductionUrl)}" target="_blank" rel="noopener">View live site ↗</a>`;

  const splitBeforeHtml =
    firstRoute.embeddedBefore === null
      ? `<div id="split-before-empty" class="split-empty">Live comparison iframe unavailable.${safeProductionUrl === null ? "" : ` <a href="${escapeHtml(safeProductionUrl)}" target="_blank" rel="noopener">Open live site ↗</a>`}</div><iframe id="preview-iframe-before" title="Before (Live)" hidden></iframe>`
      : `<div id="split-before-empty" class="split-empty" hidden>Live comparison iframe unavailable.</div><iframe id="preview-iframe-before" title="Before (Live)" src="${escapeHtml(firstRoute.embeddedBefore)}"></iframe>`;

  const shortPlanId = view.planId.slice(0, 8);
  const titleText = isUndo ? "Undo the last change?" : "Your AI wants to change your site";
  const pageTitle = isUndo ? "Undo the last change" : "Review a change";

  const body = `<div class="shell">
  <header class="hero-header">
    <div class="header-meta">
      <div class="header-meta-left">
        <span id="header-status-pill" class="status-pill status-pill-${badge.tone}"><span class="status-dot" aria-hidden="true"></span><span id="header-status-text">${escapeHtml(badge.label)}</span></span>
        <span class="plan-id-chip">Plan ${escapeHtml(shortPlanId)}</span>
        <span class="plan-id-chip">${edits.length} ${edits.length === 1 ? "file" : "files"}</span>
      </div>
      <div class="header-meta-right">
        <a class="btn-studio" href="${escapeHtml(studioUrl)}">Tweak in Studio</a>
        ${safeProductionUrl === null ? "" : `<a class="btn-live-link" href="${escapeHtml(safeProductionUrl)}" target="_blank" rel="noopener">Live site ↗</a>`}
      </div>
    </div>
    <h1>${titleText}</h1>
    <ul class="change-summary">${changesListHtml}</ul>
  </header>

  <section class="stage-card" aria-label="Interactive site preview">
    <div class="stage-toolbar">
      <div class="device-tabs" role="tablist" aria-label="Preview viewport">
        <button type="button" class="device-tab" role="tab" aria-selected="true" data-device="mobile" data-viewport="390">Mobile 390 px</button>
        <button type="button" class="device-tab" role="tab" aria-selected="false" data-device="desktop" data-viewport="1440">Desktop 1440 px</button>
        <button type="button" class="device-tab" role="tab" aria-selected="false" data-device="split">Split Before vs. After</button>
      </div>
      <a class="btn-preview" id="preview-link" href="${escapeHtml(safeMainPreviewLink)}" target="_blank" rel="noopener">See the preview ↗</a>
    </div>

    <div class="route-bar" aria-label="Affected routes">
      <span class="route-bar-label">Routes</span>
      ${routePillsHtml}
    </div>

    <div class="stage-canvas" id="preview-stage" data-device="mobile">
      <div class="stage-single" id="stage-single">
        <div class="device-frame" id="device-frame" data-mode="mobile">
          <div class="frame-chrome">
            <span class="frame-dots" aria-hidden="true"><span></span><span></span><span></span></span>
            <span class="frame-url" id="frame-route-label">${escapeHtml(firstRoute.route)}</span>
            <a class="frame-ext-link" id="frame-open-route" href="${escapeHtml(firstRoute.previewLink)}" target="_blank" rel="noopener">Open preview ↗</a>
          </div>
          <div class="frame-viewport" id="frame-viewport">
            <iframe id="preview-iframe" title="Proposed site preview" src="${escapeHtml(firstRoute.embeddedAfter)}"></iframe>
          </div>
        </div>
      </div>

      <div class="stage-split" id="stage-split" hidden>
        <div class="split-pane">
          <div class="split-pane-head">
            <span>Before (Live)</span>
            <span class="badge badge-muted">Current</span>
          </div>
          <div class="split-viewport">${splitBeforeHtml}</div>
        </div>
        <div class="split-pane">
          <div class="split-pane-head">
            <span>After (Proposed)</span>
            <span class="badge badge-indigo">Preview</span>
          </div>
          <div class="split-viewport">
            <iframe id="preview-iframe-after" title="After (Proposed)" src="${escapeHtml(firstRoute.embeddedAfter)}"></iframe>
          </div>
        </div>
      </div>
    </div>

    <div class="stage-foot">
      <span>The preview is the exact version that goes live when you approve. It cannot change after you look at it.</span>
      <span>Signed preview links stay private for 30 minutes.</span>
    </div>
  </section>

  <div class="workspace-grid">
    <main class="main-col">
      ${semanticSectionsHtml}
      <section class="card" aria-labelledby="heading-raw">
        <div class="card-head">
          <div>
            <h2 id="heading-raw">Exact File Diffs</h2>
            <p class="card-sub">Expand any file to inspect the exact before and after source.</p>
          </div>
          <span class="pill-count">${edits.length} ${edits.length === 1 ? "file" : "files"}</span>
        </div>
        ${rawEditsHtml}
      </section>
    </main>

    <aside class="side-col">
      <section class="approve-dock" aria-label="Approval controls">
        <h2 class="approve-title">${isUndo ? "Confirm rollback" : "Ready to publish?"}</h2>
        ${actionButtonHtml}
        <p id="status" data-state="${escapeHtml(view.status)}" role="status" aria-live="polite">${statusLine(view)}</p>
        <p class="security-note">Bound to exact version · signed with your passkey</p>
        <div id="published-followup" class="published-followup"${liveSiteFollowupHidden}>
          ${liveSiteAnchor}
          <p class="undo-hint">Need to roll back? Ask your AI to undo the last change anytime.</p>
        </div>
      </section>
      ${siteHealthHtml}
    </aside>
  </div>
</div>`;

  const routePayload = safeJsonForScript(routeEntries);
  const planApiPath = safeJsonForScript(`/api/plans/${encodeURIComponent(view.planId)}`);

  const script = `
const planPath = ${planApiPath};
const routes = ${routePayload};
let activeRouteIndex = 0;
let activeDevice = "mobile";

const stage = document.getElementById("preview-stage");
const stageSingle = document.getElementById("stage-single");
const stageSplit = document.getElementById("stage-split");
const deviceFrame = document.getElementById("device-frame");
const frameViewport = document.getElementById("frame-viewport");
const mainIframe = document.getElementById("preview-iframe");
const beforeIframe = document.getElementById("preview-iframe-before");
const beforeEmpty = document.getElementById("split-before-empty");
const afterIframe = document.getElementById("preview-iframe-after");
const routeLabel = document.getElementById("frame-route-label");
const openRouteLink = document.getElementById("frame-open-route");

function scaleIframeToContainer(iframe, container, virtualWidth, viewportHeight) {
  if (!iframe || !container || iframe.hidden) return;
  const avail = container.clientWidth;
  if (!avail) return;
  if (avail < virtualWidth) {
    const scale = avail / virtualWidth;
    iframe.style.width = virtualWidth + "px";
    iframe.style.height = Math.round(viewportHeight / scale) + "px";
    iframe.style.transform = "scale(" + scale.toFixed(4) + ")";
  } else {
    iframe.style.width = "100%";
    iframe.style.height = "100%";
    iframe.style.transform = "none";
  }
}

function updatePreviewScales() {
  if (activeDevice === "split") {
    const splitTarget = window.innerWidth >= 860 ? 1440 : 390;
    const beforeWrap = beforeIframe ? beforeIframe.parentElement : null;
    const afterWrap = afterIframe ? afterIframe.parentElement : null;
    scaleIframeToContainer(beforeIframe, beforeWrap, splitTarget, 520);
    scaleIframeToContainer(afterIframe, afterWrap, splitTarget, 520);
    return;
  }
  if (!mainIframe || !frameViewport) return;
  if (activeDevice === "desktop") {
    scaleIframeToContainer(mainIframe, frameViewport, 1440, 600);
  } else {
    scaleIframeToContainer(mainIframe, frameViewport, 390, 560);
  }
}

function applyRoute(index) {
  const entry = routes[index];
  if (!entry) return;
  activeRouteIndex = index;
  document.querySelectorAll("[data-route-wrap]").forEach((el) => {
    el.dataset.active = el.dataset.routeWrap === String(index) ? "true" : "false";
  });
  if (routeLabel) routeLabel.textContent = entry.route;
  if (openRouteLink) openRouteLink.href = entry.previewLink;
  if (mainIframe) mainIframe.src = entry.embeddedAfter;
  if (afterIframe) afterIframe.src = entry.embeddedAfter;
  if (beforeIframe && beforeEmpty) {
    if (entry.embeddedBefore) {
      beforeIframe.src = entry.embeddedBefore;
      beforeIframe.hidden = false;
      beforeEmpty.hidden = true;
    } else {
      beforeIframe.hidden = true;
      beforeEmpty.hidden = false;
    }
  }
  requestAnimationFrame(updatePreviewScales);
}

function applyDevice(device) {
  activeDevice = device;
  if (stage) stage.dataset.device = device;
  document.querySelectorAll(".device-tab").forEach((tab) => {
    tab.setAttribute("aria-selected", tab.dataset.device === device ? "true" : "false");
  });
  if (device === "split") {
    if (stageSingle) stageSingle.hidden = true;
    if (stageSplit) stageSplit.hidden = false;
  } else {
    if (stageSingle) stageSingle.hidden = false;
    if (stageSplit) stageSplit.hidden = true;
    if (deviceFrame) deviceFrame.dataset.mode = device;
  }
  updatePreviewScales();
  requestAnimationFrame(updatePreviewScales);
}

document.querySelectorAll(".device-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (tab.dataset.device) applyDevice(tab.dataset.device);
  });
});

document.querySelectorAll("[data-route-index]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const idx = Number.parseInt(btn.dataset.routeIndex ?? "0", 10);
    if (!Number.isNaN(idx)) applyRoute(idx);
  });
});

let syncingScroll = false;
function wireSplitScrollSync(source, target) {
  if (!source || !target) return;
  source.addEventListener("load", () => {
    try {
      const win = source.contentWindow;
      if (!win) return;
      win.addEventListener("scroll", () => {
        if (syncingScroll || activeDevice !== "split") return;
        syncingScroll = true;
        try {
          target.contentWindow?.scrollTo({ top: win.scrollY, behavior: "instant" });
        } catch {
          // Cross-origin frame safeguard
        }
        requestAnimationFrame(() => { syncingScroll = false; });
      }, { passive: true });
    } catch {
      // Cross-origin frame safeguard
    }
  });
}
wireSplitScrollSync(beforeIframe, afterIframe);
wireSplitScrollSync(afterIframe, beforeIframe);

window.addEventListener("resize", updatePreviewScales);
if (typeof ResizeObserver === "function") {
  const ro = new ResizeObserver(updatePreviewScales);
  if (frameViewport) ro.observe(frameViewport);
  document.querySelectorAll(".split-viewport").forEach((el) => ro.observe(el));
}
if (window.innerWidth >= 960) {
  applyDevice("desktop");
} else {
  updatePreviewScales();
}

function showResult(result) {
  if (result.status === "published") {
    setStatus("Live now.", "published");
    const pill = document.getElementById("header-status-pill");
    const pillText = document.getElementById("header-status-text");
    if (pill) pill.className = "status-pill status-pill-emerald";
    if (pillText) pillText.textContent = "Published live";
    const followup = document.getElementById("published-followup");
    if (followup) followup.hidden = false;
    return;
  }
  location.reload();
}

function showError(error, prefix, button) {
  if (error.code === undefined) {
    setStatus("Connection lost. Checking…", "pending");
    location.reload();
    return;
  }
  setStatus(prefix + error.message, "refused");
  button.disabled = false;
}

const approveButton = document.getElementById("approve");
if (approveButton) {
  approveButton.addEventListener("click", async () => {
    approveButton.disabled = true;
    setStatus("Waiting for your passkey…", "pending");
    try {
      const { options } = await postJson(planPath + "/approve/options");
      const response = await assertWith(options);
      setStatus("Publishing…", "pending");
      const result = await postJson(planPath + "/approve/verify", { response });
      approveButton.remove();
      showResult(result);
    } catch (error) {
      showError(error, "Not approved: ", approveButton);
    }
  });
}

const retryButton = document.getElementById("retry");
if (retryButton) {
  retryButton.addEventListener("click", async () => {
    retryButton.disabled = true;
    try {
      showResult(await postJson(planPath + "/publish/retry"));
    } catch (error) {
      showError(error, "Not published: ", retryButton);
    }
  });
}
`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(pageTitle)}</title><style>${REVIEW_STYLE}</style></head><body>${body}<script>${WEBAUTHN_AND_STAGE_HELPERS}${script}</script></body></html>`;
}
