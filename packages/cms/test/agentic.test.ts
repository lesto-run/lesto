import { describe, expect, it } from "vitest";
import { siteCheck } from "../src/check";
import type { Files } from "../src/content";
import { PageSchema, SCHEMA_VERSION } from "../src/design";
import {
  siteCatalogue,
  siteGuide,
  sitePlaybook,
  type GuideTopic,
  type SectionTypeName,
} from "../src/guide";
import { applyPatchOps, PatchOpSchema, resolvePageFilePath, type PatchOp } from "../src/patch";
import { Refusal } from "../src/refusal";

function jsonFile(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function makeWellCraftedSite(): Files {
  const catalogue = siteCatalogue();

  return {
    "content/site/site.md": [
      "---",
      "name: Alder & Volt Electrical",
      "tagline: Licensed Portland Panel Upgrades & Commercial Service",
      "seoTitle: Alder & Volt Electrical — Portland Electricians",
      "seoDescription: Licensed master electricians serving Portland homes and commercial shops with upfront written quotes.",
      "---",
      "Licensed electrical contractors in Portland, Oregon.",
      "",
    ].join("\n"),
    "content/business.json": jsonFile({
      schemaVersion: SCHEMA_VERSION,
      businessType: "Electrician",
      legalName: "Alder & Volt Electrical LLC",
      foundedYear: 2016,
      licenseNumber: "CCB #219408",
      phone: "(503) 555-0148",
      email: "dispatch@aldervolt.example",
      address: {
        street: "2410 SE Morrison St",
        city: "Portland",
        region: "OR",
        postalCode: "97214",
        country: "US",
      },
      hours: [
        { days: "Mo-Fr", opens: "07:00", closes: "18:00" },
        { days: "Sa", opens: "08:00", closes: "14:00" },
      ],
      serviceAreas: ["Portland", "Beaverton", "Lake Oswego"],
      services: [
        {
          slug: "panel-upgrades",
          name: "200A Main Service & Panel Upgrades",
          summary: "Copper-bus load centre replacements with city permit and inspection.",
          price: "From $3,400",
        },
      ],
    }),
    "content/theme.json": jsonFile({
      schemaVersion: SCHEMA_VERSION,
      kit: "craft-trades",
    }),
    "content/nav.json": jsonFile({
      schemaVersion: SCHEMA_VERSION,
      header: [
        { label: "Services", href: "/#services" },
        { label: "Reviews", href: "/#reviews" },
        { label: "Book a Quote", href: "/#contact" },
      ],
      headerCta: {
        label: "Call (503) 555-0148",
        href: "tel:+15035550148",
        style: "phone",
      },
      footerColumns: [
        {
          heading: "Electrical Services",
          links: [
            { label: "200A Panel Upgrades", href: "/services/panel-upgrades" },
            { label: "Commercial 3-Phase", href: "/services/commercial" },
          ],
        },
      ],
      legalLinks: [{ label: "Privacy Policy", href: "/privacy" }],
    }),
    "content/pages/home.json": jsonFile({
      ...catalogue.examples.craftTradesPage,
      sections: [
        {
          ...catalogue.examples.craftTradesPage.sections[0],
          media: {
            image: "/photos/panel-upgrade.jpg",
            alt: "Licensed master electrician labeling a freshly wired 200-amp copper bus panel",
            aspectRatio: "4/3",
          },
        },
        ...catalogue.examples.craftTradesPage.sections.slice(1),
      ],
    }),
    "content/posts/panel-checklist.md": [
      "---",
      "title: Five Signs Your 1960s Panel Needs an Upgrade",
      "summary: How to spot overloaded breakers, double-tapped lugs, and legacy Zinsco hardware.",
      "published: 2026-03-14",
      "---",
      "Inspecting your main service panel is the fastest method to avoid nuisance trips.",
      "",
    ].join("\n"),
  };
}

function captureRefusal(fn: () => unknown): Refusal {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    return error as Refusal;
  }
  throw new Error("Expected function to throw a Refusal, but it succeeded.");
}

describe("patch.ts — resolvePageFilePath & applyPatchOps", () => {
  it("normalizes page routes and full paths cleanly", () => {
    expect(resolvePageFilePath("home")).toBe("content/pages/home.json");
    expect(resolvePageFilePath("/home")).toBe("content/pages/home.json");
    expect(resolvePageFilePath("services/commercial")).toBe(
      "content/pages/services/commercial.json",
    );
    expect(resolvePageFilePath("content/pages/services/commercial.json")).toBe(
      "content/pages/services/commercial.json",
    );
    expect(resolvePageFilePath("a/b/c")).toBe("content/pages/a/b/c.json");
  });

  it("refuses invalid or unsafe page routes", () => {
    for (const bad of ["", "../secret", "content/theme.json", "a/b/c/d", "HomePage"]) {
      const refusal = captureRefusal(() => resolvePageFilePath(bad));
      expect(refusal.code).toBe("BAD_REQUEST");
    }
  });

  it("supports set_file and delete_file without mutating input", () => {
    const base = makeWellCraftedSite();
    const ops: PatchOp[] = [
      {
        op: "set_file",
        path: "content/posts/spring-tuneup.md",
        content: "---\ntitle: Spring Check\nsummary: Ready.\npublished: 2026-04-01\n---\nBody.\n",
      },
      {
        op: "delete_file",
        path: "content/posts/panel-checklist.md",
      },
    ];

    const next = applyPatchOps(base, ops);
    expect(next["content/posts/spring-tuneup.md"]).toContain("Spring Check");
    expect(next["content/posts/panel-checklist.md"]).toBeUndefined();
    // Original map is untouched
    expect(base["content/posts/panel-checklist.md"]).toBeDefined();
    expect(base["content/posts/spring-tuneup.md"]).toBeUndefined();
  });

  it("supports insert_section, update_section (by index and sectionId), move_section, and remove_section", () => {
    const base = makeWellCraftedSite();
    const commercialPage = jsonFile({
      schemaVersion: SCHEMA_VERSION,
      title: "Commercial Electrical",
      description:
        "Commercial electrical troubleshooting, 3-phase installations, and panel maintenance across Portland.",
      sections: [
        {
          id: "hero",
          type: "hero",
          headline: "Commercial Electrical",
          subheadline: "Fast turnaround for shops and kitchens.",
          primaryCta: { label: "Request Commercial Estimate", href: "/#contact" },
        },
      ],
    });

    const withCommercial: Files = {
      ...base,
      "content/pages/services/commercial.json": commercialPage,
    };

    const ops: PatchOp[] = [
      // Insert into nested page using short route
      {
        op: "insert_section",
        page: "services/commercial",
        index: 1,
        section: {
          id: "commercial-faq",
          type: "faq",
          heading: "Commercial FAQ",
          items: [{ question: "Night shutdowns?", answer: "Yes, available on request." }],
        },
      },
      // Insert at beginning of home using full path
      {
        op: "insert_section",
        page: "content/pages/home.json",
        index: 0,
        section: {
          id: "trust-logos",
          type: "logos",
          heading: "Certified Equipment Partners",
          items: [{ name: "Square D" }],
        },
      },
      // Update by sectionId (deep merge preserves untouched fields like primaryCta.href)
      {
        op: "update_section",
        page: "home",
        sectionId: "hero",
        patch: {
          headline: "Updated 200A Panel Headline",
          primaryCta: { label: "Schedule Panel Walkthrough" },
        },
      },
      // Update by index
      {
        op: "update_section",
        page: "services/commercial",
        index: 1,
        patch: {
          variant: "two-column",
        },
      },
      // Move inserted trust-logos from index 0 to index 2
      {
        op: "move_section",
        page: "home",
        fromIndex: 0,
        toIndex: 2,
      },
      // Remove by sectionId
      {
        op: "remove_section",
        page: "home",
        sectionId: "trust-logos",
      },
      // Remove by index on nested page
      {
        op: "remove_section",
        page: "content/pages/services/commercial.json",
        index: 1,
      },
    ];

    const next = applyPatchOps(withCommercial, ops);
    const home = JSON.parse(next["content/pages/home.json"] ?? "{}") as {
      sections: Array<Record<string, unknown>>;
    };
    const commercial = JSON.parse(next["content/pages/services/commercial.json"] ?? "{}") as {
      sections: Array<Record<string, unknown>>;
    };

    expect(next["content/pages/home.json"]?.endsWith("\n")).toBe(true);
    const hero = home.sections[0];
    const heroPrimaryCta = hero?.primaryCta as Record<string, unknown> | undefined;
    expect(hero?.id).toBe("hero");
    expect(hero?.headline).toBe("Updated 200A Panel Headline");
    expect(heroPrimaryCta?.label).toBe("Schedule Panel Walkthrough");
    expect(heroPrimaryCta?.href).toBe("/#contact");
    expect(home.sections.some((s) => s.id === "trust-logos")).toBe(false);
    expect(commercial.sections).toHaveLength(1);
  });

  it("supports patch_theme (initializing when absent), patch_business, and patch_nav", () => {
    const base = makeWellCraftedSite();
    const withoutTheme: Record<string, string> = { ...base };
    delete withoutTheme["content/theme.json"];

    const ops: PatchOp[] = [
      {
        op: "patch_theme",
        patch: {
          kit: "modern-atelier",
          colors: { primary: "oklch(0.38 0.09 155)" },
        },
      },
      {
        op: "patch_theme",
        patch: {
          colors: { accent: "oklch(0.46 0.1 72)" },
        },
      },
      {
        op: "patch_business",
        patch: {
          phone: "(503) 555-0199",
          address: { postalCode: "97215" },
        },
      },
      {
        op: "patch_nav",
        patch: {
          headerCta: { href: "tel:+15035550199", label: "Call (503) 555-0199" },
        },
      },
    ];

    const next = applyPatchOps(withoutTheme, ops);
    const theme = JSON.parse(next["content/theme.json"] ?? "{}") as Record<string, unknown>;
    const business = JSON.parse(next["content/business.json"] ?? "{}") as Record<string, unknown>;
    const nav = JSON.parse(next["content/nav.json"] ?? "{}") as Record<string, unknown>;

    expect(theme.schemaVersion).toBe(SCHEMA_VERSION);
    expect(theme.kit).toBe("modern-atelier");
    expect(theme.colors).toEqual({
      primary: "oklch(0.38 0.09 155)",
      accent: "oklch(0.46 0.1 72)",
    });

    expect(business.phone).toBe("(503) 555-0199");
    expect((business.address as Record<string, unknown>).city).toBe("Portland");
    expect((business.address as Record<string, unknown>).postalCode).toBe("97215");

    expect((nav.headerCta as Record<string, unknown>).href).toBe("tel:+15035550199");
    expect((nav.headerCta as Record<string, unknown>).style).toBe("phone");
  });

  it("supports append_review with default home auto-locate and explicit sectionIndex", () => {
    const base = makeWellCraftedSite();
    const ops: PatchOp[] = [
      {
        op: "append_review",
        review: {
          quote: "Clean panel swap and exact pricing.",
          author: "Elena Morales",
          location: "Hawthorne, Portland",
          rating: 5,
          service: "200A Panel Upgrade",
        },
      },
      {
        op: "append_review",
        page: "home",
        sectionIndex: 3,
        review: {
          quote: "Wired our 48A EV charger in three hours flat.",
          author: "Grant Okamoto",
        },
      },
    ];

    const next = applyPatchOps(base, ops);
    const home = JSON.parse(next["content/pages/home.json"] ?? "{}") as {
      sections: Array<{ type: string; items?: Array<Record<string, unknown>> }>;
    };
    const reviewsSection = home.sections[3];
    expect(reviewsSection?.type).toBe("reviews");
    expect(reviewsSection?.items).toHaveLength(4);
    expect(reviewsSection?.items?.[2]).toEqual({
      quote: "Clean panel swap and exact pricing.",
      author: "Elena Morales",
      location: "Hawthorne, Portland",
      rating: 5,
      service: "200A Panel Upgrade",
    });
    expect(reviewsSection?.items?.[3]).toEqual({
      quote: "Wired our 48A EV charger in three hours flat.",
      author: "Grant Okamoto",
    });
  });

  it("supports json_patch add, replace, remove, and '-' array append", () => {
    const base = makeWellCraftedSite();
    const ops: PatchOp[] = [
      {
        op: "json_patch",
        path: "content/pages/home.json",
        action: "replace",
        pointer: "/sections/1/items/0/price",
        value: "From $3,650",
      },
      {
        op: "json_patch",
        path: "content/pages/home.json",
        action: "add",
        pointer: "/sections/1/items/0/features/-",
        value: "5-year workmanship warranty",
      },
      {
        op: "json_patch",
        path: "content/business.json",
        action: "add",
        pointer: "/serviceAreas/1",
        value: "Tigard",
      },
      {
        op: "json_patch",
        path: "content/business.json",
        action: "remove",
        pointer: "/serviceAreas/0",
      },
      {
        op: "json_patch",
        path: "content/business.json",
        action: "add",
        pointer: "/priceRange",
        value: "$$",
      },
      {
        op: "json_patch",
        path: "content/business.json",
        action: "remove",
        pointer: "/licenseNumber",
      },
    ];

    const next = applyPatchOps(base, ops);
    const home = JSON.parse(next["content/pages/home.json"] ?? "{}") as {
      sections: Array<{ items?: Array<{ price?: string; features?: string[] }> }>;
    };
    const business = JSON.parse(next["content/business.json"] ?? "{}") as {
      serviceAreas: string[];
      priceRange?: string;
      licenseNumber?: string;
    };

    expect(home.sections[1]?.items?.[0]?.price).toBe("From $3,650");
    expect(home.sections[1]?.items?.[0]?.features).toContain("5-year workmanship warranty");
    expect(business.serviceAreas).toEqual(["Tigard", "Beaverton", "Lake Oswego"]);
    expect(business.priceRange).toBe("$$");
    expect(business.licenseNumber).toBeUndefined();
  });

  it("refuses out-of-bounds indices, unknown sectionId, missing files, invalid JSON, and invalid pointers with structured details", () => {
    const base = makeWellCraftedSite();

    // Out-of-bounds index
    const oob = captureRefusal(() =>
      applyPatchOps(base, [
        { op: "update_section", page: "home", index: 99, patch: { heading: "Oops" } },
      ]),
    );
    expect(oob.code).toBe("BAD_REQUEST");
    expect(oob.details.opIndex).toBe(0);
    expect(oob.details.op).toBe("update_section");
    expect(oob.details.path).toBe("content/pages/home.json");
    expect(typeof oob.details.hint).toBe("string");

    // Unknown sectionId
    const badId = captureRefusal(() =>
      applyPatchOps(base, [{ op: "remove_section", page: "home", sectionId: "does-not-exist" }]),
    );
    expect(badId.code).toBe("BAD_REQUEST");
    expect(badId.details.op).toBe("remove_section");

    // Missing target file
    const missingFile = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "json_patch",
          path: "content/pages/missing.json",
          action: "replace",
          pointer: "/title",
          value: "X",
        },
      ]),
    );
    expect(missingFile.code).toBe("BAD_REQUEST");
    expect(missingFile.details.path).toBe("content/pages/missing.json");

    // Delete missing file
    const missingDelete = captureRefusal(() =>
      applyPatchOps(base, [{ op: "delete_file", path: "content/posts/nope.md" }]),
    );
    expect(missingDelete.code).toBe("BAD_REQUEST");

    // Invalid JSON in target file
    const badJson = captureRefusal(() =>
      applyPatchOps({ ...base, "content/business.json": "{ not valid json" }, [
        { op: "patch_business", patch: { phone: "555" } },
      ]),
    );
    expect(badJson.code).toBe("BAD_REQUEST");

    // Invalid JSON pointer (no leading slash)
    const badPointer = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "json_patch",
          path: "content/pages/home.json",
          action: "replace",
          pointer: "sections/0/headline",
          value: "X",
        },
      ]),
    );
    expect(badPointer.code).toBe("BAD_REQUEST");

    // Invalid '-' on replace
    const dashReplace = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "json_patch",
          path: "content/pages/home.json",
          action: "replace",
          pointer: "/sections/-",
          value: {},
        },
      ]),
    );
    expect(dashReplace.code).toBe("BAD_REQUEST");

    // append_review pointing to non-reviews section
    const wrongSection = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "append_review",
          page: "home",
          sectionIndex: 0,
          review: { quote: "Great", author: "Pat" },
        },
      ]),
    );
    expect(wrongSection.code).toBe("BAD_REQUEST");
  });

  it("blocks prototype pollution across patch payloads and JSON pointers", () => {
    const base = makeWellCraftedSite();
    const maliciousPatch = JSON.parse('{"__proto__": {"polluted": true}}') as Record<
      string,
      unknown
    >;

    const protoPatch = captureRefusal(() =>
      applyPatchOps(base, [{ op: "patch_theme", patch: maliciousPatch }]),
    );
    expect(protoPatch.code).toBe("BAD_REQUEST");

    const constructorPatch = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "update_section",
          page: "home",
          index: 0,
          patch: { nested: { constructor: { prototype: { hacked: true } } } },
        },
      ]),
    );
    expect(constructorPatch.code).toBe("BAD_REQUEST");

    const protoPointer = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "json_patch",
          path: "content/theme.json",
          action: "add",
          pointer: "/__proto__/polluted",
          value: true,
        },
      ]),
    );
    expect(protoPointer.code).toBe("BAD_REQUEST");

    const constructorPointer = captureRefusal(() =>
      applyPatchOps(base, [
        {
          op: "json_patch",
          path: "content/theme.json",
          action: "add",
          pointer: "/constructor/prototype",
          value: {},
        },
      ]),
    );
    expect(constructorPointer.code).toBe("BAD_REQUEST");

    // Verify Object.prototype was not polluted
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("validates every PatchOp variant through PatchOpSchema", () => {
    const catalogue = siteCatalogue();
    for (const op of catalogue.examples.patchOps) {
      expect(() => PatchOpSchema.parse(op)).not.toThrow();
    }
  });
});

describe("check.ts — siteCheck", () => {
  it("passes cleanly with score 100 on a well-crafted site", () => {
    const report = siteCheck(makeWellCraftedSite());

    expect(report.passed).toBe(true);
    expect(report.score).toBe(100);
    expect(report.summary.errors).toBe(0);
    expect(report.summary.warnings).toBe(0);
    expect(report.findings.some((f) => f.code === "CONTRAST_AAA_PASS")).toBe(true);
  });

  it("flags WCAG AA contrast failures as errors and drops passed to false", () => {
    const site = applyPatchOps(makeWellCraftedSite(), [
      {
        op: "patch_theme",
        patch: {
          colors: {
            background: "#ffffff",
            foreground: "#c8c8c8",
          },
        },
      },
    ]);

    const report = siteCheck(site);
    const contrastError = report.findings.find((f) => f.code === "CONTRAST_FAIL");

    expect(report.passed).toBe(false);
    expect(contrastError).toBeDefined();
    expect(contrastError?.severity).toBe("error");
    expect(contrastError?.path).toContain("content/theme.json");
    expect(contrastError?.message).toMatch(/\d+\.\d+:1/);
    expect(report.score).toBeLessThanOrEqual(80);
  });

  it("flags missing phone CTA, missing hours, missing contact form, missing social proof, and missing business.json", () => {
    const minimal: Files = {
      "content/site/site.md":
        "---\nname: Bare Site\ntagline: Hi\nseoTitle: Bare\nseoDescription: Bare.\n---\nHello.\n",
      "content/nav.json": jsonFile({
        schemaVersion: SCHEMA_VERSION,
        header: [{ label: "Services", href: "/services" }],
        headerCta: { label: "Request Quote", href: "/contact", style: "primary" },
        footerColumns: [],
      }),
      "content/pages/home.json": jsonFile({
        schemaVersion: SCHEMA_VERSION,
        title: "Bare Site — Local Craft Services",
        description:
          "Local craft services with transparent pricing and written estimates across the Portland metro area.",
        sections: [
          {
            type: "hero",
            headline: "Concrete Work in Portland",
            subheadline: "Driveways and patios poured to spec.",
            primaryCta: { label: "Request a Written Estimate", href: "/contact" },
          },
        ],
      }),
    };

    const report = siteCheck(minimal);
    const codes = new Set(report.findings.map((f) => f.code));

    expect(codes.has("MISSING_PHONE_CTA")).toBe(true);
    expect(codes.has("MISSING_HOURS")).toBe(true);
    expect(codes.has("MISSING_CONTACT_FORM")).toBe(true);
    expect(codes.has("MISSING_SOCIAL_PROOF")).toBe(true);
    expect(codes.has("MISSING_BUSINESS_FACTS")).toBe(true);
    expect(report.passed).toBe(true); // warnings only, no errors
    expect(report.score).toBe(100 - 6 * report.summary.warnings);
  });

  it("flags placeholder copy, vague anchor text, meta description length, missing/filename alt text, duplicate page titles, noindex, and empty serviceAreas", () => {
    const base = makeWellCraftedSite();
    const broken = applyPatchOps(base, [
      {
        op: "set_file",
        path: "content/site/site.md",
        content:
          "---\nname: Alder\ntagline: Test\nseoTitle: Alder\nseoDescription: Test\nnoindex: true\n---\nReady.\n",
      },
      {
        op: "patch_business",
        patch: {
          serviceAreas: [],
        },
      },
      {
        op: "patch_nav",
        patch: {
          header: [{ label: "Click here", href: "/#services" }],
        },
      },
      {
        op: "update_section",
        page: "home",
        index: 0,
        patch: {
          headline: "Coming Soon — New Electrical Shop",
          primaryCta: { label: "Learn more", href: "/#contact" },
          media: { image: "/photos/panel.jpg", alt: "IMG_1234.jpg" },
        },
      },
      {
        op: "set_file",
        path: "content/pages/about.json",
        content: jsonFile({
          schemaVersion: SCHEMA_VERSION,
          title:
            "Alder & Volt Electrical — Licensed Panel Upgrades & Commercial Service in Portland",
          description: "Too short.",
          sections: [
            {
              type: "intro",
              heading: "About Us",
              body: "TODO: write founder story.",
              media: { image: "/photos/team.png", alt: "   " },
            },
          ],
        }),
      },
      {
        op: "set_file",
        path: "content/pages/services/ev.json",
        content: jsonFile({
          schemaVersion: SCHEMA_VERSION,
          title: "EV Charger Installation — Alder & Volt Electrical",
          description:
            "Comprehensive Level 2 residential and commercial electric vehicle charger installation across Portland, Beaverton, Lake Oswego, Tigard, and Milwaukie with full permitting and load analysis included.",
          sections: [
            {
              type: "intro",
              heading: "EV Chargers",
              body: "Hardwired 48A and 60A chargers installed cleanly.",
              media: { image: "/photos/ev.png", alt: "image.png" },
            },
          ],
        }),
      },
      {
        op: "set_file",
        path: "content/posts/draft.md",
        content:
          "---\ntitle: Draft\nsummary: Draft post\npublished: 2026-04-01\n---\nLorem ipsum dolor sit amet [insert case study].\n",
      },
    ]);

    const report = siteCheck(broken);
    const byCode = (code: string) => report.findings.filter((f) => f.code === code);

    expect(byCode("PLACEHOLDER_COPY").length).toBeGreaterThanOrEqual(3);
    expect(byCode("VAGUE_ANCHOR_TEXT").map((f) => f.path)).toEqual(
      expect.arrayContaining([
        "content/nav.json → header[0].label",
        "content/pages/home.json → sections[0].primaryCta.label",
      ]),
    );
    expect(byCode("META_DESCRIPTION_LENGTH")).toHaveLength(2);
    expect(byCode("MISSING_ALT_TEXT")).toHaveLength(3);
    expect(byCode("DUPLICATE_PAGE_TITLE")).toHaveLength(1);
    expect(byCode("NOINDEX_ENABLED")).toHaveLength(1);
    expect(byCode("MISSING_SERVICE_AREAS")).toHaveLength(1);
    expect(report.passed).toBe(false);
  });

  it("never throws on malformed JSON or empty site maps", () => {
    const emptyReport = siteCheck({});
    expect(emptyReport.score).toBeGreaterThanOrEqual(0);
    expect(emptyReport.score).toBeLessThanOrEqual(100);

    const malformedReport = siteCheck({
      "content/theme.json": "{ broken",
      "content/pages/home.json": "not-json",
    });
    expect(malformedReport.passed).toBe(false);
    expect(malformedReport.findings.filter((f) => f.code === "INVALID_JSON")).toHaveLength(2);
  });
});

describe("guide.ts — siteCatalogue, sitePlaybook, siteGuide", () => {
  const EXPECTED_SECTIONS: readonly SectionTypeName[] = [
    "hero",
    "intro",
    "services",
    "proof-band",
    "reviews",
    "values",
    "logos",
    "faq",
    "cta-band",
    "contact",
    "prose",
  ];

  it("generates valid Zod v4 JSON Schemas for all configs, patchOp, and all 11 sections without calling stubbed zod-to-json-schema", () => {
    const catalogue = siteCatalogue();

    expect(catalogue.schemaVersion).toBe(SCHEMA_VERSION);
    expect(catalogue.fileMap).toHaveLength(6);
    expect(Object.keys(catalogue.kits)).toEqual([
      "craft-trades",
      "editorial-studio",
      "architectural-brutalist",
      "modern-atelier",
    ]);
    expect(catalogue.fonts).toHaveLength(11);

    for (const key of ["business", "theme", "nav", "page", "patchOp"] as const) {
      const schema = catalogue.schemas[key];
      expect(typeof schema).toBe("object");
      expect(schema).not.toBeNull();
      expect(Object.keys(schema).length).toBeGreaterThan(0);
    }

    expect(Object.keys(catalogue.schemas.sections)).toEqual(EXPECTED_SECTIONS);
    for (const sectionType of EXPECTED_SECTIONS) {
      const schema = catalogue.schemas.sections[sectionType];
      expect(schema.type).toBe("object");
      const props = schema.properties as Record<string, unknown>;
      expect(props.type).toBeDefined();
    }

    // Fully JSON-serializable for MCP responses
    expect(() => JSON.stringify(catalogue)).not.toThrow();

    // Example pages validate cleanly against PageSchema
    expect(() => PageSchema.parse(catalogue.examples.craftTradesPage)).not.toThrow();
    expect(() => PageSchema.parse(catalogue.examples.editorialStudioPage)).not.toThrow();
  });

  it("returns a substantive design, conversion, SEO, and MCP workflow playbook", () => {
    const playbook = sitePlaybook();

    expect(playbook).toContain("OKLCH");
    expect(playbook).toContain("WCAG AA");
    expect(playbook).toContain("tel:");
    expect(playbook).toContain("Click here");
    expect(playbook).toContain("50–160");
    expect(playbook).toContain("read_site");
    expect(playbook).toContain("site_guide");
    expect(playbook).toContain("change_plan");
    expect(playbook).toContain("site_check");
  });

  it("slices siteGuide(topic) cleanly across all topics", () => {
    const topics: readonly GuideTopic[] = ["all", "catalogue", "playbook", "sections", "tokens"];
    for (const topic of topics) {
      const guide = siteGuide(topic);
      expect(guide.topic).toBe(topic);
    }

    const defaultGuide = siteGuide();
    expect(defaultGuide.topic).toBe("all");
    expect(defaultGuide.catalogue).toBeDefined();
    expect(typeof defaultGuide.playbook).toBe("string");

    const playbookOnly = siteGuide("playbook");
    expect(typeof playbookOnly.playbook).toBe("string");
    expect(playbookOnly.catalogue).toBeUndefined();

    const catalogueOnly = siteGuide("catalogue");
    expect(catalogueOnly.catalogue).toBeDefined();
    expect(catalogueOnly.playbook).toBeUndefined();

    const sectionsOnly = siteGuide("sections");
    expect(sectionsOnly.sectionTypes).toEqual(EXPECTED_SECTIONS);
    expect(sectionsOnly.schemas).toBeDefined();
    expect(sectionsOnly.playbook).toBeUndefined();

    const tokensOnly = siteGuide("tokens");
    expect(tokensOnly.kits).toBeDefined();
    expect(tokensOnly.fonts).toBeDefined();
    expect(tokensOnly.themeSchema).toBeDefined();
    expect(tokensOnly.playbook).toBeUndefined();
  });
});
