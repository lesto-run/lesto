import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const STARTER_IDS = ["trades", "editorial-studio"] as const;

export type StarterId = (typeof STARTER_IDS)[number];

const STARTERS_ROOT = dirname(fileURLToPath(import.meta.url));

function walkFiles(dir: string, rootDir: string, out: Record<string, string>): void {
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, rootDir, out);
      continue;
    }
    if (!entry.isFile()) continue;

    const relPath = relative(rootDir, fullPath).split(sep).join("/");
    out[relPath] = readFileSync(fullPath, "utf8");
  }
}

/**
 * Loads one of the showcase starter bundles (`"trades"` or `"editorial-studio"`)
 * into a `@lesto/cms` `Files` map (`Record<string, string>`) keyed by `"content/..."`.
 */
export function loadStarter(id: StarterId): Record<string, string> {
  const starterDir = join(STARTERS_ROOT, id);
  const contentDir = join(starterDir, "content");
  const files: Record<string, string> = {};
  walkFiles(contentDir, starterDir, files);
  return files;
}
