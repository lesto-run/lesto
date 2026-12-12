import { describe, expect, it } from "vitest";

import type { SiteCheckReport } from "../src/check";
import type { Files } from "../src/content";
import type { AffectedRouteLink, FileEdit, PlanView } from "../src/core";
import { computeSemanticDiff, renderReviewPage, type ReviewPageInput } from "../src/review-page";

const PLAN_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

function makeView(overrides: Partial<PlanView> = {}): PlanView {
  return {
    planId: PLAN_ID,
    kind: "change",
    status: "planned",
    changes: ["Refresh home hero copy and tighten brand palette"],
    files: [{ path: "content/pages/home.json", change: "modified" }],
    productionUrl: "https://anaheim-hvac.example.com",
    reviewUrl: `https://anaheim-hvac.example.com/review/${PLAN_ID}`,
    approved: false,
    publishedAt: null,
    timings: { uploadMs: 120, publishMs: null },
    nextStep: "Send the owner this review link.",
    ...overrides,
  };
}

function makeBaseFiles(): Files {
  return {
    "content/site/site.md": [
      "---",
      "name: Anaheim Heating and Air",
      "tagline: Reliable HVAC repair in Orange County",
      "seoTitle: Anaheim Heating and Air",
      "seoDescription: Same-day heating and air conditioning repair across Orange County.",
      "---",
      "",
    ].join("\n"),
    "content/theme.json": JSON.stringify(
      {
        schemaVersion: 1,
        kit: "craft-trades",
        colors: {
          background: "#fafaf8",
          foreground: "#141413",
          primary: "#1e3a8a",
          accent: "#b45309",
        },
        typography: {
          headingFont: "plus-jakarta-sans",
          bodyFont: "inter",
          scale: "balanced",
        },
        layout: {
          radius: "md",
          headerStyle: "sticky-cta",
          density: "comfortable",
        },
      },
      null,
      2,
    ),
    "content/business.json": JSON.stringify(
      {
        schemaVersion: 1,
        businessType: "HVACBusiness",
        phone: "(714) 555-0100",
        email: "hello@anaheim-hvac.example.com",
        address: {
          street: "100 Main St",
          city: "Anaheim",
          region: "CA",
          postalCode: "92801",
        },
        hours: [{ days: "Mon-Fri", opens: "08:00", closes: "17:00" }],
        serviceAreas: ["Anaheim", "Fullerton"],
        services: [{ name: "AC Repair", summary: "Fast diagnostics", price: "$99" }],
      },
      null,
      2,
    ),
    "content/pages/home.json": JSON.stringify(
      {
        schemaVersion: 1,
        title: "Anaheim Heating and Air",
        description: "Fast furnace and AC repair across Anaheim and Orange County.",
        sections: [
          {
            id: "hero-main",
            type: "hero",
            headline: "Fast AC repair in Anaheim",
            subheadline: "Licensed technicians on call seven days a week.",
            primaryCta: { label: "Call now", href: "tel:+17145550100" },
          },
          {
            id: "services-main",
            type: "services",
            heading: "Our Core Services",
            items: [
              { title: "AC Repair", summary: "Same-day cooling diagnostics." },
              { title: "Furnace Tune-Up", summary: "Winter safety inspection." },
            ],
          },
          {
            id: "legacy-promo",
            type: "cta-band",
            heading: "Spring Promo",
            body: "Save $40 on spring maintenance.",
            primaryCta: { label: "Book spring check", href: "/contact" },
          },
        ],
      },
      null,
      2,
    ),
    "content/posts/welcome.md": [
      "---",
      "title: Welcome to our new site",
      "summary: Meet the family behind Anaheim Heating and Air.",
      "published: 2026-11-01",
      "---",
      "",
      "Thanks for visiting.",
      "",
    ].join("\n"),
    "content/posts/old-notice.md": [
      "---",
      "title: Holiday Closure 2025",
      "summary: Office hours for the holidays.",
      "published: 2025-12-20",
      "---",
      "",
      "Closed Dec 25.",
      "",
    ].join("\n"),
  };
}

describe("computeSemanticDiff", () => {
  it("detects palette colour changes with measured WCAG contrast ratios", () => {
    const beforeFiles = makeBaseFiles();
    const afterTheme = JSON.parse(beforeFiles["content/theme.json"] ?? "{}") as Record<
      string,
      unknown
    >;
    afterTheme.colors = {
      background: "#fafaf8",
      foreground: "#141413",
      primary: "#0f766e",
      accent: "#e5e7eb",
      accentForeground: "#d1d5db", // deliberately fails AA contrast
    };
    const afterFiles: Files = {
      ...beforeFiles,
      "content/theme.json": JSON.stringify(afterTheme, null, 2),
    };

    const diff = computeSemanticDiff(beforeFiles, afterFiles);

    const primaryChange = diff.colorChanges.find((c) => c.token === "primary");
    expect(primaryChange).toBeDefined();
    expect(primaryChange?.before).toBe("#1e3a8a");
    expect(primaryChange?.after).toBe("#0f766e");
    expect(primaryChange?.contrastRatio).toBeGreaterThanOrEqual(4.5);
    expect(primaryChange?.passAA).toBe(true);

    const accentChange = diff.colorChanges.find((c) => c.token === "accent");
    expect(accentChange).toBeDefined();
    expect(accentChange?.before).toBe("#b45309");
    expect(accentChange?.after).toBe("#e5e7eb");
    expect(accentChange?.contrastRatio).toBeLessThan(4.5);
    expect(accentChange?.passAA).toBe(false);

    expect(diff.allChanges.some((c) => c.category === "color" && c.token === "primary")).toBe(true);
  });

  it("detects typography and layout token changes (kit, headingFont, radius, headerStyle)", () => {
    const beforeFiles = makeBaseFiles();
    const afterFiles: Files = {
      ...beforeFiles,
      "content/theme.json": JSON.stringify(
        {
          schemaVersion: 1,
          kit: "editorial-studio",
          colors: {
            background: "#fafaf8",
            foreground: "#141413",
            primary: "#1e3a8a",
            accent: "#b45309",
          },
          typography: {
            headingFont: "fraunces",
            bodyFont: "manrope",
            scale: "editorial",
          },
          layout: {
            radius: "none",
            headerStyle: "editorial-split",
            density: "spacious",
          },
        },
        null,
        2,
      ),
    };

    const diff = computeSemanticDiff(beforeFiles, afterFiles);
    const byField = new Map(diff.designChanges.map((d) => [d.field, d]));

    expect(byField.get("kit")).toEqual({
      field: "kit",
      before: "craft-trades",
      after: "editorial-studio",
    });
    expect(byField.get("headingFont")).toEqual({
      field: "headingFont",
      before: "plus-jakarta-sans",
      after: "fraunces",
    });
    expect(byField.get("radius")).toEqual({
      field: "radius",
      before: "md",
      after: "none",
    });
    expect(byField.get("headerStyle")).toEqual({
      field: "headerStyle",
      before: "sticky-cta",
      after: "editorial-split",
    });
    expect(byField.get("density")).toEqual({
      field: "density",
      before: "comfortable",
      after: "spacious",
    });
  });

  it("detects added, removed, modified, and reordered sections with before/after copy excerpts", () => {
    const beforeFiles = makeBaseFiles();
    const afterFiles: Files = {
      ...beforeFiles,
      "content/pages/home.json": JSON.stringify(
        {
          schemaVersion: 1,
          title: "Anaheim Heating and Air",
          description: "Fast furnace and AC repair across Anaheim and Orange County.",
          sections: [
            {
              id: "services-main",
              type: "services",
              heading: "Our Core Services",
              items: [
                { title: "AC Repair", summary: "Same-day cooling diagnostics." },
                { title: "Furnace Tune-Up", summary: "Winter safety inspection." },
              ],
            },
            {
              id: "hero-main",
              type: "hero",
              headline: "Same-day HVAC experts in Anaheim",
              subheadline: "Licensed technicians on call seven days a week.",
              primaryCta: { label: "Call now", href: "tel:+17145550100" },
            },
            {
              id: "reviews-new",
              type: "reviews",
              heading: "What Anaheim homeowners say",
              items: [{ quote: "Arrived in 45 minutes and fixed our AC.", author: "Maria R." }],
            },
          ],
        },
        null,
        2,
      ),
      "content/pages/services/commercial.json": JSON.stringify(
        {
          schemaVersion: 1,
          title: "Commercial HVAC",
          description: "Rooftop units and preventative maintenance for commercial spaces.",
          sections: [
            {
              type: "hero",
              headline: "Commercial rooftop HVAC service",
              subheadline: "Scheduled maintenance plans for Orange County facilities.",
              primaryCta: { label: "Request quote", href: "/contact" },
            },
          ],
        },
        null,
        2,
      ),
    };

    const diff = computeSemanticDiff(beforeFiles, afterFiles);

    const modifiedHero = diff.sectionChanges.find(
      (s) => s.pagePath === "content/pages/home.json" && s.kind === "modified",
    );
    expect(modifiedHero).toBeDefined();
    expect(modifiedHero?.route).toBe("/");
    expect(modifiedHero?.sectionType).toBe("hero");
    expect(modifiedHero?.beforeExcerpt).toContain("Fast AC repair in Anaheim");
    expect(modifiedHero?.afterExcerpt).toContain("Same-day HVAC experts in Anaheim");

    const addedReviews = diff.sectionChanges.find(
      (s) => s.pagePath === "content/pages/home.json" && s.kind === "added",
    );
    expect(addedReviews).toBeDefined();
    expect(addedReviews?.sectionType).toBe("reviews");
    expect(addedReviews?.afterExcerpt).toContain("What Anaheim homeowners say");

    const removedPromo = diff.sectionChanges.find(
      (s) => s.pagePath === "content/pages/home.json" && s.kind === "removed",
    );
    expect(removedPromo).toBeDefined();
    expect(removedPromo?.sectionType).toBe("cta-band");
    expect(removedPromo?.beforeExcerpt).toContain("Spring Promo");

    const addedCommercial = diff.sectionChanges.find(
      (s) => s.pagePath === "content/pages/services/commercial.json" && s.kind === "added",
    );
    expect(addedCommercial).toBeDefined();
    expect(addedCommercial?.route).toBe("/services/commercial");
    expect(addedCommercial?.title).toBe("Commercial rooftop HVAC service");
  });

  it("detects pure section reorders when section content is unchanged", () => {
    const beforeFiles = makeBaseFiles();
    const parsedHome = JSON.parse(beforeFiles["content/pages/home.json"] ?? "{}") as {
      sections: Array<Record<string, unknown>>;
    };
    const [first, second, third] = parsedHome.sections;
    const afterFiles: Files = {
      ...beforeFiles,
      "content/pages/home.json": JSON.stringify(
        {
          ...parsedHome,
          sections: [second, first, third],
        },
        null,
        2,
      ),
    };

    const diff = computeSemanticDiff(beforeFiles, afterFiles);
    const reordered = diff.sectionChanges.find((s) => s.kind === "reordered");
    expect(reordered).toBeDefined();
    expect(reordered?.sectionType).toBe("hero");
    expect(reordered?.detail).toContain("Moved from position 1 to 2");
  });

  it("detects business and post changes cleanly", () => {
    const beforeFiles = makeBaseFiles();
    const afterBiz = JSON.parse(beforeFiles["content/business.json"] ?? "{}") as Record<
      string,
      unknown
    >;
    afterBiz.phone = "(714) 555-0199";
    afterBiz.hours = [
      { days: "Mon-Sat", opens: "07:00", closes: "20:00" },
      { days: "Sun", opens: "09:00", closes: "15:00" },
    ];
    afterBiz.serviceAreas = ["Anaheim", "Fullerton", "Orange"];

    const afterFiles: Record<string, string> = {
      ...beforeFiles,
      "content/business.json": JSON.stringify(afterBiz, null, 2),
      "content/posts/welcome.md": [
        "---",
        "title: Welcome to our refreshed site",
        "summary: Updated story.",
        "published: 2026-11-01",
        "---",
        "",
        "Updated welcome copy.",
        "",
      ].join("\n"),
      "content/posts/winter-filter-guide.md": [
        "---",
        "title: Check your furnace filter",
        "summary: A two-minute winter checklist.",
        "published: 2026-12-10",
        "---",
        "",
        "Replace every 90 days.",
        "",
      ].join("\n"),
    };
    delete afterFiles["content/posts/old-notice.md"];

    const diff = computeSemanticDiff(beforeFiles, afterFiles);

    expect(diff.businessChanges).toContainEqual({
      field: "phone",
      before: "(714) 555-0100",
      after: "(714) 555-0199",
    });
    expect(diff.businessChanges.some((b) => b.field === "hours")).toBe(true);
    expect(diff.businessChanges.some((b) => b.field === "serviceAreas")).toBe(true);

    expect(diff.postChanges).toEqual([
      { path: "content/posts/old-notice.md", change: "deleted", title: "Holiday Closure 2025" },
      {
        path: "content/posts/welcome.md",
        change: "modified",
        title: "Welcome to our refreshed site",
      },
      {
        path: "content/posts/winter-filter-guide.md",
        change: "added",
        title: "Check your furnace filter",
      },
    ]);
  });

  it("never throws on malformed JSON or invalid colour values", () => {
    const beforeFiles: Files = {
      "content/theme.json": "{ not valid json",
      "content/pages/home.json": "[]",
    };
    const afterFiles: Files = {
      "content/theme.json": JSON.stringify({
        schemaVersion: 1,
        colors: { primary: "not-a-color" },
      }),
      "content/pages/home.json": "{ broken",
    };

    expect(() => computeSemanticDiff(beforeFiles, afterFiles)).not.toThrow();
    const diff = computeSemanticDiff(beforeFiles, afterFiles);
    expect(diff.colorChanges).toEqual([{ token: "primary", before: null, after: "not-a-color" }]);
  });
});

describe("renderReviewPage", () => {
  const previewLink = "https://preview-abc.anaheim-hvac.workers.dev/?preview=signed-token-123";

  it("preserves all backward-compatibility DOM contracts and API paths", () => {
    const html = renderReviewPage({
      view: makeView({ status: "planned", kind: "change" }),
      edits: [
        {
          path: "content/pages/home.json",
          change: "modified",
          before: '{"headline":"Old"}',
          after: '{"headline":"New"}',
        },
      ],
      previewLink,
    });

    // Exact regex used by examples/cms/scripts/e2e.ts line 203!
    const matchedPreview = html.match(/id="preview-link" href="([^"]+)"/)?.[1];
    expect(matchedPreview).toBe(previewLink);

    expect(html).toContain('id="approve"');
    expect(html).toContain(">Approve and publish</button>");
    expect(html).toContain('id="status" data-state="planned"');
    expect(html).toContain(`/api/plans/${PLAN_ID}`);
    expect(html).toContain("/approve/options");
    expect(html).toContain("/approve/verify");
    expect(html).toContain("/publish/retry");
    expect(html).not.toContain('id="retry"');

    // Undo variant
    const undoHtml = renderReviewPage({
      view: makeView({ status: "planned", kind: "undo" }),
      edits: [],
      previewLink,
    });
    expect(undoHtml).toContain("Undo the last change?");
    expect(undoHtml).toContain(">Approve undo</button>");

    // Publishing / retry state
    const publishingHtml = renderReviewPage({
      view: makeView({ status: "publishing", publishError: "Cloudflare timeout" }),
      edits: [],
      previewLink,
    });
    expect(publishingHtml).toContain('id="retry"');
    expect(publishingHtml).not.toContain('id="approve"');
    expect(publishingHtml).toContain('id="status" data-state="publishing"');
    expect(publishingHtml).toContain("Cloudflare timeout");

    // Published state
    const publishedHtml = renderReviewPage({
      view: makeView({ status: "published", approved: true, publishedAt: "2026-12-12T04:00:00Z" }),
      edits: [],
      previewLink,
    });
    expect(publishedHtml).toContain('id="status" data-state="published"');
    expect(publishedHtml).toContain("Published live");
    expect(publishedHtml).toContain("View live site");
    expect(publishedHtml).not.toContain('id="approve"');
    expect(publishedHtml).not.toContain('id="retry"');

    // Discarded state
    const discardedHtml = renderReviewPage({
      view: makeView({ status: "discarded" }),
      edits: [],
      previewLink,
    });
    expect(discardedHtml).toContain('id="status" data-state="discarded"');
    expect(discardedHtml).toContain("Discarded");
  });

  it("renders responsive preview switcher, affected route links, semantic cards, site_check insights, and Tweak in Studio link", () => {
    const beforeFiles = makeBaseFiles();
    const afterTheme = JSON.parse(beforeFiles["content/theme.json"] ?? "{}") as Record<
      string,
      unknown
    >;
    afterTheme.kit = "modern-atelier";
    afterTheme.colors = {
      background: "#fafaf8",
      foreground: "#141413",
      primary: "#0f766e",
      accent: "#b45309",
    };

    const afterHome = JSON.parse(beforeFiles["content/pages/home.json"] ?? "{}") as {
      sections: Array<Record<string, unknown>>;
    };
    const firstSection = afterHome.sections[0];
    if (firstSection !== undefined) {
      firstSection.headline = "24/7 Emergency HVAC Service in Anaheim";
    }

    const afterFiles: Files = {
      ...beforeFiles,
      "content/theme.json": JSON.stringify(afterTheme, null, 2),
      "content/pages/home.json": JSON.stringify(afterHome, null, 2),
    };

    const affectedRoutes: readonly AffectedRouteLink[] = [
      {
        route: "/",
        label: "Home (/)",
        previewLink: "https://preview-abc.anaheim-hvac.workers.dev/?preview=tok-home",
      },
      {
        route: "/services/commercial",
        label: "/services/commercial",
        previewLink:
          "https://preview-abc.anaheim-hvac.workers.dev/services/commercial?preview=tok-comm",
      },
    ];

    const checkReport: SiteCheckReport = {
      score: 88,
      passed: true,
      summary: { errors: 0, warnings: 2, info: 1 },
      findings: [
        {
          severity: "warning",
          code: "META_DESCRIPTION_LENGTH",
          path: "content/pages/home.json → description",
          message: "Meta description is 42 characters (recommended 50–165).",
          hint: "Write a compelling 50–160 character meta description tailored to search intent.",
        },
        {
          severity: "info",
          code: "CONTRAST_AAA_PASS",
          path: "content/theme.json → colors",
          message: "All 8 colour pairs pass WCAG AA; 6/8 meet WCAG AAA.",
          hint: "Keep strong foreground/background lightness separation.",
        },
      ],
    };

    const edits: readonly FileEdit[] = [
      {
        path: "content/theme.json",
        change: "modified",
        before: beforeFiles["content/theme.json"] ?? null,
        after: afterFiles["content/theme.json"] ?? null,
      },
      {
        path: "content/pages/home.json",
        change: "modified",
        before: beforeFiles["content/pages/home.json"] ?? null,
        after: afterFiles["content/pages/home.json"] ?? null,
      },
    ];

    const input: ReviewPageInput = {
      view: makeView(),
      edits,
      previewLink,
      affectedRoutes,
      beforeFiles,
      afterFiles,
      checkReport,
      embeddedPreviewBase: `/api/plans/${PLAN_ID}/preview`,
      embeddedBeforeBase: `/api/plans/${PLAN_ID}/before`,
    };

    const html = renderReviewPage(input);

    // Responsive preview switcher
    expect(html).toContain("Mobile 390 px");
    expect(html).toContain("Desktop 1440 px");
    expect(html).toContain("Split Before vs. After");
    expect(html).toContain('data-viewport="390"');
    expect(html).toContain('data-viewport="1440"');
    expect(html).toContain(`src="/api/plans/${PLAN_ID}/preview/"`);
    expect(html).toContain(`src="/api/plans/${PLAN_ID}/before/"`);

    // Affected route deep links
    expect(html).toContain("Home (/)");
    expect(html).toContain("/services/commercial");
    expect(html).toContain(
      'href="https://preview-abc.anaheim-hvac.workers.dev/services/commercial?preview=tok-comm"',
    );

    // Tweak in Studio link
    expect(html).toContain(`href="/studio?planId=${PLAN_ID}"`);
    expect(html).toContain("Tweak in Studio");

    // Semantic cards: palette swatch + WCAG ratio badge, typography/layout, section diff
    expect(html).toContain("Palette &amp; Contrast");
    expect(html).toContain("background:#0f766e");
    expect(html).toMatch(/(?:AA|AAA)\s+\d+\.\d+:1/);
    expect(html).toContain("Typography &amp; Layout");
    expect(html).toContain("modern-atelier");
    expect(html).toContain("Section &amp; Copy Changes");
    expect(html).toContain("24/7 Emergency HVAC Service in Anaheim");

    // Site health check insights
    expect(html).toContain("Site Health Check");
    expect(html).toContain("88/100");
    expect(html).toContain("content/pages/home.json → description");
    expect(html).toContain("Write a compelling 50–160 character meta description");

    // Collapsible raw exact diffs (collapsed by default: <details class="diff-file">, not open)
    expect(html).toContain('<details class="diff-file">');
    expect(html).not.toContain('<details class="diff-file" open');
  });

  it("neutralizes XSS payloads in changes, section headlines, colours, check findings, and file contents", () => {
    const xssScript = '<script>alert("xss")</script>';
    const xssImg = '<img src=x onerror="alert(1)">';
    const xssAttrBreak = '"><svg onload=alert(2)>';
    const xssScriptBreakout = "</script><script>alert(3)</script>";

    const beforeFiles: Files = {
      "content/theme.json": JSON.stringify({
        schemaVersion: 1,
        colors: { primary: "#1e3a8a" },
      }),
      "content/pages/home.json": JSON.stringify({
        schemaVersion: 1,
        title: "Home",
        description: "Desc",
        sections: [{ id: "h1", type: "hero", headline: "Safe headline", subheadline: "Sub" }],
      }),
    };

    const afterFiles: Files = {
      "content/theme.json": JSON.stringify({
        schemaVersion: 1,
        colors: { primary: 'red;background:url("javascript:alert(9)")' },
      }),
      "content/pages/home.json": JSON.stringify({
        schemaVersion: 1,
        title: "Home",
        description: "Desc",
        sections: [{ id: "h1", type: "hero", headline: xssScript, subheadline: xssImg }],
      }),
    };

    const html = renderReviewPage({
      view: makeView({
        changes: [xssScript, xssImg],
        productionUrl: "javascript:alert(4)",
      }),
      edits: [
        {
          path: `content/posts/${xssAttrBreak}.md`,
          change: "added",
          before: null,
          after: `${xssScript}\n${xssScriptBreakout}`,
        },
      ],
      previewLink: "https://preview.example.com/?preview=safe&x=1",
      affectedRoutes: [
        {
          route: `/${xssScriptBreakout}`,
          label: xssImg,
          previewLink: "https://preview.example.com/?preview=safe",
        },
      ],
      beforeFiles,
      afterFiles,
      checkReport: {
        score: 70,
        passed: false,
        summary: { errors: 1, warnings: 0, info: 0 },
        findings: [
          {
            severity: "error",
            code: "BAD",
            path: xssAttrBreak,
            message: xssScript,
            hint: xssImg,
          },
        ],
      },
    });

    // No raw unescaped script tags or event handler attributes may appear in the HTML.
    expect(html).not.toContain(xssScript);
    expect(html).not.toContain(xssImg);
    expect(html).not.toContain("<svg onload=");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("background:red;background:url");
    // Inline script payload must not break out of its own <script> tag.
    expect(html).not.toContain("</script><script>alert(3)");

    // Escaped equivalents are preserved for display.
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("highlights newly appended or removed review items instead of repeating unchanged items[0]", () => {
    const existing = [
      { quote: "Unchanged first review from 2024.", author: "Caleb Park", rating: 5 },
      { quote: "Unchanged second review.", author: "Marcus Delgado", rating: 5 },
      { quote: "Unchanged third review.", author: "Priya Nair", rating: 5 },
    ];
    const addedReview = {
      quote: "Upgraded our Lake Stevens 200A panel cleanly in one day.",
      author: "Jordan Ellis",
      rating: 5,
    };

    const beforeFiles: Files = {
      "content/pages/home.json": JSON.stringify({
        schemaVersion: 1,
        title: "Home",
        description: "Desc",
        sections: [{ id: "rev-1", type: "reviews", heading: "Local feedback", items: existing }],
      }),
    };
    const afterFiles: Files = {
      "content/pages/home.json": JSON.stringify({
        schemaVersion: 1,
        title: "Home",
        description: "Desc",
        sections: [
          {
            id: "rev-1",
            type: "reviews",
            heading: "Local feedback",
            items: [...existing, addedReview],
          },
        ],
      }),
    };

    const summary = computeSemanticDiff(beforeFiles, afterFiles);
    const reviewChange = summary.sectionChanges.find((c) => c.sectionType === "reviews");
    expect(reviewChange).toBeDefined();
    expect(reviewChange?.beforeExcerpt).toBe("3 items");
    expect(reviewChange?.afterExcerpt).toContain("+ ");
    expect(reviewChange?.afterExcerpt).toContain("Jordan Ellis");
    expect(reviewChange?.afterExcerpt).toContain("Lake Stevens 200A panel");
    expect(reviewChange?.afterExcerpt).not.toContain("Unchanged first review");

    // Removal highlights the removed review rather than unchanged items[0].
    const removedSummary = computeSemanticDiff(afterFiles, beforeFiles);
    const removedChange = removedSummary.sectionChanges.find((c) => c.sectionType === "reviews");
    expect(removedChange?.beforeExcerpt).toContain("Jordan Ellis");
    expect(removedChange?.afterExcerpt).toBe("3 items");
  });
});
