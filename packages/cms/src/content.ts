import {
  BUSINESS_FILE,
  EDITABLE_EXTENSION,
  JSON_EXTENSION,
  MAX_FILE_BYTES,
  MAX_PAGE_DEPTH,
  NAV_FILE,
  PAGES_DIR,
  POSTS_DIR,
  RESERVED_ROUTE_SEGMENTS,
  SITE_FILE,
  THEME_FILE,
} from "./config";
import {
  compileTheme,
  parseBusiness,
  parseNav,
  parsePage,
  parseTheme,
  type Business,
  type Nav,
  type Page,
  type Theme,
} from "./design";
import { Refusal } from "./refusal";

export type Files = Readonly<Record<string, string>>;
export type FileEdits = Readonly<Record<string, string | null>>;

export interface FileChange {
  readonly path: string;
  readonly change: "added" | "modified" | "deleted";
}

const SLUG_SEGMENT = /^[a-z0-9][a-z0-9-]*$/;
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const REQUIRED_POST_FIELDS = ["title", "summary", "published"] as const;
const REQUIRED_SITE_FIELDS = ["name", "tagline", "seoTitle", "seoDescription"] as const;
const IMAGE_HASH_REF = /^image:([0-9a-f]{64})$/;
const SINGLE_JSON_FILES: ReadonlySet<string> = new Set([BUSINESS_FILE, THEME_FILE, NAV_FILE]);

function postSlugOf(path: string): string | null {
  if (!path.startsWith(POSTS_DIR) || !path.endsWith(EDITABLE_EXTENSION)) return null;
  const slug = path.slice(POSTS_DIR.length, -EDITABLE_EXTENSION.length);
  return SLUG_SEGMENT.test(slug) ? slug : null;
}

/**
 * Extracts the normalized page route key (e.g. `"home"` or `"services/multi-family"`)
 * from `content/pages/<route>.json`. Returns `null` if invalid or colliding with reserved prefixes.
 */
export function pageRouteOf(path: string): string | null {
  if (!path.startsWith(PAGES_DIR) || !path.endsWith(JSON_EXTENSION)) return null;
  const rel = path.slice(PAGES_DIR.length, -JSON_EXTENSION.length);
  if (rel.length === 0) return null;
  const segments = rel.split("/");
  if (segments.length > MAX_PAGE_DEPTH) return null;
  if (!segments.every((seg) => SLUG_SEGMENT.test(seg))) return null;
  const first = segments[0];
  if (first === undefined || RESERVED_ROUTE_SEGMENTS.has(first)) return null;
  return rel;
}

/** Converts a page route key (`"home"`, `"services/commercial"`) to its public URL pathname. */
export function pageKeyToPathname(routeKey: string): string {
  return routeKey === "home" ? "/" : `/${routeKey}`;
}

export function assertEditablePath(path: string): string {
  if (
    path !== SITE_FILE &&
    !SINGLE_JSON_FILES.has(path) &&
    postSlugOf(path) === null &&
    pageRouteOf(path) === null
  ) {
    if (path.startsWith(PAGES_DIR) && path.endsWith(JSON_EXTENSION)) {
      const rel = path.slice(PAGES_DIR.length, -JSON_EXTENSION.length);
      const segments = rel.split("/");
      const first = segments[0] ?? "";
      if (RESERVED_ROUTE_SEGMENTS.has(first)) {
        throw new Refusal(
          "PATH_NOT_EDITABLE",
          `Page route /${rel} collides with reserved prefix /${first}: ${path}`,
          { path, reservedSegment: first },
        );
      }
      if (segments.length > MAX_PAGE_DEPTH) {
        throw new Refusal(
          "PATH_NOT_EDITABLE",
          `Page route /${rel} exceeds the maximum depth of ${MAX_PAGE_DEPTH} segments: ${path}`,
          { path, depth: segments.length, maxDepth: MAX_PAGE_DEPTH },
        );
      }
    }
    throw new Refusal(
      "PATH_NOT_EDITABLE",
      `Editable paths are ${SITE_FILE}, ${BUSINESS_FILE}, ${THEME_FILE}, ${NAV_FILE}, ${PAGES_DIR}<route>.json (up to ${MAX_PAGE_DEPTH} segments), and ${POSTS_DIR}<lowercase-name>.md: ${path}`,
      { path },
    );
  }
  return path;
}

export function assertFileSize(path: string, content: string): void {
  const bytes = new TextEncoder().encode(content).length;
  if (bytes > MAX_FILE_BYTES) {
    throw new Refusal(
      "FILE_TOO_LARGE",
      `${path} is ${bytes} bytes; the limit is ${MAX_FILE_BYTES}.`,
      { path, bytes },
    );
  }
}

export function applyEdits(current: Files, edits: FileEdits): Record<string, string> {
  const next: Record<string, string> = { ...current };
  for (const [path, content] of Object.entries(edits)) {
    assertEditablePath(path);
    if (content === null) {
      delete next[path];
      continue;
    }
    assertFileSize(path, content);
    next[path] = content;
  }
  return next;
}

export function changedFiles(before: Files, after: Files): FileChange[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();
  return paths.flatMap((path): FileChange[] => {
    const old = before[path];
    const next = after[path];
    if (old === undefined && next !== undefined) return [{ path, change: "added" }];
    if (old !== undefined && next === undefined) return [{ path, change: "deleted" }];
    return old === next ? [] : [{ path, change: "modified" }];
  });
}

interface Parsed {
  readonly fields: Record<string, string>;
  readonly body: string;
}

function parseMarkdownFile(path: string, text: string): Parsed {
  const match = text.match(FRONTMATTER);
  if (match === null) {
    throw new Refusal(
      "BAD_CONTENT",
      `${path} must start with a --- block of fields and end it with ---.`,
      { path },
    );
  }
  const fields = Object.fromEntries(
    (match[1] ?? "")
      .split("\n")
      .filter((line) => line.includes(":"))
      .map((line) => [
        line.slice(0, line.indexOf(":")).trim(),
        line.slice(line.indexOf(":") + 1).trim(),
      ]),
  );
  return { fields, body: match[2] ?? "" };
}

function parseJsonFile(path: string, text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Refusal(
      "BAD_CONTENT",
      `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { path },
    );
  }
}

function requireFields(
  path: string,
  fields: Record<string, string>,
  names: readonly string[],
): void {
  const missing = names.filter((name) => (fields[name] ?? "") === "");
  if (missing.length > 0) {
    throw new Refusal("BAD_CONTENT", `${path} is missing: ${missing.join(", ")}.`, {
      path,
      missing,
    });
  }
}

function collectMediaHashes(
  theme: Theme | undefined,
  pages: Readonly<Record<string, Page>>,
): string[] {
  const hashes = new Set<string>();

  const recordRef = (value: string | undefined): void => {
    if (value === undefined) return;
    const match = IMAGE_HASH_REF.exec(value.trim());
    if (match?.[1] !== undefined) hashes.add(match[1]);
  };

  recordRef(theme?.brand?.logoMediaHash);

  for (const page of Object.values(pages)) {
    recordRef(page.ogImage);
    for (const section of page.sections) {
      if ("media" in section && section.media !== undefined) {
        recordRef(section.media.image);
      }
      if ("items" in section && Array.isArray(section.items)) {
        for (const item of section.items) {
          if ("media" in item && item.media !== undefined) {
            recordRef(item.media.image);
          }
        }
      }
    }
  }

  return [...hashes].toSorted();
}

function normalizeInternalPathname(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  const withoutHash = trimmed.split("#")[0] ?? trimmed;
  const withoutQuery = withoutHash.split("?")[0] ?? withoutHash;
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

function validateNavLinks(
  nav: Nav,
  pages: Readonly<Record<string, Page>>,
  posts: Readonly<Record<string, Record<string, string>>>,
): void {
  const validRoutes = new Set<string>(["/", "/sitemap.xml", "/robots.txt"]);
  for (const routeKey of Object.keys(pages)) {
    validRoutes.add(pageKeyToPathname(routeKey));
  }
  for (const slug of Object.keys(posts)) {
    validRoutes.add(`/posts/${slug}`);
  }

  const broken: { readonly jsonPath: string; readonly href: string }[] = [];

  const checkHref = (href: string, jsonPath: string): void => {
    const pathname = normalizeInternalPathname(href);
    if (pathname === null) return;
    if (!validRoutes.has(pathname)) {
      broken.push({ jsonPath, href });
    }
  };

  nav.header.forEach((item, index) => {
    checkHref(item.href, `header[${index}].href`);
    item.children?.forEach((child, childIndex) => {
      checkHref(child.href, `header[${index}].children[${childIndex}].href`);
    });
  });

  if (nav.headerCta !== undefined) {
    checkHref(nav.headerCta.href, "headerCta.href");
  }

  nav.footerColumns.forEach((col, colIndex) => {
    col.links.forEach((link, linkIndex) => {
      checkHref(link.href, `footerColumns[${colIndex}].links[${linkIndex}].href`);
    });
  });

  nav.legalLinks?.forEach((link, index) => {
    checkHref(link.href, `legalLinks[${index}].href`);
  });

  if (broken.length > 0) {
    const first = broken[0];
    const summary = broken
      .map(
        (entry) =>
          `${NAV_FILE} → ${entry.jsonPath}: internal link "${entry.href}" does not match any page or post.`,
      )
      .join(" | ");
    throw new Refusal("BAD_CONTENT", summary, {
      path: NAV_FILE,
      jsonPath: first?.jsonPath ?? "header",
      brokenLinks: broken,
    });
  }
}

export interface SiteContent {
  readonly site: Record<string, string>;
  readonly posts: Record<string, Record<string, string>>;
  readonly business?: Business;
  readonly theme?: Theme;
  readonly nav?: Nav;
  readonly pages?: Record<string, Page>;
  readonly referencedMedia?: readonly string[];
}

export function siteContent(files: Files): SiteContent {
  const siteText = files[SITE_FILE];
  if (siteText === undefined) {
    throw new Refusal("BAD_CONTENT", `${SITE_FILE} cannot be deleted.`, { path: SITE_FILE });
  }
  const site = parseMarkdownFile(SITE_FILE, siteText);
  requireFields(SITE_FILE, site.fields, REQUIRED_SITE_FIELDS);

  const posts: Record<string, Record<string, string>> = {};
  const pages: Record<string, Page> = {};

  for (const [path, text] of Object.entries(files)) {
    const slug = postSlugOf(path);
    if (slug !== null) {
      const post = parseMarkdownFile(path, text);
      requireFields(path, post.fields, REQUIRED_POST_FIELDS);
      if (Number.isNaN(Date.parse(post.fields.published ?? ""))) {
        throw new Refusal(
          "BAD_CONTENT",
          `${path} has a published date that is not a date: ${post.fields.published}.`,
          { path },
        );
      }
      posts[slug] = { ...post.fields, body: post.body };
      continue;
    }

    if (path.startsWith(PAGES_DIR)) {
      const route = pageRouteOf(path);
      if (route === null) {
        assertEditablePath(path);
        continue;
      }
      pages[route] = parsePage(parseJsonFile(path, text), path);
    }
  }

  let business: Business | undefined;
  const businessText = files[BUSINESS_FILE];
  if (businessText !== undefined) {
    business = parseBusiness(parseJsonFile(BUSINESS_FILE, businessText), BUSINESS_FILE);
  }

  let theme: Theme | undefined;
  const themeText = files[THEME_FILE];
  if (themeText !== undefined) {
    theme = parseTheme(parseJsonFile(THEME_FILE, themeText), THEME_FILE);
    // Enforces WCAG AA contrast across every pair at change_plan time.
    compileTheme(theme, THEME_FILE);
  }

  let nav: Nav | undefined;
  const navText = files[NAV_FILE];
  if (navText !== undefined) {
    nav = parseNav(parseJsonFile(NAV_FILE, navText), NAV_FILE);
    validateNavLinks(nav, pages, posts);
  }

  const hasStructured =
    business !== undefined ||
    theme !== undefined ||
    nav !== undefined ||
    Object.keys(pages).length > 0;

  if (!hasStructured) {
    return { site: { ...site.fields, body: site.body }, posts };
  }

  const referencedMedia = collectMediaHashes(theme, pages);

  return {
    site: { ...site.fields, body: site.body },
    posts,
    ...(business === undefined ? {} : { business }),
    ...(theme === undefined ? {} : { theme }),
    ...(nav === undefined ? {} : { nav }),
    ...(Object.keys(pages).length === 0 ? {} : { pages }),
    referencedMedia,
  };
}
