import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import { assertEditablePath, siteContent } from "../src/content";
import { Refusal } from "../src/refusal";
import { createSite, minifyHtml } from "../src/site/render";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const SITE_MD = [
  "---",
  "name: Alder & Pine Electric",
  "tagline: Master electricians serving Cascade Valley since 1991.",
  "seoTitle: Alder & Pine Electric — Licensed Electrical Contractor",
  "seoDescription: Licensed residential, commercial, and multi-family electricians serving Snohomish County since 1991.",
  "---",
  "",
].join("\n");

const BUSINESS_JSON = JSON.stringify({
  schemaVersion: 1,
  businessType: "Electrician",
  legalName: "Alder & Pine Electric LLC",
  foundedYear: 1991,
  licenseNumber: "ALDERPE842KL",
  phone: "(360) 555-0148",
  email: "dispatch@alderpine.example",
  priceRange: "$$",
  address: {
    street: "412 Cedar Ave",
    city: "Marysville",
    region: "WA",
    postalCode: "98270",
    country: "US",
  },
  hours: [{ days: "Mo-Fr", opens: "07:30", closes: "17:00", label: "Monday – Friday" }],
  serviceAreas: ["Marysville", "Everett", "Lake Stevens"],
  services: [
    {
      slug: "services/multi-family",
      name: "Multi-Family",
      summary: "Meter banks and unit wiring.",
    },
    {
      slug: "services/commercial",
      name: "Commercial",
      summary: "Tenant improvements and lighting.",
    },
  ],
  mapEmbedUrl: "https://www.google.com/maps/embed?pb=!1m18!1m12",
  aggregateRating: { rating: 4.9, count: 142 },
});

const THEME_JSON = JSON.stringify({
  schemaVersion: 1,
  kit: "craft-trades",
});

const HOME_JSON = JSON.stringify({
  schemaVersion: 1,
  title: "Alder & Pine Electric — Cascade Valley Electricians",
  description:
    "Licensed family-owned electrical contractors for residential, commercial, and multi-family projects across Snohomish County.",
  sections: [
    {
      type: "hero",
      variant: "split",
      surface: "dark",
      eyebrow: "Est. 1991 · Licensed & Bonded",
      headline: "Craft electrical work built to outlast the building.",
      subheadline: "Residential panels, commercial buildouts, and multi-family infrastructure.",
      primaryCta: { label: "Call (360) 555-0148", href: "tel:+13605550148", style: "primary" },
      secondaryCta: { label: "Request an estimate", href: "/contact", style: "outline" },
      media: {
        image: `image:${HASH_A}`,
        alt: "Master electrician inspecting a newly labelled 400-amp copper bus panel",
        width: 1200,
        height: 800,
        aspectRatio: "3/2",
      },
      stats: [
        { value: "35+", label: "Years serving Snohomish County" },
        { value: "4.9★", label: "Average homeowner rating" },
      ],
    },
    {
      type: "intro",
      variant: "split",
      heading: "Three generations of dependable electrical craftsmanship",
      body: "We show up when promised, explain every option clearly, and leave every mechanical room cleaner than we found it.",
      highlights: ["Upfront written pricing", "Same-week permit inspection"],
      media: {
        image: `image:${HASH_B}`,
        alt: "Clean conduit bendwork along a commercial mechanical room wall",
        width: 1200,
        height: 800,
      },
    },
    {
      type: "services",
      variant: "grid-3",
      surface: "muted",
      heading: "Electrical services",
      items: [
        {
          title: "Multi-Family",
          summary: "Meter banks, EV-ready garages, and common-area upgrades.",
          href: "/services/multi-family",
          price: "Custom bid",
        },
        {
          title: "Commercial",
          summary: "Three-phase service, tenant improvements, and LED retrofits.",
          href: "/services/commercial",
        },
      ],
    },
    {
      type: "proof-band",
      variant: "split-cta",
      surface: "primary",
      heading: "Code-tight work, on schedule.",
      stats: [{ value: "100%", label: "First-pass inspection rate" }],
      cta: { label: "Schedule a walk-through", href: "/contact" },
    },
    {
      type: "reviews",
      variant: "cards",
      heading: "What neighbours say",
      items: [
        {
          quote: "Upgraded our 200A panel in a single day and labelled every breaker cleanly.",
          author: "Hannah M.",
          location: "Everett, WA",
          rating: 5,
        },
      ],
    },
    {
      type: "values",
      variant: "numbered",
      surface: "muted",
      heading: "How we work",
      items: [
        { title: "Safety first", description: "NEC-compliant installs without shortcuts." },
        { title: "Plain-spoken quotes", description: "Clear line items before work starts." },
      ],
    },
    {
      type: "logos",
      variant: "strip",
      heading: "Trusted equipment partners",
      items: [{ name: "Square D" }, { name: "Lutron" }, { name: "Leviton" }],
    },
    {
      type: "faq",
      variant: "accordion",
      heading: "Common questions",
      items: [
        {
          question: "Do you pull all city and county permits?",
          answer: "Yes, every permitted job includes full L&I permitting and inspection sign-off.",
        },
      ],
    },
    {
      type: "cta-band",
      variant: "centered",
      surface: "dark",
      heading: "Ready to start your electrical project?",
      primaryCta: { label: "Request a quote", href: "/contact" },
    },
  ],
});

const NESTED_SERVICE_JSON = JSON.stringify({
  schemaVersion: 1,
  title: "Multi-Family Electrical — Alder & Pine Electric",
  description:
    "Dedicated multi-family electrical installations, meter stacks, and EV charging infrastructure in Snohomish County.",
  sections: [
    {
      type: "prose",
      variant: "case-study",
      heading: "Multi-Family Electrical Infrastructure",
      markdown:
        "## Scope\n\nMeter banks, sub-panels, and <script>alert(1)</script> safe code upgrades.",
    },
  ],
});

const CONTACT_JSON = JSON.stringify({
  schemaVersion: 1,
  title: "Contact Alder & Pine Electric",
  description:
    "Reach our Marysville dispatch desk by phone or form for residential, commercial, and multi-family estimates.",
  sections: [
    {
      type: "contact",
      variant: "split-form-map",
      heading: "Request an estimate",
      lead: "Tell us what you are building or upgrading and we will respond within one business day.",
      showHours: true,
      showServiceAreas: true,
      showMap: true,
    },
  ],
});

const NAV_JSON = JSON.stringify({
  schemaVersion: 1,
  header: [
    { label: "Home", href: "/" },
    {
      label: "Services",
      href: "/services/multi-family",
      children: [
        { label: "Multi-Family", href: "/services/multi-family", description: "Apartments & HOAs" },
      ],
    },
    { label: "Contact", href: "/contact" },
  ],
  headerCta: { label: "(360) 555-0148", href: "tel:+13605550148", style: "phone" },
  footerColumns: [
    {
      heading: "Services",
      links: [{ label: "Multi-Family", href: "/services/multi-family" }],
    },
  ],
  legalLinks: [{ label: "Contact", href: "/contact" }],
});

const ENV = {
  SITE_HOST: "alderpine.example",
  PREVIEW_SECRET: "secret",
  CF_VERSION_METADATA: { id: "v-100" },
};

describe("content routing, link validation, and structured site renderer", () => {
  it("refuses reserved route prefixes and paths deeper than 3 segments", () => {
    for (const bad of [
      "content/pages/admin.json",
      "content/pages/studio/editor.json",
      "content/pages/posts/foo.json",
      "content/pages/media/bar.json",
      "content/pages/fonts/x.json",
      "content/pages/api/v1.json",
      "content/pages/a/b/c/d.json",
    ]) {
      expect(() => assertEditablePath(bad)).toThrow(Refusal);
    }
    expect(assertEditablePath("content/pages/services/multi-family/ev.json")).toBe(
      "content/pages/services/multi-family/ev.json",
    );
  });

  it("refuses broken internal links in nav.json with exact JSON path", () => {
    const brokenNav = JSON.stringify({
      schemaVersion: 1,
      header: [{ label: "Missing", href: "/does-not-exist" }],
      footerColumns: [],
    });
    try {
      siteContent({
        "content/site/site.md": SITE_MD,
        "content/pages/home.json": HOME_JSON,
        "content/nav.json": brokenNav,
      });
      assert.fail("Expected broken nav link refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(Refusal);
      const refusal = error as Refusal;
      expect(refusal.code).toBe("BAD_CONTENT");
      expect(refusal.message).toContain("header[0].href");
      expect(refusal.message).toContain("/does-not-exist");
    }
  });

  it("renders all 11 blocks, nested routes, LCP preloads, AVIF/WebP picture, JSON-LD, Speculation-Rules, and 304 ETag", async () => {
    const compiled = siteContent({
      "content/site/site.md": SITE_MD,
      "content/business.json": BUSINESS_JSON,
      "content/theme.json": THEME_JSON,
      "content/nav.json": NAV_JSON,
      "content/pages/home.json": HOME_JSON,
      "content/pages/services/multi-family.json": NESTED_SERVICE_JSON,
      "content/pages/contact.json": CONTACT_JSON,
    });

    expect(compiled.referencedMedia).toEqual([HASH_A, HASH_B]);

    const site = createSite(JSON.stringify(compiled));
    const homeRes = await site.fetch(new Request("https://alderpine.example/"), ENV);
    expect(homeRes.status).toBe(200);
    expect(homeRes.headers.get("speculation-rules")).toBe('"/_speculation.json"');
    expect(homeRes.headers.get("cache-control")).toContain("s-maxage=3600");
    expect(homeRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(homeRes.headers.get("content-security-policy")).not.toContain("script-src");
    expect(homeRes.headers.get("content-security-policy")).not.toContain("frame-src");

    const etag = homeRes.headers.get("etag");
    expect(etag).toBeTruthy();

    // Conditional 304 Not Modified on matching ETag
    const notModified = await site.fetch(
      new Request("https://alderpine.example/", { headers: { "if-none-match": etag ?? "" } }),
      ENV,
    );
    expect(notModified.status).toBe(304);

    const html = await homeRes.text();
    // Single <h1>, skip link, landmarks, LCP preload, AVIF/WebP picture, lazy below-the-fold
    expect(html.match(/<h1\b/g)?.length).toBe(1);
    expect(html).toContain('class="cms-skip"');
    expect(html).toContain('<main id="main">');
    expect(html).toContain('rel="preload" as="image" type="image/avif"');
    expect(html).toContain('fetchpriority="high"');
    expect(html).toContain('loading="lazy" fetchpriority="low"');
    expect(html).toContain(`<source type="image/avif" srcset="/media/${HASH_A}/`);
    expect(html).toContain(`"@type":"Electrician"`);
    expect(html).toContain(`"@type":"FAQPage"`);
    expect(html).not.toContain("<script>");

    // Nested route renders prose cleanly with script stripped
    const nestedRes = await site.fetch(
      new Request("https://alderpine.example/services/multi-family"),
      ENV,
    );
    expect(nestedRes.status).toBe(200);
    const nestedHtml = await nestedRes.text();
    expect(nestedHtml).toContain("Multi-Family Electrical Infrastructure");
    expect(nestedHtml).not.toContain("<script>alert(1)</script>");

    // Speculation rules, sitemap.xml, robots.txt, og.svg
    const specRes = await site.fetch(
      new Request("https://alderpine.example/_speculation.json"),
      ENV,
    );
    expect(specRes.status).toBe(200);
    expect(specRes.headers.get("content-type")).toContain("application/speculationrules+json");

    const sitemapRes = await site.fetch(new Request("https://alderpine.example/sitemap.xml"), ENV);
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain("https://alderpine.example/services/multi-family");
    expect(sitemapXml).toContain("https://alderpine.example/contact");

    const robotsRes = await site.fetch(new Request("https://alderpine.example/robots.txt"), ENV);
    const robotsTxt = await robotsRes.text();
    expect(robotsTxt).toContain("Sitemap: https://alderpine.example/sitemap.xml");
    expect(robotsTxt).toContain("Disallow: /studio");

    const ogRes = await site.fetch(new Request("https://alderpine.example/og.svg"), ENV);
    expect(ogRes.status).toBe(200);
    expect(await ogRes.text()).toContain("<svg");
  });

  it("renders static map image with IntersectionObserver progressive upgrade, strict CSP hash, and ?map=1 server fallback", async () => {
    const compiled = siteContent({
      "content/site/site.md": SITE_MD,
      "content/business.json": BUSINESS_JSON,
      "content/theme.json": THEME_JSON,
      "content/nav.json": NAV_JSON,
      "content/pages/home.json": HOME_JSON,
      "content/pages/services/multi-family.json": NESTED_SERVICE_JSON,
      "content/pages/contact.json": CONTACT_JSON,
    });
    const site = createSite(JSON.stringify(compiled));

    const initial = await site.fetch(new Request("https://alderpine.example/contact"), ENV);
    expect(initial.status).toBe(200);
    const initialCsp = initial.headers.get("content-security-policy") ?? "";
    expect(initialCsp).toContain("script-src 'sha256-");
    expect(initialCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(initialCsp).toContain("frame-src https://www.google.com");
    const initialHtml = await initial.text();
    expect(initialHtml).not.toContain("<iframe");
    expect(initialHtml).toContain('src="/map.svg"');
    expect(initialHtml).toContain("IntersectionObserver");
    expect(initialHtml).toContain("Load interactive map");
    expect(initialHtml).toContain('action="/leads"');
    expect(initialHtml).toContain('name="company_website"');

    const mapSvg = await site.fetch(new Request("https://alderpine.example/map.svg"), ENV);
    expect(mapSvg.status).toBe(200);
    expect(mapSvg.headers.get("content-type")).toContain("image/svg+xml");
    expect(await mapSvg.text()).toContain("<svg");

    const withMap = await site.fetch(new Request("https://alderpine.example/contact?map=1"), ENV);
    expect(withMap.status).toBe(200);
    expect(withMap.headers.get("content-security-policy")).toContain(
      "frame-src https://www.google.com",
    );
    const mapHtml = await withMap.text();
    expect(mapHtml).toContain("<iframe");
    expect(mapHtml).toContain("https://www.google.com/maps/embed");
  });

  it("preserves whitespace inside <pre> and <code> when minifying HTML", () => {
    const input = "<div>\n  <p>Hello</p>\n  <pre>  line 1\n    line 2</pre>\n</div>";
    const out = minifyHtml(input);
    expect(out).toContain("<pre>  line 1\n    line 2</pre>");
    expect(out).not.toContain("<div>\n");
  });

  it("exposes contactRoutes for every page containing a contact section, not only /contact", () => {
    const estimatePage = JSON.stringify({
      schemaVersion: 1,
      title: "Request Estimate",
      description: "Get a quote",
      sections: [
        {
          id: "est-contact",
          type: "contact",
          heading: "Request an estimate",
          submitLabel: "Send",
        },
      ],
    });
    const compiled = siteContent({
      "content/site/site.md": SITE_MD,
      "content/business.json": BUSINESS_JSON,
      "content/theme.json": THEME_JSON,
      "content/nav.json": NAV_JSON,
      "content/pages/home.json": HOME_JSON,
      "content/pages/services/multi-family.json": NESTED_SERVICE_JSON,
      "content/pages/contact.json": CONTACT_JSON,
      "content/pages/estimate.json": estimatePage,
    });
    const site = createSite(JSON.stringify(compiled));

    expect(site.contactRoutes.has("/contact")).toBe(true);
    expect(site.contactRoutes.has("/estimate")).toBe(true);
    expect(site.contactRoutes.has("/")).toBe(false);
    expect(site.contactRoutes.has("/services/multi-family")).toBe(false);
  });
});
