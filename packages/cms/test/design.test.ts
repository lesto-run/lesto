import { describe, expect, test } from "vitest";
import {
  ART_DIRECTION_KITS,
  assertSchemaVersion,
  auditPaletteNonThrowing,
  buildFontCss,
  compileStylesheet,
  compileTheme,
  contrastRatio,
  CURATED_FONTS,
  FONT_IDS,
  formatOklch,
  formatZodIssues,
  MAX_STYLESHEET_BYTES,
  oklchToSrgb,
  parseBusiness,
  parseColor,
  parseNav,
  parsePage,
  parseTheme,
  pickReadableForeground,
  relativeLuminance,
  resolveAndAuditPalette,
  SCHEMA_VERSION,
  serveFontRequest,
  srgbToOklch,
  type KitId,
  type Page,
} from "../src/design";
import { Refusal } from "../src/refusal";

function captureRefusal(fn: () => unknown): Refusal {
  try {
    fn();
  } catch (err) {
    if (err instanceof Refusal) return err;
    throw err;
  }
  throw new Error("Expected function to throw Refusal, but it succeeded.");
}

function makeFakeR2Bucket(entries: Record<string, Uint8Array>): R2Bucket {
  const store = new Map<string, Uint8Array>(Object.entries(entries));
  return {
    async get(key: string) {
      const bytes = store.get(key);
      if (bytes === undefined) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      } as unknown as R2ObjectBody;
    },
    async put(key: string, value: ArrayBuffer | Uint8Array) {
      store.set(key, value instanceof Uint8Array ? value : new Uint8Array(value));
      return null as unknown as R2Object;
    },
  } as unknown as R2Bucket;
}

describe("OKLCH colour engine & WCAG 2.1 contrast", () => {
  test("parses #rgb, #rrggbb, oklch(L C H), oklch(L% C H) and rejects invalid strings", () => {
    const white = parseColor("#fff");
    expect(white).not.toBeNull();
    expect(white?.srgb).toEqual([1, 1, 1]);
    expect(white?.l).toBeCloseTo(1, 3);

    const black = parseColor("#000000");
    expect(black).not.toBeNull();
    expect(black?.srgb).toEqual([0, 0, 0]);
    expect(black?.l).toBeCloseTo(0, 3);

    const oklchDec = parseColor("oklch(0.45 0.14 250)");
    const oklchPct = parseColor("oklch(45% 0.14 250deg)");
    expect(oklchDec).not.toBeNull();
    expect(oklchPct).not.toBeNull();
    expect(oklchDec?.l).toBeCloseTo(oklchPct?.l ?? -1, 5);
    expect(oklchDec?.c).toBeCloseTo(oklchPct?.c ?? -1, 5);
    expect(oklchDec?.h).toBeCloseTo(oklchPct?.h ?? -1, 5);

    expect(parseColor("oklch(1.2 0.1 250)")).toBeNull();
    expect(parseColor("oklch(0.5 -0.1 250)")).toBeNull();
    expect(parseColor("rgb(255, 0, 0)")).toBeNull();
    expect(parseColor("#12345")).toBeNull();
    expect(parseColor("not-a-color")).toBeNull();
  });

  test("round-trips sRGB <-> OKLCH accurately across chromatic and achromatic colours", () => {
    const samples: readonly (readonly [number, number, number])[] = [
      [0, 0, 0],
      [1, 1, 1],
      [0.5, 0.5, 0.5],
      [0.82, 0.24, 0.18],
      [0.14, 0.41, 0.72],
      [0.18, 0.52, 0.34],
      [0.95, 0.88, 0.72],
    ];

    for (const [r, g, b] of samples) {
      const [l, c, h] = srgbToOklch(r, g, b);
      const [r2, g2, b2] = oklchToSrgb(l, c, h);
      expect(r2).toBeCloseTo(r, 3);
      expect(g2).toBeCloseTo(g, 3);
      expect(b2).toBeCloseTo(b, 3);
    }

    expect(formatOklch(0.45, 0.14, 250)).toBe("oklch(0.45 0.14 250)");
    expect(formatOklch(0.5, 0, 120)).toBe("oklch(0.5 0 0)");
  });

  test("computes exact WCAG 2.1 relative luminance and contrast ratios", () => {
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([1, 1, 1])).toBe(1);

    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 4);
    expect(contrastRatio("#ffffff", "#000")).toBeCloseTo(21, 4);
    expect(contrastRatio("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#767676", "#ffffff")).toBeLessThan(4.6);
    expect(contrastRatio("#777777", "#ffffff")).toBeLessThan(4.5);

    const oklchRatio = contrastRatio("oklch(0.18 0.02 255)", "oklch(0.985 0.004 250)");
    expect(oklchRatio).toBeGreaterThan(14);
  });

  test("pickReadableForeground always selects a >= 4.5:1 foreground", () => {
    const onDark = pickReadableForeground("#111827");
    expect(contrastRatio(onDark, "#111827")).toBeGreaterThanOrEqual(4.5);

    const onLight = pickReadableForeground("#f9fafb");
    expect(contrastRatio(onLight, "#f9fafb")).toBeGreaterThanOrEqual(4.5);

    const onMid = pickReadableForeground("#808080", "#666666", "#999999");
    expect(contrastRatio(onMid, "#808080")).toBeGreaterThanOrEqual(4.5);
  });

  test("auto-derives secondary tokens that guarantee WCAG AA contrast", () => {
    const lightResult = resolveAndAuditPalette({
      background: "#fafaf8",
      foreground: "#171717",
      primary: "oklch(0.45 0.16 250)",
      accent: "oklch(0.75 0.15 75)",
    });

    expect(lightResult.checks.length).toBe(8);
    expect(lightResult.checks.every((c) => c.pass)).toBe(true);
    expect(lightResult.palette.primaryForeground).toBeTruthy();
    expect(lightResult.palette.mutedForeground).toBeTruthy();
    expect(lightResult.palette.darkBackground).toBeTruthy();

    const darkCanvasResult = resolveAndAuditPalette({
      background: "oklch(0.16 0.015 260)",
      foreground: "oklch(0.96 0.005 90)",
      primary: "oklch(0.72 0.14 230)",
      accent: "oklch(0.78 0.14 65)",
    });
    expect(darkCanvasResult.checks.every((c) => c.pass)).toBe(true);
  });

  test("throws coded Refusal(BAD_CONTENT) with exact JSON path and ratio on failing AA contrast", () => {
    const bodyFail = captureRefusal(() =>
      resolveAndAuditPalette(
        {
          background: "#ffffff",
          foreground: "#999999",
          primary: "#1d4ed8",
          accent: "#b45309",
        },
        "content/theme.json",
      ),
    );
    expect(bodyFail.code).toBe("BAD_CONTENT");
    expect(bodyFail.message).toContain("content/theme.json → colors.foreground");
    expect(bodyFail.message).toContain("< 4.5:1");
    expect(bodyFail.details.path).toBe("content/theme.json");
    expect(bodyFail.details.jsonPath).toBe("colors.foreground");
    expect(bodyFail.details.pair).toBe("body text");
    expect(typeof bodyFail.details.ratio).toBe("number");
    expect(bodyFail.details.required).toBe(4.5);

    const primaryFail = captureRefusal(() =>
      resolveAndAuditPalette(
        {
          background: "#ffffff",
          foreground: "#111111",
          primary: "#60a5fa",
          primaryForeground: "#ffffff",
          accent: "#b45309",
        },
        "content/theme.json",
      ),
    );
    expect(primaryFail.code).toBe("BAD_CONTENT");
    expect(primaryFail.message).toContain("content/theme.json → colors.primaryForeground");
    expect(primaryFail.details.jsonPath).toBe("colors.primaryForeground");
    expect(primaryFail.details.pair).toBe("primary button");
    expect(Number(primaryFail.details.ratio)).toBeLessThan(4.5);

    const darkBandFail = captureRefusal(() =>
      resolveAndAuditPalette(
        {
          background: "#ffffff",
          foreground: "#111111",
          primary: "#1d4ed8",
          accent: "#b45309",
          darkBackground: "#1e293b",
          darkForeground: "#475569",
        },
        "content/theme.json",
      ),
    );
    expect(darkBandFail.code).toBe("BAD_CONTENT");
    expect(darkBandFail.details.jsonPath).toBe("colors.darkForeground");
    expect(darkBandFail.details.pair).toBe("inverted dark band");
  });

  test("auditPaletteNonThrowing reports failures without throwing for live studio inspection", () => {
    const audit = auditPaletteNonThrowing({
      background: "#ffffff",
      foreground: "#111111",
      primary: "#fbbf24",
      primaryForeground: "#ffffff",
      accent: "#b45309",
    });

    const primaryCheck = audit.checks.find((c) => c.foregroundPath === "colors.primaryForeground");
    expect(primaryCheck).toBeDefined();
    expect(primaryCheck?.pass).toBe(false);
    expect(primaryCheck?.aaa).toBe(false);
    expect(primaryCheck?.ratio).toBeLessThan(4.5);
  });
});

describe("Art-direction kits, schemaVersion & Zod schemas", () => {
  test("all 4 art-direction kits compile cleanly and pass every WCAG AA check", () => {
    const kitIds = Object.keys(ART_DIRECTION_KITS) as KitId[];
    expect(kitIds).toEqual([
      "craft-trades",
      "editorial-studio",
      "architectural-brutalist",
      "modern-atelier",
    ]);

    for (const kitId of kitIds) {
      const theme = parseTheme({ schemaVersion: SCHEMA_VERSION, kit: kitId });
      const compiled = compileTheme(theme, `content/theme.${kitId}.json`);
      expect(compiled.kit).toBe(kitId);
      expect(compiled.checks.every((check) => check.pass)).toBe(true);
      expect(compiled.cssVarsBlock).toContain("--background:");
      expect(compiled.cssVarsBlock).toContain("--primary-foreground:");
      expect(compiled.cssVarsBlock).toContain("--dark-bg:");
    }
  });

  test("refuses missing or unsupported schemaVersion with coded Refusal", () => {
    const missing = captureRefusal(() =>
      assertSchemaVersion({ title: "Home" }, "content/pages/home.json"),
    );
    expect(missing.code).toBe("BAD_CONTENT");
    expect(missing.details.path).toBe("content/pages/home.json");
    expect(missing.details.schemaVersion).toBeUndefined();

    const wrongVersion = captureRefusal(() =>
      assertSchemaVersion({ schemaVersion: 2, title: "Home" }, "content/pages/home.json"),
    );
    expect(wrongVersion.code).toBe("BAD_CONTENT");
    expect(wrongVersion.message).toContain("schemaVersion 2");
    expect(wrongVersion.details.schemaVersion).toBe(2);
  });

  test("formats exact nested Zod JSON paths in Refusal messages and details", () => {
    const refusal = captureRefusal(() =>
      parsePage(
        {
          schemaVersion: 1,
          title: "Home",
          description: "Desc",
          sections: [
            {
              type: "services",
              heading: "Services",
              items: [
                {
                  title: "Panel Upgrade",
                  summary: "200A upgrade",
                  price: 1200,
                },
              ],
            },
          ],
        },
        "content/pages/home.json",
      ),
    );

    expect(refusal.code).toBe("BAD_CONTENT");
    expect(refusal.message).toContain("content/pages/home.json → sections[0].items[0].price");
    expect(refusal.details.jsonPath).toBe("sections[0].items[0].price");

    expect(typeof formatZodIssues).toBe("function");
  });

  test("parses BusinessSchema and NavSchema and rejects invalid map URLs or script hrefs", () => {
    const business = parseBusiness({
      schemaVersion: 1,
      businessType: "Electrician",
      phone: "(503) 555-0199",
      email: "hello@northstar-electric.example",
      address: {
        street: "412 NW Industrial Way",
        city: "Portland",
        region: "OR",
        postalCode: "97209",
      },
      hours: [{ days: ["Mo", "Tu", "We", "Th", "Fr"], opens: "07:00", closes: "18:00" }],
      serviceAreas: ["Portland", "Beaverton"],
      services: [{ name: "Panel Upgrade", summary: "200A residential service", price: "$2,400+" }],
      mapEmbedUrl: "https://www.google.com/maps/embed?pb=!1m18!1m12",
      aggregateRating: { rating: 4.9, count: 184 },
    });
    expect(business.businessType).toBe("Electrician");

    const badMap = captureRefusal(() =>
      parseBusiness({
        schemaVersion: 1,
        phone: "555-0100",
        email: "ops@example.com",
        address: { street: "1 Main", city: "PDX", region: "OR", postalCode: "97201" },
        hours: [],
        serviceAreas: [],
        services: [],
        mapEmbedUrl: "https://evil.example/maps/embed?q=phish",
      }),
    );
    expect(badMap.code).toBe("BAD_CONTENT");
    expect(badMap.details.jsonPath).toBe("mapEmbedUrl");

    const nav = parseNav({
      schemaVersion: 1,
      header: [
        {
          label: "Services",
          href: "/services",
          children: [{ label: "Panel Upgrades", href: "/services#panels" }],
        },
        { label: "Contact", href: "/contact" },
      ],
      headerCta: { label: "Call (503) 555-0199", href: "tel:+15035550199", style: "phone" },
      footerColumns: [{ heading: "Company", links: [{ label: "About", href: "/about" }] }],
      legalLinks: [{ label: "Privacy", href: "/privacy" }],
    });
    expect(nav.header.length).toBe(2);

    const badHref = captureRefusal(() =>
      parseNav({
        schemaVersion: 1,
        header: [{ label: "XSS", href: "javascript:alert(1)" }],
        footerColumns: [],
      }),
    );
    expect(badHref.code).toBe("BAD_CONTENT");
    expect(badHref.details.jsonPath).toBe("header[0].href");
  });

  test("parses all 11 section types cleanly in PageSchema", () => {
    const fullPage: Page = parsePage({
      schemaVersion: 1,
      title: "All 11 Sections",
      description: "Comprehensive section coverage test",
      sections: [
        {
          type: "hero",
          variant: "asymmetric",
          eyebrow: "Licensed & Bonded",
          announcement: "Same-day dispatch available",
          headline: "Precision Electrical Work Built to Last",
          subheadline: "Master electricians serving Portland homes and commercial spaces.",
          primaryCta: { label: "Request Estimate", href: "/contact", style: "primary" },
          secondaryCta: { label: "Call Now", href: "tel:+15035550199", style: "outline" },
          media: {
            image: `image:${"a".repeat(64)}`,
            alt: "Clean electrical panel installation",
            width: 1200,
            height: 800,
            aspectRatio: "3/2",
          },
          stats: [{ value: "24/7", label: "Emergency Response" }],
          badges: ["CCB #219844", "5-Year Warranty"],
        },
        {
          type: "intro",
          variant: "offset-grid",
          heading: "Craftsmanship Without Shortcuts",
          body: "Every conduit run is laser-leveled and every circuit is labeled.",
          highlights: ["Upfront flat-rate pricing", "Background-checked technicians"],
          statCallout: { value: "18 yrs", label: "Serving the metro area" },
        },
        {
          type: "services",
          variant: "bento",
          heading: "Core Services",
          lead: "Residential and light commercial electrical upgrades.",
          items: [
            {
              title: "200A Panel Upgrades",
              summary: "Modernize legacy breaker boxes safely.",
              price: "From $2,400",
              badge: "Most Requested",
              features: ["Permit included", "Full surge protection"],
            },
          ],
        },
        {
          type: "proof-band",
          surface: "dark",
          variant: "monumental",
          heading: "Trusted Across 4,200+ Jobs",
          stats: [
            { value: "4.9★", label: "Google Rating" },
            { value: "4,200+", label: "Completed Projects" },
          ],
          cta: { label: "See Reviews", href: "#reviews" },
        },
        {
          type: "reviews",
          id: "reviews",
          variant: "cards",
          heading: "What Homeowners Say",
          ratingSummary: "4.9 out of 5 across 184 verified reviews",
          items: [
            {
              quote: "Showed up on time, explained every breaker, left the garage spotless.",
              author: "Elena Ramirez",
              location: "Laurelhurst",
              rating: 5,
              service: "Panel Upgrade",
            },
          ],
        },
        {
          type: "values",
          variant: "numbered",
          heading: "How We Work",
          items: [
            {
              number: "01",
              title: "Written Quote First",
              description: "No work begins until you approve the exact price.",
            },
          ],
        },
        {
          type: "logos",
          variant: "strip",
          heading: "Certified Equipment Partners",
          items: [{ name: "Square D", caption: "Authorized Installer" }],
        },
        {
          type: "faq",
          variant: "accordion",
          heading: "Common Questions",
          items: [
            {
              question: "Do you pull city permits?",
              answer: "Yes, every permitted job includes city inspection coordination.",
            },
          ],
        },
        {
          type: "cta-band",
          surface: "primary",
          variant: "split",
          heading: "Ready for a Safer Panel?",
          body: "Schedule a free on-site load calculation this week.",
          primaryCta: { label: "Book Assessment", href: "/contact" },
        },
        {
          type: "contact",
          variant: "split-form-map",
          heading: "Get in Touch",
          showHours: true,
          showServiceAreas: true,
          showMap: true,
          serviceOptions: ["Panel Upgrade", "EV Charger", "Troubleshooting"],
          submitLabel: "Send Request",
        },
        {
          type: "prose",
          variant: "legal",
          heading: "Warranty & Licensing",
          updatedAt: "2026-01-15",
          markdown: "All workmanship is backed by a **5-year written warranty**.",
        },
      ],
    });

    expect(fullPage.sections.length).toBe(11);
  });
});

describe("Compiled stylesheet budget, tokens, a11y & perf", () => {
  const REQUIRED_SHADCN_VARS = [
    "--background:",
    "--foreground:",
    "--primary:",
    "--primary-foreground:",
    "--muted:",
    "--muted-foreground:",
    "--accent:",
    "--accent-foreground:",
    "--card:",
    "--card-foreground:",
    "--border:",
    "--radius:",
    "--dark-bg:",
    "--dark-fg:",
    "--dark-muted:",
    "--dark-border:",
  ] as const;

  test("every art-direction kit compiles strictly under 14,336 bytes raw with all invariants", () => {
    const kitIds = Object.keys(ART_DIRECTION_KITS) as KitId[];

    for (const kitId of kitIds) {
      const compiledTheme = compileTheme({ schemaVersion: 1, kit: kitId });
      const offline = compileStylesheet(compiledTheme);
      const selfHosted = compileStylesheet(compiledTheme, { enableSelfHostedFonts: true });

      expect(offline.rawBytes).toBeLessThanOrEqual(MAX_STYLESHEET_BYTES);
      expect(selfHosted.rawBytes).toBeLessThanOrEqual(MAX_STYLESHEET_BYTES);
      expect(offline.preloads).toEqual([]);
      expect(selfHosted.preloads.length).toBeGreaterThanOrEqual(1);
      expect(selfHosted.preloads.length).toBeLessThanOrEqual(2);

      for (const token of REQUIRED_SHADCN_VARS) {
        expect(offline.css).toContain(token);
      }

      expect(offline.css).toContain("content-visibility:auto");
      expect(offline.css).toContain(":focus-visible");
      expect(offline.css).toContain("prefers-reduced-motion:reduce");
      expect(offline.css).toContain(".cms-drawer");
      expect(offline.css).toContain(".cms-dropdown");
      expect(offline.css).toContain(".cms-faq-item");
      expect(offline.css).toContain(".cms-map-facade");
      expect(offline.css).toContain(".cms-hp");
      expect(offline.css).toContain(".cms-skip");
      expect(offline.css).not.toContain("/fonts/");
      expect(selfHosted.css).toContain("font-display:swap");
      expect(selfHosted.css).toContain("/fonts/");
    }
  });
});

describe("Self-hosted font catalogue & Worker route handler", () => {
  test("catalogues all 11 curated fonts with metric-adjusted fallbacks and preload cap", () => {
    expect(FONT_IDS.length).toBe(11);
    for (const id of FONT_IDS) {
      const spec = CURATED_FONTS[id];
      expect(spec.weights.length).toBeGreaterThan(0);
      expect(spec.woff2Path(spec.weights[0] ?? 400)).toBe(`/fonts/${id}-${spec.weights[0]}.woff2`);
      expect(spec.fallbackMetrics.sizeAdjust).toMatch(/%$/);
    }

    const sameFont = buildFontCss("inter", "inter", "jetbrains-mono", {
      enableSelfHostedUrls: true,
    });
    expect(sameFont.preloads).toEqual(["/fonts/inter-700.woff2", "/fonts/inter-400.woff2"]);
    expect(sameFont.css).toContain("Inter Fallback");
  });

  test("serveFontRequest enforces allowlist, blocks traversal, and streams R2 with immutable headers", async () => {
    const woffBytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32]);
    const bucket = makeFakeR2Bucket({
      "fonts/inter-400.woff2": woffBytes,
    });

    const ok = await serveFontRequest(new Request("https://site.example/fonts/inter-400.woff2"), {
      bucket,
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("font/woff2");
    expect(ok.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(ok.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(woffBytes);

    const badPaths = [
      "https://site.example/fonts/unknown-font-400.woff2",
      "https://site.example/fonts/inter-900.woff2",
      "https://site.example/fonts/instrument-serif-700.woff2",
      "https://site.example/fonts/..%2fsecrets-400.woff2",
      "https://site.example/fonts/inter-400.ttf",
      "https://site.example/fonts/nested/inter-400.woff2",
    ];

    for (const url of badPaths) {
      const res = await serveFontRequest(new Request(url), { bucket });
      expect(res.status).toBe(404);
    }

    const postRes = await serveFontRequest(
      new Request("https://site.example/fonts/inter-400.woff2", { method: "POST" }),
      { bucket },
    );
    expect(postRes.status).toBe(405);

    const upstreamRes = await serveFontRequest(
      new Request("https://site.example/fonts/fraunces-600.woff2"),
      {
        bucket,
        fetchUpstream: async () => new Response(woffBytes, { status: 200 }),
      },
    );
    expect(upstreamRes.status).toBe(200);
    expect(upstreamRes.headers.get("Content-Type")).toBe("font/woff2");
  });

  test("skip-link stays completely offscreen and clipped until keyboard focus", () => {
    const theme = compileTheme({ schemaVersion: 1, kit: "editorial-studio" });
    const { css, rawBytes } = compileStylesheet(theme);
    expect(rawBytes).toBeLessThanOrEqual(MAX_STYLESHEET_BYTES);
    expect(css).toContain(".cms-skip{position:fixed;top:-999px;");
    expect(css).toContain("clip-path:inset(50%)");
    expect(css).toContain(".cms-skip:focus,.cms-skip:focus-visible{top:.7rem;opacity:1;");
  });
});
