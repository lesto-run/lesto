import { z } from "zod";
import {
  BUSINESS_FILE,
  EDITABLE_ROOT,
  JSON_EXTENSION,
  MAX_PAGE_DEPTH,
  NAV_FILE,
  PAGES_DIR,
  THEME_FILE,
} from "./config";
import type { Files } from "./content";
import { SCHEMA_VERSION } from "./design";
import { Refusal } from "./refusal";

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const PAGE_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const CANONICAL_INDEX_PATTERN = /^(?:0|[1-9]\d*)$/;
const INVALID_POINTER_ESCAPE = /~(?![01])/;

export const PatchReviewSchema = z.object({
  quote: z.string().min(1),
  author: z.string().min(1),
  role: z.string().min(1).optional(),
  location: z.string().min(1).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  service: z.string().min(1).optional(),
});

export const PatchOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("set_file"),
    path: z.string().min(1),
    content: z.string(),
  }),
  z.object({
    op: z.literal("delete_file"),
    path: z.string().min(1),
  }),
  z.object({
    op: z.literal("insert_section"),
    page: z.string().min(1),
    index: z.number().int().nonnegative().optional(),
    section: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal("update_section"),
    page: z.string().min(1),
    index: z.number().int().nonnegative().optional(),
    sectionId: z.string().min(1).optional(),
    patch: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal("move_section"),
    page: z.string().min(1),
    fromIndex: z.number().int().nonnegative(),
    toIndex: z.number().int().nonnegative(),
  }),
  z.object({
    op: z.literal("remove_section"),
    page: z.string().min(1),
    index: z.number().int().nonnegative().optional(),
    sectionId: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("patch_theme"),
    patch: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal("patch_business"),
    patch: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal("patch_nav"),
    patch: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal("append_review"),
    page: z.string().min(1).optional(),
    sectionIndex: z.number().int().nonnegative().optional(),
    review: PatchReviewSchema,
  }),
  z.object({
    op: z.literal("json_patch"),
    path: z.string().min(1),
    action: z.enum(["add", "replace", "remove"]),
    pointer: z.string().min(1),
    value: z.unknown().optional(),
  }),
]);

export type PatchReview = z.infer<typeof PatchReviewSchema>;
export type PatchOp = z.infer<typeof PatchOpSchema>;

interface OpContext {
  readonly opIndex: number;
  readonly op: string;
  readonly path: string;
}

function refuse(ctx: OpContext, message: string, hint: string): never {
  throw new Refusal("BAD_REQUEST", message, {
    opIndex: ctx.opIndex,
    op: ctx.op,
    path: ctx.path,
    hint,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSafeKey(key: string, ctx: OpContext, contextLabel: string): void {
  if (FORBIDDEN_KEYS.has(key)) {
    refuse(
      ctx,
      `Forbidden key "${key}" rejected in ${contextLabel}.`,
      'Keys "__proto__", "constructor", and "prototype" are disallowed for security.',
    );
  }
}

function assertSafeValue(value: unknown, ctx: OpContext, keyPath = "value"): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertSafeValue(value[i], ctx, `${keyPath}[${i}]`);
    }
    return;
  }

  if (typeof value !== "object" || value === null) return;

  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    refuse(
      ctx,
      `Unsupported non-plain object at ${keyPath}.`,
      "Pass plain JSON objects, arrays, and primitives only.",
    );
  }

  for (const key of Object.keys(value)) {
    assertSafeKey(key, ctx, keyPath);
    const child = (value as Record<string, unknown>)[key];
    assertSafeValue(child, ctx, `${keyPath}.${key}`);
  }
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }

  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (val !== undefined && !FORBIDDEN_KEYS.has(key)) {
        out[key] = cloneJsonValue(val);
      }
    }
    return out;
  }

  return value;
}

function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || FORBIDDEN_KEYS.has(key)) continue;

    const existing = result[key];
    if (isPlainRecord(existing) && isPlainRecord(value)) {
      result[key] = deepMerge(existing, value);
    } else {
      result[key] = cloneJsonValue(value);
    }
  }

  return result;
}

/**
 * Normalizes a page route or file path (`"home"`, `"services/commercial"`, or
 * `"content/pages/services/commercial.json"`) into its canonical `content/pages/<route>.json` path.
 */
export function resolvePageFilePath(
  page: string,
  errorCtx?: { readonly opIndex: number; readonly op: string },
): string {
  const trimmed = page.trim();
  const ctx: OpContext = {
    opIndex: errorCtx?.opIndex ?? 0,
    op: errorCtx?.op ?? "resolve_page",
    path: trimmed,
  };

  if (trimmed.length === 0) {
    refuse(
      ctx,
      "Page identifier cannot be empty.",
      'Pass a route like "home", "services/commercial", or "content/pages/home.json".',
    );
  }

  if (trimmed.startsWith(EDITABLE_ROOT) && !trimmed.startsWith(PAGES_DIR)) {
    refuse(
      ctx,
      `Page path "${trimmed}" must live under ${PAGES_DIR}.`,
      'Pass a route like "home", "services/commercial", or "content/pages/<route>.json".',
    );
  }

  let route = trimmed;
  if (route.startsWith(PAGES_DIR)) {
    route = route.slice(PAGES_DIR.length);
  }
  if (route.endsWith(JSON_EXTENSION)) {
    route = route.slice(0, -JSON_EXTENSION.length);
  }
  if (route.startsWith("/")) {
    route = route.slice(1);
  }

  const segments = route.split("/");
  if (segments.length === 0 || segments.length > MAX_PAGE_DEPTH) {
    refuse(
      ctx,
      `Invalid page route "${page}": route depth must be between 1 and ${MAX_PAGE_DEPTH} segments.`,
      'Use lowercase kebab-case segments such as "home" or "services/commercial".',
    );
  }

  for (const segment of segments) {
    if (!PAGE_SEGMENT_PATTERN.test(segment)) {
      refuse(
        ctx,
        `Invalid page route segment "${segment}" in "${page}".`,
        'Each route segment must be lowercase kebab-case (e.g. "home", "services/commercial").',
      );
    }
  }

  return `${PAGES_DIR}${segments.join("/")}${JSON_EXTENSION}`;
}

function serializeJson(doc: unknown): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function readJsonObject(files: Record<string, string>, ctx: OpContext): Record<string, unknown> {
  if (!Object.hasOwn(files, ctx.path)) {
    refuse(
      ctx,
      `Target file "${ctx.path}" does not exist.`,
      `Create "${ctx.path}" first with "set_file" or check the path with read_site.`,
    );
  }

  const raw = files[ctx.path] ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    refuse(
      ctx,
      `Target file "${ctx.path}" contains invalid JSON: ${detail}`,
      `Fix the JSON syntax in "${ctx.path}" or replace it with "set_file".`,
    );
  }

  if (!isPlainRecord(parsed)) {
    refuse(
      ctx,
      `Target file "${ctx.path}" must contain a JSON object at the root.`,
      `Ensure "${ctx.path}" is a JSON object document.`,
    );
  }

  return parsed;
}

function readPageSections(doc: Record<string, unknown>, ctx: OpContext): Record<string, unknown>[] {
  const rawSections = doc.sections;
  if (!Array.isArray(rawSections)) {
    refuse(
      ctx,
      `Page "${ctx.path}" is missing a valid "sections" array.`,
      `Ensure "${ctx.path}" has a top-level "sections" array.`,
    );
  }

  const sections: Record<string, unknown>[] = [];
  for (let i = 0; i < rawSections.length; i++) {
    const entry = rawSections[i];
    if (!isPlainRecord(entry)) {
      refuse(
        ctx,
        `Section at index ${i} in "${ctx.path}" is not a JSON object.`,
        `Repair "${ctx.path}" so every element of "sections" is an object.`,
      );
    }
    sections.push(entry);
  }

  return sections;
}

function locateSectionIndex(
  sections: readonly Record<string, unknown>[],
  index: number | undefined,
  sectionId: string | undefined,
  ctx: OpContext,
): number {
  if (index === undefined && sectionId === undefined) {
    refuse(
      ctx,
      `Operation "${ctx.op}" requires either "index" or "sectionId".`,
      'Pass a 0-based "index" or the section\'s "sectionId" to identify which section to target.',
    );
  }

  let resolvedById: number | undefined;
  if (sectionId !== undefined) {
    const found = sections.findIndex((section) => section.id === sectionId);
    if (found === -1) {
      refuse(
        ctx,
        `No section with id "${sectionId}" found in "${ctx.path}".`,
        'Check existing section ids with read_site or target by 0-based "index".',
      );
    }
    resolvedById = found;
  }

  if (index !== undefined) {
    if (!Number.isInteger(index) || index < 0 || index >= sections.length) {
      refuse(
        ctx,
        `Section index ${index} is out of bounds for "${ctx.path}" (length ${sections.length}).`,
        sections.length === 0
          ? 'The page has no sections yet; use "insert_section" first.'
          : `Use an index between 0 and ${sections.length - 1}.`,
      );
    }

    if (resolvedById !== undefined && resolvedById !== index) {
      refuse(
        ctx,
        `Both "index" (${index}) and "sectionId" ("${sectionId}" at index ${resolvedById}) were provided and disagree.`,
        'Specify either "index" or "sectionId", or ensure they refer to the same section.',
      );
    }

    return index;
  }

  return resolvedById ?? 0;
}

function parseJsonPointer(pointer: string, ctx: OpContext): string[] {
  if (!pointer.startsWith("/")) {
    refuse(
      ctx,
      `Invalid JSON pointer "${pointer}": must start with "/".`,
      'Use RFC 6901 JSON Pointer syntax starting with "/", e.g. "/sections/0/headline".',
    );
  }

  const rawSegments = pointer.slice(1).split("/");
  const decoded: string[] = [];

  for (const raw of rawSegments) {
    if (INVALID_POINTER_ESCAPE.test(raw)) {
      refuse(
        ctx,
        `Invalid escape sequence in JSON pointer "${pointer}".`,
        'In RFC 6901 JSON Pointers, "~" must be escaped as "~0" and "/" as "~1".',
      );
    }
    const segment = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    assertSafeKey(segment, ctx, `JSON pointer "${pointer}"`);
    decoded.push(segment);
  }

  return decoded;
}

function parseArrayIndex(segment: string, ctx: OpContext, pointer: string): number {
  if (!CANONICAL_INDEX_PATTERN.test(segment)) {
    refuse(
      ctx,
      `Invalid array index "${segment}" in JSON pointer "${pointer}".`,
      'Array segments must be canonical non-negative integers (0, 1, 2, ...) or "-" when adding.',
    );
  }
  return Number.parseInt(segment, 10);
}

function applyJsonPointerOp(
  doc: Record<string, unknown>,
  action: "add" | "replace" | "remove",
  pointer: string,
  value: unknown,
  ctx: OpContext,
): void {
  const segments = parseJsonPointer(pointer, ctx);

  if ((action === "add" || action === "replace") && value === undefined) {
    refuse(
      ctx,
      `JSON patch "${action}" at "${pointer}" requires a "value".`,
      'Provide a JSON "value" for "add" and "replace" actions.',
    );
  }

  if (action === "add" || action === "replace") {
    assertSafeValue(value, ctx, `json_patch(${pointer})`);
  }

  let current: unknown = doc;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i] ?? "";

    if (Array.isArray(current)) {
      const idx = parseArrayIndex(seg, ctx, pointer);
      if (idx >= current.length) {
        refuse(
          ctx,
          `Array index ${idx} out of bounds while traversing "${pointer}" (length ${current.length}).`,
          `Check the array length in "${ctx.path}" before patching.`,
        );
      }
      current = current[idx];
      continue;
    }

    if (isPlainRecord(current)) {
      if (!Object.hasOwn(current, seg)) {
        refuse(
          ctx,
          `Missing intermediate key "${seg}" while traversing "${pointer}" in "${ctx.path}".`,
          `Create parent object "${seg}" before patching nested paths.`,
        );
      }
      current = current[seg];
      continue;
    }

    refuse(
      ctx,
      `Cannot traverse through non-container at "${seg}" in JSON pointer "${pointer}".`,
      `Verify the path structure in "${ctx.path}" with read_site.`,
    );
  }

  const last = segments[segments.length - 1] ?? "";

  if (Array.isArray(current)) {
    if (action === "add") {
      if (last === "-") {
        current.push(cloneJsonValue(value));
        return;
      }
      const idx = parseArrayIndex(last, ctx, pointer);
      if (idx > current.length) {
        refuse(
          ctx,
          `Array index ${idx} out of bounds for "add" at "${pointer}" (length ${current.length}).`,
          `Use an index between 0 and ${current.length}, or "-" to append.`,
        );
      }
      current.splice(idx, 0, cloneJsonValue(value));
      return;
    }

    const idx = parseArrayIndex(last, ctx, pointer);
    if (idx >= current.length) {
      refuse(
        ctx,
        `Array index ${idx} out of bounds for "${action}" at "${pointer}" (length ${current.length}).`,
        current.length === 0
          ? "The target array is empty."
          : `Use an index between 0 and ${current.length - 1}.`,
      );
    }

    if (action === "replace") {
      current[idx] = cloneJsonValue(value);
      return;
    }

    current.splice(idx, 1);
    return;
  }

  if (isPlainRecord(current)) {
    if (action === "add") {
      current[last] = cloneJsonValue(value);
      return;
    }

    if (!Object.hasOwn(current, last)) {
      refuse(
        ctx,
        `Cannot "${action}" missing key "${last}" at "${pointer}" in "${ctx.path}".`,
        action === "replace"
          ? 'Use action "add" to create a new key, or check the existing key name.'
          : "Verify the key exists before removing it.",
      );
    }

    if (action === "replace") {
      current[last] = cloneJsonValue(value);
      return;
    }

    delete current[last];
    return;
  }

  refuse(
    ctx,
    `Parent at "${pointer}" is neither an object nor an array.`,
    `Target an object property or array element inside "${ctx.path}".`,
  );
}

function buildReviewEntry(review: PatchReview): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    quote: review.quote,
    author: review.author,
  };
  if (review.role !== undefined) entry.role = review.role;
  if (review.location !== undefined) entry.location = review.location;
  if (review.rating !== undefined) entry.rating = review.rating;
  if (review.service !== undefined) entry.service = review.service;
  return entry;
}

/**
 * Applies a sequence of structured `PatchOp` operations against a fresh clone of `current`
 * and returns the materialized full file map (pretty-printed JSON for structured documents).
 * Never mutates `current` and never runs full site validation — callers validate the
 * resulting bundle through `siteContent(next)`.
 */
export function applyPatchOps(current: Files, ops: readonly PatchOp[]): Record<string, string> {
  const next: Record<string, string> = { ...current };

  for (let opIndex = 0; opIndex < ops.length; opIndex++) {
    const op = ops[opIndex];
    if (op === undefined) continue;

    switch (op.op) {
      case "set_file": {
        const ctx: OpContext = { opIndex, op: op.op, path: op.path };
        assertSafeKey(op.path, ctx, "set_file.path");
        next[op.path] = op.content;
        break;
      }

      case "delete_file": {
        const ctx: OpContext = { opIndex, op: op.op, path: op.path };
        assertSafeKey(op.path, ctx, "delete_file.path");
        if (!Object.hasOwn(next, op.path)) {
          refuse(
            ctx,
            `Cannot delete missing file "${op.path}".`,
            "Check existing file paths with read_site before deleting.",
          );
        }
        delete next[op.path];
        break;
      }

      case "insert_section": {
        const path = resolvePageFilePath(op.page, { opIndex, op: op.op });
        const ctx: OpContext = { opIndex, op: op.op, path };
        assertSafeValue(op.section, ctx, "insert_section.section");

        const doc = readJsonObject(next, ctx);
        const sections = readPageSections(doc, ctx);
        const targetIndex = op.index ?? sections.length;

        if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex > sections.length) {
          refuse(
            ctx,
            `Insert index ${targetIndex} is out of bounds for "${path}" (length ${sections.length}).`,
            `Use an index between 0 and ${sections.length}, or omit "index" to append.`,
          );
        }

        const clonedSection = cloneJsonValue(op.section) as Record<string, unknown>;
        sections.splice(targetIndex, 0, clonedSection);
        doc.sections = sections;
        next[path] = serializeJson(doc);
        break;
      }

      case "update_section": {
        const path = resolvePageFilePath(op.page, { opIndex, op: op.op });
        const ctx: OpContext = { opIndex, op: op.op, path };
        assertSafeValue(op.patch, ctx, "update_section.patch");

        const doc = readJsonObject(next, ctx);
        const sections = readPageSections(doc, ctx);
        const idx = locateSectionIndex(sections, op.index, op.sectionId, ctx);
        const existing = sections[idx];

        if (existing === undefined) {
          refuse(
            ctx,
            `Section at index ${idx} not found in "${path}".`,
            "Check the section list with read_site.",
          );
        }

        sections[idx] = deepMerge(existing, op.patch);
        doc.sections = sections;
        next[path] = serializeJson(doc);
        break;
      }

      case "move_section": {
        const path = resolvePageFilePath(op.page, { opIndex, op: op.op });
        const ctx: OpContext = { opIndex, op: op.op, path };

        const doc = readJsonObject(next, ctx);
        const sections = readPageSections(doc, ctx);

        if (
          !Number.isInteger(op.fromIndex) ||
          op.fromIndex < 0 ||
          op.fromIndex >= sections.length
        ) {
          refuse(
            ctx,
            `fromIndex ${op.fromIndex} is out of bounds for "${path}" (length ${sections.length}).`,
            sections.length === 0
              ? "The page has no sections to move."
              : `Use a fromIndex between 0 and ${sections.length - 1}.`,
          );
        }

        if (!Number.isInteger(op.toIndex) || op.toIndex < 0 || op.toIndex >= sections.length) {
          refuse(
            ctx,
            `toIndex ${op.toIndex} is out of bounds for "${path}" (length ${sections.length}).`,
            sections.length === 0
              ? "The page has no sections to move."
              : `Use a toIndex between 0 and ${sections.length - 1}.`,
          );
        }

        const [moved] = sections.splice(op.fromIndex, 1);
        if (moved !== undefined) {
          sections.splice(op.toIndex, 0, moved);
        }
        doc.sections = sections;
        next[path] = serializeJson(doc);
        break;
      }

      case "remove_section": {
        const path = resolvePageFilePath(op.page, { opIndex, op: op.op });
        const ctx: OpContext = { opIndex, op: op.op, path };

        const doc = readJsonObject(next, ctx);
        const sections = readPageSections(doc, ctx);
        const idx = locateSectionIndex(sections, op.index, op.sectionId, ctx);

        sections.splice(idx, 1);
        doc.sections = sections;
        next[path] = serializeJson(doc);
        break;
      }

      case "patch_theme": {
        const ctx: OpContext = { opIndex, op: op.op, path: THEME_FILE };
        assertSafeValue(op.patch, ctx, "patch_theme.patch");

        const doc = Object.hasOwn(next, THEME_FILE)
          ? readJsonObject(next, ctx)
          : { schemaVersion: SCHEMA_VERSION };

        const merged = deepMerge(doc, op.patch);
        next[THEME_FILE] = serializeJson(merged);
        break;
      }

      case "patch_business": {
        const ctx: OpContext = { opIndex, op: op.op, path: BUSINESS_FILE };
        assertSafeValue(op.patch, ctx, "patch_business.patch");

        const doc = readJsonObject(next, ctx);
        const merged = deepMerge(doc, op.patch);
        next[BUSINESS_FILE] = serializeJson(merged);
        break;
      }

      case "patch_nav": {
        const ctx: OpContext = { opIndex, op: op.op, path: NAV_FILE };
        assertSafeValue(op.patch, ctx, "patch_nav.patch");

        const doc = readJsonObject(next, ctx);
        const merged = deepMerge(doc, op.patch);
        next[NAV_FILE] = serializeJson(merged);
        break;
      }

      case "append_review": {
        const path = resolvePageFilePath(op.page ?? "home", { opIndex, op: op.op });
        const ctx: OpContext = { opIndex, op: op.op, path };
        assertSafeValue(op.review, ctx, "append_review.review");

        const doc = readJsonObject(next, ctx);
        const sections = readPageSections(doc, ctx);

        let targetIdx: number;
        if (op.sectionIndex !== undefined) {
          if (
            !Number.isInteger(op.sectionIndex) ||
            op.sectionIndex < 0 ||
            op.sectionIndex >= sections.length
          ) {
            refuse(
              ctx,
              `sectionIndex ${op.sectionIndex} is out of bounds for "${path}" (length ${sections.length}).`,
              sections.length === 0
                ? 'Insert a "reviews" section first with "insert_section".'
                : `Use a sectionIndex between 0 and ${sections.length - 1}, or omit it to target the first reviews section.`,
            );
          }

          const candidate = sections[op.sectionIndex];
          if (candidate?.type !== "reviews") {
            refuse(
              ctx,
              `Section at index ${op.sectionIndex} in "${path}" has type "${String(candidate?.type)}", expected "reviews".`,
              'Pass the index of a "reviews" section or omit "sectionIndex" to auto-locate the first reviews section.',
            );
          }
          targetIdx = op.sectionIndex;
        } else {
          targetIdx = sections.findIndex((section) => section.type === "reviews");
          if (targetIdx === -1) {
            refuse(
              ctx,
              `No "reviews" section found in "${path}".`,
              'Add a "reviews" section with "insert_section" before calling "append_review".',
            );
          }
        }

        const reviewSection = sections[targetIdx];
        if (reviewSection === undefined) {
          refuse(
            ctx,
            `Reviews section at index ${targetIdx} not found in "${path}".`,
            'Add a "reviews" section with "insert_section".',
          );
        }

        const items = reviewSection.items;
        if (items !== undefined && !Array.isArray(items)) {
          refuse(
            ctx,
            `Reviews section at index ${targetIdx} in "${path}" has a non-array "items" field.`,
            'Repair "items" to be an array of review objects.',
          );
        }

        const nextItems = Array.isArray(items) ? [...items] : [];
        nextItems.push(buildReviewEntry(op.review));
        sections[targetIdx] = { ...reviewSection, items: nextItems };
        doc.sections = sections;
        next[path] = serializeJson(doc);
        break;
      }

      case "json_patch": {
        const ctx: OpContext = { opIndex, op: op.op, path: op.path };
        assertSafeKey(op.path, ctx, "json_patch.path");

        const doc = readJsonObject(next, ctx);
        applyJsonPointerOp(doc, op.action, op.pointer, op.value, ctx);
        next[op.path] = serializeJson(doc);
        break;
      }
    }
  }

  return next;
}
