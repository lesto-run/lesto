import { EDITABLE_EXTENSION, MAX_FILE_BYTES, POSTS_DIR, SITE_FILE } from "./config";
import { Refusal } from "./refusal";

export type Files = Readonly<Record<string, string>>;
export type FileEdits = Readonly<Record<string, string | null>>;

export interface FileChange {
  readonly path: string;
  readonly change: "added" | "modified" | "deleted";
}

const POST_SLUG = /^[a-z0-9][a-z0-9-]*$/;
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const REQUIRED_POST_FIELDS = ["title", "summary", "published"] as const;
const REQUIRED_SITE_FIELDS = ["name", "tagline", "seoTitle", "seoDescription"] as const;

function postSlugOf(path: string): string | null {
  if (!path.startsWith(POSTS_DIR) || !path.endsWith(EDITABLE_EXTENSION)) return null;
  const slug = path.slice(POSTS_DIR.length, -EDITABLE_EXTENSION.length);
  return POST_SLUG.test(slug) ? slug : null;
}

export function assertEditablePath(path: string): string {
  if (path !== SITE_FILE && postSlugOf(path) === null) {
    throw new Refusal(
      "PATH_NOT_EDITABLE",
      `Only ${SITE_FILE} and ${POSTS_DIR}<lowercase-name>.md can change: ${path}`,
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

function parse(path: string, text: string): Parsed {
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

export interface SiteContent {
  readonly site: Record<string, string>;
  readonly posts: Record<string, Record<string, string>>;
}

export function siteContent(files: Files): SiteContent {
  const siteText = files[SITE_FILE];
  if (siteText === undefined)
    throw new Refusal("BAD_CONTENT", `${SITE_FILE} cannot be deleted.`, { path: SITE_FILE });
  const site = parse(SITE_FILE, siteText);
  requireFields(SITE_FILE, site.fields, REQUIRED_SITE_FIELDS);
  const posts: Record<string, Record<string, string>> = {};
  for (const [path, text] of Object.entries(files)) {
    const slug = postSlugOf(path);
    if (slug === null) continue;
    const post = parse(path, text);
    requireFields(path, post.fields, REQUIRED_POST_FIELDS);
    if (Number.isNaN(Date.parse(post.fields.published ?? ""))) {
      throw new Refusal(
        "BAD_CONTENT",
        `${path} has a published date that is not a date: ${post.fields.published}.`,
        { path },
      );
    }
    posts[slug] = { ...post.fields, body: post.body };
  }
  return { site: { ...site.fields, body: site.body }, posts };
}
