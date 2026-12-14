import {
  BUSINESS_FILE,
  EDITABLE_EXTENSION,
  JSON_EXTENSION,
  NAV_FILE,
  PAGES_DIR,
  POSTS_DIR,
  SITE_FILE,
  THEME_FILE,
} from "./config";
import type { Files } from "./content";
import {
  ART_DIRECTION_KITS,
  auditPaletteNonThrowing,
  type KitId,
  type ThemeColorsInput,
} from "./design";

export type CheckSeverity = "error" | "warning" | "info";

export interface SiteFinding {
  readonly severity: CheckSeverity;
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly hint: string;
}

export interface SiteCheckReport {
  readonly score: number;
  readonly passed: boolean;
  readonly summary: {
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
  };
  readonly findings: readonly SiteFinding[];
}

const FRONTMATTER_PATTERN = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const PLACEHOLDER_PATTERN = /\b(?:coming\s+soon|lorem\s+ipsum|todo|tbd|placeholder)\b|\[insert/i;
const TRAILING_PUNCTUATION = /[.!?:→›»]+$/g;
const IMAGE_FILENAME_PATTERN = /^\S+\.(?:jpe?g|png|webp|gif|avif|svg|heic|bmp|tiff?)$/i;
const GENERIC_ALT_PATTERN =
  /^(?:img[_-]?\d+|dsc[_-]?\d+|pxl[_-]?\d+|photo[_-]?\d*|image[_-]?\d*|picture[_-]?\d*|screenshot[\s_-]*\d*|untitled|file|asset|banner|hero)(?:\.[a-z0-9]{2,5})?$/i;

const VAGUE_ANCHOR_PHRASES: ReadonlySet<string> = new Set([
  "click here",
  "learn more",
  "read more",
  "more info",
  "here",
  "link",
]);

const MIN_META_DESCRIPTION = 50;
const MAX_META_DESCRIPTION = 165;
const ERROR_PENALTY = 20;
const WARNING_PENALTY = 6;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKitId(value: unknown): value is KitId {
  return typeof value === "string" && Object.hasOwn(ART_DIRECTION_KITS, value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function safeParseJsonObject(
  raw: string,
  path: string,
  findings: SiteFinding[],
): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      findings.push({
        severity: "error",
        code: "INVALID_JSON",
        path,
        message: `${path} must contain a JSON object at the root.`,
        hint: `Ensure ${path} is a valid JSON object document.`,
      });
      return null;
    }
    return parsed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    findings.push({
      severity: "error",
      code: "INVALID_JSON",
      path,
      message: `${path} contains malformed JSON: ${detail}`,
      hint: `Fix the JSON syntax in ${path} before publishing.`,
    });
    return null;
  }
}

function parseFrontmatterFields(text: string): Record<string, string> {
  const match = text.match(FRONTMATTER_PATTERN);
  if (match === null) return {};
  const block = match[1] ?? "";
  const fields: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const sep = line.indexOf(":");
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim();
    const val = line.slice(sep + 1).trim();
    if (key.length > 0) {
      fields[key] = val;
    }
  }
  return fields;
}

function isGenericFilenameAlt(alt: string): boolean {
  const trimmed = alt.trim();
  return GENERIC_ALT_PATTERN.test(trimmed) || IMAGE_FILENAME_PATTERN.test(trimmed);
}

function isVagueAnchorLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase().replace(TRAILING_PUNCTUATION, "").trim();
  return VAGUE_ANCHOR_PHRASES.has(normalized);
}

function checkThemeContrast(themeDoc: Record<string, unknown>, findings: SiteFinding[]): void {
  const kitId: KitId = isKitId(themeDoc.kit) ? themeDoc.kit : "craft-trades";
  const kit = ART_DIRECTION_KITS[kitId];
  const rawColors = isPlainRecord(themeDoc.colors) ? themeDoc.colors : {};

  const mergedColors: ThemeColorsInput = {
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

  let audit;
  try {
    audit = auditPaletteNonThrowing(mergedColors, THEME_FILE);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    findings.push({
      severity: "error",
      code: "CONTRAST_FAIL",
      path: `${THEME_FILE} → colors`,
      message: `Unable to audit palette contrast: ${detail}`,
      hint: "Provide valid #rgb, #rrggbb, or oklch(L C H) colour values in content/theme.json.",
    });
    return;
  }

  let failCount = 0;
  for (const check of audit.checks) {
    if (!check.pass) {
      failCount++;
      findings.push({
        severity: "error",
        code: "CONTRAST_FAIL",
        path: `${THEME_FILE} → ${check.foregroundPath}`,
        message: `${check.pair} (${check.foregroundPath} on ${check.backgroundPath}) fails WCAG AA contrast: ${check.ratio.toFixed(2)}:1 < ${check.required}:1.`,
        hint: `Adjust ${check.foregroundPath} or ${check.backgroundPath} so the contrast ratio is at least ${check.required}:1.`,
      });
    }
  }

  if (failCount === 0) {
    const aaaCount = audit.checks.filter((check) => check.aaa).length;
    if (aaaCount > 0) {
      const bodyCheck = audit.checks.find((check) => check.foregroundPath === "colors.foreground");
      const bodyNote =
        bodyCheck !== undefined ? ` (body text ${bodyCheck.ratio.toFixed(2)}:1)` : "";
      findings.push({
        severity: "info",
        code: "CONTRAST_AAA_PASS",
        path: `${THEME_FILE} → colors`,
        message: `All ${audit.checks.length} colour pairs pass WCAG AA; ${aaaCount}/${audit.checks.length} meet WCAG AAA (≥ 7:1)${bodyNote}.`,
        hint: "Keep strong foreground/background lightness separation when updating palette tokens.",
      });
    }
  }

  const brand = themeDoc.brand;
  if (isPlainRecord(brand) && asNonEmptyString(brand.logoMediaHash) !== undefined) {
    const logoAlt = brand.logoAlt;
    if (typeof logoAlt !== "string" || logoAlt.trim().length === 0) {
      findings.push({
        severity: "error",
        code: "MISSING_ALT_TEXT",
        path: `${THEME_FILE} → brand.logoAlt`,
        message: "Brand logo is configured without alt text.",
        hint: "Set brand.logoAlt to the business name or a concise description of the logo.",
      });
    } else if (isGenericFilenameAlt(logoAlt)) {
      findings.push({
        severity: "error",
        code: "MISSING_ALT_TEXT",
        path: `${THEME_FILE} → brand.logoAlt`,
        message: `Brand logo alt text "${logoAlt}" looks like a generic filename.`,
        hint: "Replace filename alt text with the business name or a real description.",
      });
    }
  }
}

function collectTelLinksFromNav(navDoc: Record<string, unknown>): boolean {
  if (isPlainRecord(navDoc.headerCta)) {
    const href = asNonEmptyString(navDoc.headerCta.href);
    if (href !== undefined && href.toLowerCase().startsWith("tel:")) return true;
  }

  if (Array.isArray(navDoc.header)) {
    for (const item of navDoc.header) {
      if (!isPlainRecord(item)) continue;
      const href = asNonEmptyString(item.href);
      if (href !== undefined && href.toLowerCase().startsWith("tel:")) return true;
      if (Array.isArray(item.children)) {
        for (const child of item.children) {
          if (!isPlainRecord(child)) continue;
          const childHref = asNonEmptyString(child.href);
          if (childHref !== undefined && childHref.toLowerCase().startsWith("tel:")) return true;
        }
      }
    }
  }

  return false;
}

function collectTelLinksFromHome(homeDoc: Record<string, unknown>): boolean {
  if (!Array.isArray(homeDoc.sections)) return false;

  for (const section of homeDoc.sections) {
    if (!isPlainRecord(section)) continue;
    for (const key of ["primaryCta", "secondaryCta", "cta"]) {
      const cta = section[key];
      if (!isPlainRecord(cta)) continue;
      const href = asNonEmptyString(cta.href);
      if (href !== undefined && href.toLowerCase().startsWith("tel:")) return true;
    }
  }

  return false;
}

function checkVagueAnchor(label: unknown, path: string, findings: SiteFinding[]): void {
  if (typeof label !== "string" || label.trim().length === 0) return;
  if (isVagueAnchorLabel(label)) {
    findings.push({
      severity: "warning",
      code: "VAGUE_ANCHOR_TEXT",
      path,
      message: `Vague link/CTA label "${label.trim()}" hurts accessibility and SEO.`,
      hint: 'Use specific action copy that describes the destination (e.g. "Schedule a panel inspection" or "View commercial services").',
    });
  }
}

function checkNavAnchors(navDoc: Record<string, unknown>, findings: SiteFinding[]): void {
  if (isPlainRecord(navDoc.headerCta)) {
    checkVagueAnchor(navDoc.headerCta.label, `${NAV_FILE} → headerCta.label`, findings);
  }

  if (Array.isArray(navDoc.header)) {
    for (let i = 0; i < navDoc.header.length; i++) {
      const item = navDoc.header[i];
      if (!isPlainRecord(item)) continue;
      checkVagueAnchor(item.label, `${NAV_FILE} → header[${i}].label`, findings);
      if (Array.isArray(item.children)) {
        for (let j = 0; j < item.children.length; j++) {
          const child = item.children[j];
          if (!isPlainRecord(child)) continue;
          checkVagueAnchor(
            child.label,
            `${NAV_FILE} → header[${i}].children[${j}].label`,
            findings,
          );
        }
      }
    }
  }

  if (Array.isArray(navDoc.footerColumns)) {
    for (let i = 0; i < navDoc.footerColumns.length; i++) {
      const col = navDoc.footerColumns[i];
      if (!isPlainRecord(col) || !Array.isArray(col.links)) continue;
      for (let j = 0; j < col.links.length; j++) {
        const link = col.links[j];
        if (!isPlainRecord(link)) continue;
        checkVagueAnchor(
          link.label,
          `${NAV_FILE} → footerColumns[${i}].links[${j}].label`,
          findings,
        );
      }
    }
  }

  if (Array.isArray(navDoc.legalLinks)) {
    for (let i = 0; i < navDoc.legalLinks.length; i++) {
      const link = navDoc.legalLinks[i];
      if (!isPlainRecord(link)) continue;
      checkVagueAnchor(link.label, `${NAV_FILE} → legalLinks[${i}].label`, findings);
    }
  }
}

function checkMediaObject(
  media: Record<string, unknown>,
  path: string,
  findings: SiteFinding[],
): void {
  const alt = media.alt;
  if (typeof alt !== "string" || alt.trim().length === 0) {
    findings.push({
      severity: "error",
      code: "MISSING_ALT_TEXT",
      path: `${path}.alt`,
      message: "Image media is missing descriptive alt text.",
      hint: "Add a clear, specific description of what the image shows for screen readers and SEO.",
    });
    return;
  }

  if (isGenericFilenameAlt(alt)) {
    findings.push({
      severity: "error",
      code: "MISSING_ALT_TEXT",
      path: `${path}.alt`,
      message: `Image alt text "${alt.trim()}" appears to be a generic filename rather than a description.`,
      hint: "Replace the filename with a human description of the image subject and context.",
    });
  }
}

function scanSectionTree(
  value: unknown,
  filePath: string,
  jsonPath: string,
  findings: SiteFinding[],
): void {
  if (typeof value === "string") {
    const match = value.match(PLACEHOLDER_PATTERN);
    if (match !== null) {
      findings.push({
        severity: "warning",
        code: "PLACEHOLDER_COPY",
        path: `${filePath} → ${jsonPath}`,
        message: `Placeholder copy detected ("${match[0]}") in ${jsonPath}.`,
        hint: "Replace placeholder text with real, specific business copy before publishing.",
      });
    }
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanSectionTree(value[i], filePath, `${jsonPath}[${i}]`, findings);
    }
    return;
  }

  if (!isPlainRecord(value)) return;

  for (const [key, child] of Object.entries(value)) {
    const nextPath = jsonPath.length === 0 ? key : `${jsonPath}.${key}`;

    if (key === "media" && isPlainRecord(child)) {
      checkMediaObject(child, `${filePath} → ${nextPath}`, findings);
    }

    if ((key === "primaryCta" || key === "secondaryCta" || key === "cta") && isPlainRecord(child)) {
      checkVagueAnchor(child.label, `${filePath} → ${nextPath}.label`, findings);
    }

    scanSectionTree(child, filePath, nextPath, findings);
  }
}

/**
 * Performs a pure, non-throwing quality, accessibility, conversion, and SEO audit
 * over a site's file map. Works safely on partial or legacy sites.
 */
export function siteCheck(files: Files): SiteCheckReport {
  const findings: SiteFinding[] = [];

  // 1. Theme & WCAG contrast audit
  const rawTheme = files[THEME_FILE];
  if (rawTheme !== undefined) {
    const themeDoc = safeParseJsonObject(rawTheme, THEME_FILE, findings);
    if (themeDoc !== null) {
      checkThemeContrast(themeDoc, findings);
    }
  }

  // 2. Parse business.json & nav.json
  const rawBusiness = files[BUSINESS_FILE];
  const businessDoc =
    rawBusiness !== undefined ? safeParseJsonObject(rawBusiness, BUSINESS_FILE, findings) : null;

  const rawNav = files[NAV_FILE];
  const navDoc = rawNav !== undefined ? safeParseJsonObject(rawNav, NAV_FILE, findings) : null;

  if (navDoc !== null) {
    checkNavAnchors(navDoc, findings);
  }

  // 3. Parse all structured pages under content/pages/*.json
  const pagePaths = Object.keys(files)
    .filter((path) => path.startsWith(PAGES_DIR) && path.endsWith(JSON_EXTENSION))
    .toSorted();

  const parsedPages: Array<{ readonly path: string; readonly doc: Record<string, unknown> }> = [];
  for (const path of pagePaths) {
    const raw = files[path];
    if (raw === undefined) continue;
    const doc = safeParseJsonObject(raw, path, findings);
    if (doc !== null) {
      parsedPages.push({ path, doc });
    }
  }

  const hasStructuredPages = parsedPages.length > 0;

  // 4. Conversion baseline checks
  if (businessDoc === null && hasStructuredPages) {
    findings.push({
      severity: "warning",
      code: "MISSING_BUSINESS_FACTS",
      path: BUSINESS_FILE,
      message:
        "content/business.json is missing; LocalBusiness JSON-LD and contact metadata will be incomplete.",
      hint: "Create content/business.json with phone, email, address, hours, serviceAreas, and services.",
    });
  }

  if (businessDoc === null || !Array.isArray(businessDoc.hours) || businessDoc.hours.length === 0) {
    findings.push({
      severity: "warning",
      code: "MISSING_HOURS",
      path: `${BUSINESS_FILE} → hours`,
      message: "Business operating hours are missing or empty.",
      hint: "Add operating hours entries in content/business.json so visitors and search engines see when you are open.",
    });
  }

  if (
    businessDoc !== null &&
    (!Array.isArray(businessDoc.serviceAreas) || businessDoc.serviceAreas.length === 0)
  ) {
    findings.push({
      severity: "info",
      code: "MISSING_SERVICE_AREAS",
      path: `${BUSINESS_FILE} → serviceAreas`,
      message: "content/business.json has no serviceAreas listed.",
      hint: "List the cities, neighbourhoods, or counties you serve to strengthen local SEO.",
    });
  }

  const homePage = parsedPages.find((entry) => entry.path === `${PAGES_DIR}home${JSON_EXTENSION}`);
  const hasTelCta =
    (navDoc !== null && collectTelLinksFromNav(navDoc)) ||
    (homePage !== undefined && collectTelLinksFromHome(homePage.doc));
  const businessHasPhone =
    businessDoc !== null && asNonEmptyString(businessDoc.phone) !== undefined;

  if (!hasTelCta && (businessHasPhone || navDoc !== null || hasStructuredPages)) {
    findings.push({
      severity: "warning",
      code: "MISSING_PHONE_CTA",
      path: navDoc !== null ? `${NAV_FILE} → headerCta` : `${PAGES_DIR}home${JSON_EXTENSION}`,
      message: "No click-to-call (tel:) CTA found in navigation or home page hero.",
      hint: 'Add a tel: link (e.g. "tel:+15551234567") to content/nav.json headerCta or the home hero CTA.',
    });
  }

  let hasContactSection = false;
  let hasSocialProofSection = false;
  const titleOwners = new Map<string, string>();

  for (const { path, doc } of parsedPages) {
    // Meta description length
    if (typeof doc.description === "string") {
      const len = doc.description.trim().length;
      if (len < MIN_META_DESCRIPTION || len > MAX_META_DESCRIPTION) {
        findings.push({
          severity: "warning",
          code: "META_DESCRIPTION_LENGTH",
          path: `${path} → description`,
          message: `Meta description is ${len} characters (recommended ${MIN_META_DESCRIPTION}–${MAX_META_DESCRIPTION}).`,
          hint: "Write a compelling 50–160 character meta description tailored to search intent.",
        });
      }
    }

    // Duplicate page titles
    const title = asNonEmptyString(doc.title);
    if (title !== undefined) {
      const existingOwner = titleOwners.get(title);
      if (existingOwner !== undefined) {
        findings.push({
          severity: "warning",
          code: "DUPLICATE_PAGE_TITLE",
          path: `${path} → title`,
          message: `Duplicate page title "${title}" is also used by ${existingOwner}.`,
          hint: "Give every page a unique, descriptive title so search engines do not treat pages as duplicates.",
        });
      } else {
        titleOwners.set(title, path);
      }
    }

    // Scan sections for contact, social proof, placeholders, vague anchors, and alt text
    if (Array.isArray(doc.sections)) {
      for (let i = 0; i < doc.sections.length; i++) {
        const section = doc.sections[i];
        if (!isPlainRecord(section)) continue;
        if (section.type === "contact") hasContactSection = true;
        if (section.type === "reviews" || section.type === "proof-band") {
          hasSocialProofSection = true;
        }
        scanSectionTree(section, path, `sections[${i}]`, findings);
      }
    }
  }

  if (!hasContactSection) {
    findings.push({
      severity: "warning",
      code: "MISSING_CONTACT_FORM",
      path: PAGES_DIR,
      message: 'No page includes a "contact" section for lead capture.',
      hint: 'Add a "contact" section to your home or contact page so visitors can request a quote or callback.',
    });
  }

  if (!hasSocialProofSection) {
    findings.push({
      severity: "warning",
      code: "MISSING_SOCIAL_PROOF",
      path: PAGES_DIR,
      message: 'No page includes a "reviews" or "proof-band" section.',
      hint: 'Add concrete credentials ("proof-band") or customer reviews ("reviews") to build trust.',
    });
  }

  // 5. Scan site.md & posts/*.md for noindex and placeholder copy
  const siteMd = files[SITE_FILE];
  if (siteMd !== undefined) {
    const fields = parseFrontmatterFields(siteMd);
    if ((fields.noindex ?? "").toLowerCase() === "true") {
      findings.push({
        severity: "info",
        code: "NOINDEX_ENABLED",
        path: SITE_FILE,
        message:
          "Site has noindex: true enabled in content/site/site.md; search engines will not index it.",
        hint: "Remove noindex: true (or set it to false) when you are ready for search engines to index the site.",
      });
    }

    const match = siteMd.match(PLACEHOLDER_PATTERN);
    if (match !== null) {
      findings.push({
        severity: "warning",
        code: "PLACEHOLDER_COPY",
        path: SITE_FILE,
        message: `Placeholder copy detected ("${match[0]}") in ${SITE_FILE}.`,
        hint: "Replace placeholder text in content/site/site.md with finished copy.",
      });
    }
  }

  const postPaths = Object.keys(files)
    .filter((path) => path.startsWith(POSTS_DIR) && path.endsWith(EDITABLE_EXTENSION))
    .toSorted();

  for (const postPath of postPaths) {
    const text = files[postPath];
    if (text === undefined) continue;
    const match = text.match(PLACEHOLDER_PATTERN);
    if (match !== null) {
      findings.push({
        severity: "warning",
        code: "PLACEHOLDER_COPY",
        path: postPath,
        message: `Placeholder copy detected ("${match[0]}") in ${postPath}.`,
        hint: "Finish or remove draft placeholder copy in this post before publishing.",
      });
    }
  }

  // 6. Summary & score
  let errors = 0;
  let warnings = 0;
  let info = 0;
  for (const finding of findings) {
    if (finding.severity === "error") errors++;
    else if (finding.severity === "warning") warnings++;
    else info++;
  }

  const rawScore = 100 - ERROR_PENALTY * errors - WARNING_PENALTY * warnings;
  const score = Math.max(0, Math.min(100, rawScore));

  return {
    score,
    passed: errors === 0,
    summary: { errors, warnings, info },
    findings,
  };
}
