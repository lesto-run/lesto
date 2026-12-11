import { join } from "node:path";

import { CONTENT_MODULE, SELF_MODULES, type SelfCode } from "../cloudflare";
import type { WranglerConfig } from "./wrangler-config";

const MAIN_MODULE = "worker.js";
const NOT_UPLOADED = new Set([CONTENT_MODULE, SELF_MODULES, "README.md"]);
const CONTENT_TYPES: Record<string, string> = { ".js": "application/javascript+module" };

// The Worker's own built modules, so each plan can upload this exact code with new content.
export function selfCode(
  config: Pick<WranglerConfig, "compatibility_date" | "compatibility_flags">,
  dist: string,
  files: readonly string[],
  read: (path: string) => string,
): SelfCode {
  const modules = files
    .filter((name) => !NOT_UPLOADED.has(name) && !name.endsWith(".map"))
    .map((name) => {
      const contentType = CONTENT_TYPES[name.slice(name.lastIndexOf("."))];
      if (contentType === undefined)
        throw new Error(`${name} in ${dist} has no known module type; teach self-copy about it.`);
      return { name, contentType, text: read(join(dist, name)) };
    });
  if (!modules.some((module) => module.name === MAIN_MODULE))
    throw new Error(`${dist} has no ${MAIN_MODULE}; run the bundle step first.`);
  return {
    mainModule: MAIN_MODULE,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: [...(config.compatibility_flags ?? [])],
    modules,
  };
}
