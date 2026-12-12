import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { siteCheck } from "../src/check";
import { assertEditablePath, pageKeyToPathname, siteContent } from "../src/content";
import { compileTheme } from "../src/design";
import { createSite } from "../src/site/render";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const STARTERS_DIR = resolve(TEST_DIR, "../../../examples/cms/starters");
const STARTER_IDS = ["trades", "editorial-studio"] as const;

function readStarterFiles(starterId: (typeof STARTER_IDS)[number]): Record<string, string> {
  const starterDir = join(STARTERS_DIR, starterId);
  const contentDir = join(starterDir, "content");
  const out: Record<string, string> = {};

  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = relative(starterDir, fullPath).split(sep).join("/");
      out[rel] = readFileSync(fullPath, "utf8");
    }
  };

  walk(contentDir);
  return out;
}

describe("showcase starter bundles", () => {
  for (const starterId of STARTER_IDS) {
    describe(starterId, () => {
      it("passes siteContent(), WCAG AA contrast audit, and scores 100 on siteCheck()", () => {
        const files = readStarterFiles(starterId);
        expect(Object.keys(files).length).toBeGreaterThan(0);

        for (const path of Object.keys(files)) {
          expect(() => assertEditablePath(path)).not.toThrow();
        }

        const parsed = siteContent(files);
        expect(parsed.business).toBeDefined();
        expect(parsed.theme).toBeDefined();
        expect(parsed.nav).toBeDefined();
        expect(parsed.pages).toBeDefined();

        const compiled = compileTheme(parsed.theme!);
        expect(compiled.checks.every((check) => check.pass)).toBe(true);

        for (const [routeKey, page] of Object.entries(parsed.pages ?? {})) {
          const descLen = page.description.trim().length;
          expect(descLen, `${starterId}/${routeKey} description length`).toBeGreaterThanOrEqual(50);
          expect(descLen, `${starterId}/${routeKey} description length`).toBeLessThanOrEqual(160);
          for (const section of page.sections) {
            if ("media" in section && section.media !== undefined) {
              expect(section.media.width).toBe(1200);
              expect(section.media.height).toBe(800);
              expect(section.media.aspectRatio).toBe("3/2");
              expect(section.media.alt.length).toBeGreaterThanOrEqual(20);
            }
            if ("items" in section && Array.isArray(section.items)) {
              for (const item of section.items) {
                if ("media" in item && item.media !== undefined) {
                  expect(item.media.width).toBe(1200);
                  expect(item.media.height).toBe(800);
                  expect(item.media.aspectRatio).toBe("3/2");
                  expect(item.media.alt.length).toBeGreaterThanOrEqual(20);
                }
              }
            }
          }
        }

        const report = siteCheck(files);
        expect(report.summary.errors, JSON.stringify(report.findings, null, 2)).toBe(0);
        expect(report.summary.warnings, JSON.stringify(report.findings, null, 2)).toBe(0);
        expect(report.passed).toBe(true);
        expect(report.score).toBe(100);
      });

      it("renders every page, post, sitemap, and robots.txt with HTTP 200", async () => {
        const files = readStarterFiles(starterId);
        const parsed = siteContent(files);
        const site = createSite(JSON.stringify(parsed));

        const routes = [
          ...Object.keys(parsed.pages ?? {}).map((key) => pageKeyToPathname(key)),
          ...Object.keys(parsed.posts).map((slug) => `/posts/${slug}`),
          "/sitemap.xml",
          "/robots.txt",
        ];

        const env = { SITE_HOST: "example.test", PREVIEW_SECRET: "starter-test-secret" };

        for (const route of routes) {
          const response = await site.fetch(new Request(`https://example.test${route}`), env);
          expect(response.status, `${starterId} route ${route}`).toBe(200);
          const body = await response.text();
          expect(body.length, `${starterId} route ${route} empty body`).toBeGreaterThan(20);
        }
      });

      it("contains zero real third-party business references (MIT-safe fictional copy)", () => {
        const files = readStarterFiles(starterId);
        const combined = Object.values(files).join("\n").toLowerCase();
        expect(combined).not.toContain("r-selectric");
        expect(combined).not.toContain("r&s electric");
        expect(combined).not.toContain("r & s electric");
      });
    });
  }
});
