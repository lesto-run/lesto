// Writes <dist>/self-modules.txt: the Worker's own built modules, so each plan can upload this exact code with new content.
// Usage: bun scripts/self-copy.ts <dist> <wrangler.jsonc>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CONTENT_MODULE, SELF_MODULES, type SelfCode } from "@lesto/cms/ops";
import { readWranglerConfig } from "./wrangler-config";

const MAIN_MODULE = "worker.js";
const NOT_UPLOADED = new Set([CONTENT_MODULE, SELF_MODULES, "README.md"]);
const CONTENT_TYPES: Record<string, string> = { ".js": "application/javascript+module" };

const [dist = "", configPath = ""] = process.argv.slice(2);
const config = readWranglerConfig(configPath);

const modules = readdirSync(dist)
  .filter((name) => !NOT_UPLOADED.has(name) && !name.endsWith(".map"))
  .map((name) => {
    const contentType = CONTENT_TYPES[name.slice(name.lastIndexOf("."))];
    if (contentType === undefined) throw new Error(`${name} in ${dist} has no known module type; teach self-copy.ts about it.`);
    return { name, contentType, text: readFileSync(join(dist, name), "utf8") };
  });
if (!modules.some((module) => module.name === MAIN_MODULE)) throw new Error(`${dist} has no ${MAIN_MODULE}; run the bundle step first.`);

const selfCode: SelfCode = {
  mainModule: MAIN_MODULE,
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags ?? [],
  modules,
};
writeFileSync(join(dist, SELF_MODULES), JSON.stringify(selfCode));
console.log(`wrote ${SELF_MODULES}: ${modules.map((module) => module.name).join(", ")}`);
