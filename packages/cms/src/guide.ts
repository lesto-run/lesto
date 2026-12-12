import { z } from "zod";
import {
  BUSINESS_FILE,
  MAX_PAGE_DEPTH,
  NAV_FILE,
  PAGES_DIR,
  POSTS_DIR,
  SITE_FILE,
  THEME_FILE,
} from "./config";
import {
  ART_DIRECTION_KITS,
  BusinessSchema,
  ContactSectionSchema,
  CtaBandSectionSchema,
  CURATED_FONTS,
  FaqSectionSchema,
  HeroSectionSchema,
  IntroSectionSchema,
  LogosSectionSchema,
  NavSchema,
  PageSchema,
  ProofBandSectionSchema,
  ProseSectionSchema,
  ReviewsSectionSchema,
  SCHEMA_VERSION,
  ServicesSectionSchema,
  ThemeSchema,
  ValuesSectionSchema,
  type ArtDirectionKit,
  type FontCategory,
  type FontId,
  type KitId,
  type Page,
} from "./design";
import { PatchOpSchema, type PatchOp } from "./patch";

export type GuideTopic = "all" | "catalogue" | "playbook" | "sections" | "tokens";

export type SectionTypeName =
  | "hero"
  | "intro"
  | "services"
  | "proof-band"
  | "reviews"
  | "values"
  | "logos"
  | "faq"
  | "cta-band"
  | "contact"
  | "prose";

export interface FontCatalogueEntry {
  readonly id: FontId;
  readonly label: string;
  readonly category: FontCategory;
  readonly cssFamily: string;
  readonly weights: readonly number[];
  readonly fallbackStack: string;
}

export interface FileMapEntry {
  readonly path: string;
  readonly format: "markdown-frontmatter" | "json";
  readonly required: boolean;
  readonly purpose: string;
}

export interface SiteCatalogue {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly fileMap: readonly FileMapEntry[];
  readonly schemas: {
    readonly business: Record<string, unknown>;
    readonly theme: Record<string, unknown>;
    readonly nav: Record<string, unknown>;
    readonly page: Record<string, unknown>;
    readonly patchOp: Record<string, unknown>;
    readonly sections: Readonly<Record<SectionTypeName, Record<string, unknown>>>;
  };
  readonly kits: Readonly<Record<KitId, ArtDirectionKit>>;
  readonly fonts: readonly FontCatalogueEntry[];
  readonly examples: {
    readonly craftTradesPage: Page;
    readonly editorialStudioPage: Page;
    readonly patchOps: readonly PatchOp[];
  };
}

function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { unrepresentable: "any" });
}

const FILE_MAP: readonly FileMapEntry[] = [
  {
    path: SITE_FILE,
    format: "markdown-frontmatter",
    required: true,
    purpose:
      "Site identity and global metadata (name, tagline, seoTitle, seoDescription, optional noindex: true) plus legacy Markdown home body.",
  },
  {
    path: BUSINESS_FILE,
    format: "json",
    required: false,
    purpose:
      "Structured business facts (schemaVersion: 1): phone, email, address, geo, operating hours, serviceAreas, services, licenseNumber, aggregateRating, and click-to-load mapEmbedUrl. Feeds LocalBusiness JSON-LD and contact sections.",
  },
  {
    path: THEME_FILE,
    format: "json",
    required: false,
    purpose:
      "Visual system & art direction (schemaVersion: 1): starting kit, OKLCH/hex colour overrides audited to WCAG AA, curated self-hosted fonts, typographic scale, container/radius/density/header/footer tokens, and brand logo.",
  },
  {
    path: NAV_FILE,
    format: "json",
    required: false,
    purpose:
      "Header links (with optional dropdown children), primary headerCta (ideal for a click-to-call tel: button), multi-column footerColumns, and legalLinks.",
  },
  {
    path: `${PAGES_DIR}<route>.json`,
    format: "json",
    required: false,
    purpose: `Structured pages composed from the 11 typed sections (schemaVersion: 1). Supports nested lowercase kebab-case routes up to ${MAX_PAGE_DEPTH} segments deep (e.g. content/pages/home.json, content/pages/services/commercial.json).`,
  },
  {
    path: `${POSTS_DIR}<slug>.md`,
    format: "markdown-frontmatter",
    required: false,
    purpose:
      "Editorial articles, project logs, or updates with YAML frontmatter (title, summary, published) and Markdown body.",
  },
];

const CRAFT_TRADES_EXAMPLE: Page = {
  schemaVersion: SCHEMA_VERSION,
  title: "Alder & Volt Electrical — Licensed Panel Upgrades & Commercial Service in Portland",
  description:
    "Licensed Oregon master electricians for 200A panel upgrades, EV chargers, and commercial troubleshooting across Portland and Beaverton. Upfront written quotes.",
  sections: [
    {
      id: "hero",
      type: "hero",
      variant: "asymmetric",
      surface: "dark",
      eyebrow: "CCB #219408 · Licensed & Bonded",
      headline: "200-Amp Panel Upgrades Without the Multi-Week Wait",
      subheadline:
        "Master electricians serving Portland homes and light-commercial shops with upfront flat-rate pricing, clean conduit work, and city permit sign-off handled start to finish.",
      primaryCta: {
        label: "Request a Written Panel Estimate",
        href: "/#contact",
        style: "primary",
      },
      secondaryCta: {
        label: "Call Dispatch (503) 555-0148",
        href: "tel:+15035550148",
        style: "outline",
      },
      stats: [
        { value: "4.9★", label: "312 verified local reviews" },
        { value: "24 hr", label: "Permit filing turnaround" },
        { value: "5 yr", label: "Workmanship warranty" },
      ],
    },
    {
      id: "services",
      type: "services",
      variant: "bento",
      surface: "default",
      eyebrow: "Core Scope",
      heading: "Electrical Work Built to Pass Inspection the First Time",
      lead: "Every truck stocks copper bus panels, AFCI/GFCI breakers, and commercial-grade hardware.",
      items: [
        {
          title: "200A Main Service & Panel Upgrades",
          summary:
            "Replace Federal Pacific, Zinsco, or undersized 100A panels with copper-bus load centres, grounding rods, and PGE coordination.",
          href: "/services/panel-upgrades",
          price: "From $3,400",
          badge: "Most Requested",
          features: ["Permit & inspection included", "Same-day power restoration"],
        },
        {
          title: "Commercial Troubleshooting & 3-Phase",
          summary:
            "Dedicated circuits, subpanels, and motor controls for machine shops, roasteries, and kitchens.",
          href: "/services/commercial",
          price: "Quoted on site",
        },
        {
          title: "Hardwired Level 2 EV Chargers",
          summary:
            "Load calculations and clean EMT conduit runs for 48A–60A garage and driveway installations.",
          href: "/services/ev-chargers",
          price: "From $890",
        },
      ],
    },
    {
      id: "proof",
      type: "proof-band",
      variant: "stat-strip",
      surface: "muted",
      heading: "Measured in Clean Inspections, Not Sales Pitches",
      stats: [
        { value: "1,480+", label: "Panels replaced since 2016" },
        { value: "99.4%", label: "First-visit city inspection pass rate" },
        { value: "0", label: "Subcontracted crews" },
      ],
    },
    {
      id: "reviews",
      type: "reviews",
      variant: "cards",
      surface: "default",
      heading: "What Homeowners & Facility Managers Say",
      ratingSummary: "4.9 out of 5 across 312 Google reviews",
      items: [
        {
          quote:
            "They swapped our 1962 Zinsco panel for a 200A Square D QO in one day, labeled every breaker cleanly, and passed the Portland inspector with zero notes.",
          author: "Hannah Lindholm",
          location: "Laurelhurst, Portland",
          rating: 5,
          service: "200A Panel Upgrade",
        },
        {
          quote:
            "Our bakery mixer tripped a 3-phase breaker at 5 AM. Marco diagnosed a loose lug and replaced the contactor before the morning bake.",
          author: "Devon Reyes",
          role: "Head Baker, Cedar Mill Provisions",
          location: "Beaverton, OR",
          rating: 5,
          service: "Commercial Troubleshooting",
        },
      ],
    },
    {
      id: "contact",
      type: "contact",
      variant: "split-form-map",
      surface: "muted",
      heading: "Book a Site Walk or Written Quote",
      lead: "Send a photo of your panel or describe the job. A licensed electrician replies the same business day.",
      showHours: true,
      showServiceAreas: true,
      showMap: true,
      serviceOptions: ["200A Panel Upgrade", "Commercial Electrical", "EV Charger Install"],
      submitLabel: "Send Estimate Request",
    },
  ],
};

const EDITORIAL_STUDIO_EXAMPLE: Page = {
  schemaVersion: SCHEMA_VERSION,
  title: "Kestrel Architectural Millwork — Custom Cabinetry & Joinery in Burlington",
  description:
    "Bespoke white oak kitchens, library built-ins, and architectural millwork fabricated in our Burlington shop for Vermont and Hudson Valley residences.",
  sections: [
    {
      id: "hero",
      type: "hero",
      variant: "editorial",
      surface: "default",
      eyebrow: "Burlington, Vermont · Est. 2014",
      headline: "Quiet Joinery Cut from Domestic Hardwood",
      subheadline:
        "We collaborate with architects and homeowners to mill rift-sawn kitchens, libraries, and stairways that age gracefully over decades.",
      primaryCta: {
        label: "Start a Commission Inquiry",
        href: "/#contact",
        style: "primary",
      },
      secondaryCta: {
        label: "Call the Shop (802) 555-0192",
        href: "tel:+18025550192",
        style: "ghost",
      },
    },
    {
      id: "disciplines",
      type: "services",
      variant: "editorial-list",
      surface: "muted",
      eyebrow: "Disciplines",
      heading: "From Shop Drawings to Final Scribe",
      items: [
        {
          title: "Architectural Kitchens",
          summary:
            "Inset face-frame cabinetry in quarter-sawn white oak, ash, and hand-rubbed walnut with dovetailed maple boxes.",
          href: "/work/kitchens",
        },
        {
          title: "Libraries & Wall Paneling",
          summary:
            "Floor-to-ceiling shelving, concealed doors, and acoustic slatted paneling milled to laser-measured field conditions.",
          href: "/work/libraries",
        },
      ],
    },
    {
      id: "principles",
      type: "values",
      variant: "numbered",
      surface: "default",
      heading: "How the Shop Works",
      items: [
        {
          number: "01",
          title: "Single-Flitch Timber Selection",
          description:
            "Every room is pulled from sequential boards of the same kiln-dried log so grain and tone stay continuous across elevations.",
        },
        {
          number: "02",
          title: "Full-Scale Shop Mockups",
          description:
            "Before a single sheet is cut, you sign off on physical finish samples, hardware reveals, and shop drawings.",
        },
      ],
    },
    {
      id: "testimonial",
      type: "reviews",
      variant: "editorial-quote",
      surface: "dark",
      heading: "In Our Collaborators' Words",
      items: [
        {
          quote:
            "Kestrel's shop drawings caught two structural conflicts before framing closed, and their field scribe against 180-year-old plaster walls was spotless.",
          author: "Nora Callahan, AIA",
          role: "Principal, Callahan & West Architecture",
          location: "Stowe, VT",
          rating: 5,
          service: "Whole-House Millwork",
        },
      ],
    },
    {
      id: "contact",
      type: "contact",
      variant: "stacked",
      surface: "default",
      heading: "Discuss an Upcoming Project",
      lead: "Share architectural drawings or target timelines; we book fabrication slots two quarters ahead.",
      showHours: true,
      showServiceAreas: false,
      showMap: false,
      submitLabel: "Request a Shop Consultation",
    },
  ],
};

const PATCH_OP_EXAMPLES: readonly PatchOp[] = [
  {
    op: "patch_theme",
    patch: {
      kit: "editorial-studio",
      colors: {
        primary: "oklch(0.42 0.12 35)",
      },
      typography: {
        headingFont: "fraunces",
        bodyFont: "manrope",
      },
    },
  },
  {
    op: "update_section",
    page: "home",
    sectionId: "hero",
    patch: {
      headline: "Same-Week 200-Amp Panel Upgrades Across Portland",
      primaryCta: {
        label: "Schedule a Free Panel Assessment",
        href: "/#contact",
        style: "primary",
      },
    },
  },
  {
    op: "append_review",
    page: "home",
    review: {
      quote: "Arrived at 8 AM sharp, upgraded our service mast, and left the garage spotless.",
      author: "Samir Patel",
      location: "Sellwood, Portland",
      rating: 5,
      service: "200A Panel Upgrade",
    },
  },
  {
    op: "insert_section",
    page: "services/commercial",
    index: 1,
    section: {
      id: "faq",
      type: "faq",
      variant: "two-column",
      surface: "muted",
      heading: "Commercial Scheduling Questions",
      items: [
        {
          question: "Do you perform night or weekend shutdowns?",
          answer:
            "Yes. We schedule tie-ins and main breaker swaps outside operating hours so your crew never loses a shift.",
        },
      ],
    },
  },
  {
    op: "json_patch",
    path: "content/pages/home.json",
    action: "replace",
    pointer: "/sections/1/items/0/price",
    value: "From $3,600",
  },
];

let cachedCatalogue: SiteCatalogue | null = null;

/**
 * Returns the complete machine-readable `@lesto/cms` site catalogue: file map, Zod v4-derived
 * JSON Schemas for every config file, patch op, and all 11 section types, art-direction kits,
 * curated self-hosted fonts, and non-cookie-cutter examples.
 */
export function siteCatalogue(): SiteCatalogue {
  if (cachedCatalogue !== null) {
    return cachedCatalogue;
  }

  const fonts: FontCatalogueEntry[] = Object.values(CURATED_FONTS).map((font) => ({
    id: font.id,
    label: font.label,
    category: font.category,
    cssFamily: font.cssFamily,
    weights: [...font.weights],
    fallbackStack: font.fallbackStack,
  }));

  cachedCatalogue = {
    schemaVersion: SCHEMA_VERSION,
    fileMap: FILE_MAP,
    schemas: {
      business: toJsonSchema(BusinessSchema),
      theme: toJsonSchema(ThemeSchema),
      nav: toJsonSchema(NavSchema),
      page: toJsonSchema(PageSchema),
      patchOp: toJsonSchema(PatchOpSchema),
      sections: {
        hero: toJsonSchema(HeroSectionSchema),
        intro: toJsonSchema(IntroSectionSchema),
        services: toJsonSchema(ServicesSectionSchema),
        "proof-band": toJsonSchema(ProofBandSectionSchema),
        reviews: toJsonSchema(ReviewsSectionSchema),
        values: toJsonSchema(ValuesSectionSchema),
        logos: toJsonSchema(LogosSectionSchema),
        faq: toJsonSchema(FaqSectionSchema),
        "cta-band": toJsonSchema(CtaBandSectionSchema),
        contact: toJsonSchema(ContactSectionSchema),
        prose: toJsonSchema(ProseSectionSchema),
      },
    },
    kits: ART_DIRECTION_KITS,
    fonts,
    examples: {
      craftTradesPage: CRAFT_TRADES_EXAMPLE,
      editorialStudioPage: EDITORIAL_STUDIO_EXAMPLE,
      patchOps: PATCH_OP_EXAMPLES,
    },
  };

  return cachedCatalogue;
}

const SITE_PLAYBOOK_MARKDOWN = `# @lesto/cms Design & Conversion Playbook

This playbook is written for AI agents crafting or editing owner sites on \`@lesto/cms\`. Treat every site like a bespoke studio commission, never a generic template.

## 1. Anti-Cookie-Cutter Art Direction

- **Start from a kit, then tailor deliberately.** Pick the closest starting point in \`content/theme.json\` (\`craft-trades\`, \`editorial-studio\`, \`architectural-brutalist\`, or \`modern-atelier\`), then customize OKLCH colours, typography, and layout tokens to fit the real business.
- **Pair colours in OKLCH.** Keep canvas lightness high (\`L 0.96–0.99\`) with subtle chroma (\`C 0.004–0.014\`), deep ink foregrounds (\`L 0.12–0.20\`), and rich saturated primaries (\`L 0.36–0.48\`, \`C 0.08–0.19\`). Every foreground/background pair is enforced to **WCAG AA (≥ 4.5:1)** and body text should target **WCAG AAA (≥ 7:1)**.
- **Create typographic contrast.** Pair an expressive heading voice (\`fraunces\`, \`instrument-serif\`, \`newsreader\`, \`space-grotesk\`, \`plus-jakarta-sans\`) with a crisp, legible body face (\`inter\`, \`manrope\`, \`dm-sans\`) and a technical monospace (\`jetbrains-mono\`, \`ibm-plex-mono\`) for numbers, license codes, and specs.
- **Choreograph surface cadence.** Alternate section surfaces purposefully — e.g. \`dark → default → muted → default → dark → muted\` or \`default → muted → default → dark → default\` — so sections breathe without monotonous white-on-white stacks.
- **Vary layouts across sections.** Avoid repeating uniform 3-card grids on every band. Mix structural variants: \`asymmetric\` or \`editorial\` heroes, \`bento\` or \`editorial-list\` service showcases, \`numbered\` process/values, \`stat-strip\` or \`monumental\` proof bands, and \`editorial-quote\` or \`masonry\` reviews.

## 2. Local-Business Conversion Architecture

- **Lead with a concrete, specific headline.** Name the actual service, craft, and city or outcome in the hero headline ("200-Amp Panel Upgrades Without the Multi-Week Wait") instead of vague slogans ("Quality Solutions You Can Trust").
- **Put a click-to-call \`tel:\` CTA above the fold.** Wire \`tel:+1...\` into \`content/nav.json\` \`headerCta\` and/or the home hero \`secondaryCta\` so mobile visitors can dial in one tap.
- **Prove credibility with hard numbers.** Pair license numbers, years in business, warranty terms, and inspection pass rates inside \`proof-band\` and hero \`stats\`.
- **Make reviews authentic and specific.** Every review should name the customer, their neighbourhood/city (\`location\`), and the specific job performed (\`service\`), using real outcomes rather than generic praise.
- **Keep lead capture frictionless.** Place a \`contact\` section with realistic \`serviceOptions\`, operating hours (\`showHours: true\`), service areas (\`showServiceAreas: true\`), a 6-field quote form, and a privacy-friendly click-to-load Google Maps embed (\`mapEmbedUrl\` in \`content/business.json\`, never eager third-party iframes on initial paint).

## 3. 100/100/100/100 Performance, Accessibility & SEO Craft

- **Never write vague anchor text.** Ban "Click here", "Learn more", "Read more", "More info", "Here", and "Link" on every CTA and navigation link. Always name the action or destination ("View 200A Panel Pricing", "Book a Shop Consultation").
- **Write 50–160 character meta descriptions.** Every page in \`content/pages/*.json\` needs a unique \`title\` and a specific \`description\` between 50 and 165 characters.
- **Author real alt text.** Every \`media\` object must describe the subject and context ("Master electrician terminating copper feeders in a 200A panel") — never blank strings or camera filenames like \`IMG_1234.jpg\` or \`image.png\`.
- **Prevent layout shift (CLS = 0).** Specify \`aspectRatio\` (or \`width\`/\`height\`) on \`media\` references and rely on the curated self-hosted fonts with metric-matched fallbacks.
- **Zero placeholder debt.** Never leave "Coming soon", "Lorem ipsum", "TODO", "TBD", "placeholder", or \`[insert ...]\` anywhere in pages, posts, or \`site.md\`.
- **Complete \`content/business.json\`.** Always populate \`phone\`, \`email\`, \`address\`, \`hours\`, \`serviceAreas\`, and \`services\` so LocalBusiness JSON-LD is rich and accurate.

## 4. Safe Agentic MCP Workflow

1. **Inspect first (\`read_site\`).** List and read the live files before editing so you preserve existing voice, ids, and media hashes.
2. **Consult the guide (\`site_guide\`).** Fetch only the topic you need (\`tokens\`, \`sections\`, \`playbook\`, \`catalogue\`, or \`all\`) to stay lean on context.
3. **Plan targeted edits (\`change_plan\` with \`ops\`).** Prefer surgical \`PatchOp\` operations (\`patch_theme\`, \`patch_business\`, \`patch_nav\`, \`insert_section\`, \`update_section\`, \`move_section\`, \`remove_section\`, \`append_review\`, \`json_patch\`) over rewriting whole files by hand. Never mutate live content directly — \`change_plan\` creates a private preview version.
4. **Verify quality (\`site_check\`).** Run \`site_check\` to catch WCAG AA contrast regressions, missing \`tel:\` CTAs, vague anchors, placeholder copy, duplicate titles, or missing alt text before sending the preview link.
5. **Hand off for passkey approval.** Share the private preview/review URL and plain-English change summary with the owner; nothing goes live until the owner approves with their pinned passkey.
`;

/**
 * Returns the opinionated Head-of-Design + local-business conversion craft playbook as Markdown.
 */
export function sitePlaybook(): string {
  return SITE_PLAYBOOK_MARKDOWN;
}

/**
 * Returns the requested slice of the agentic site guide so LLMs with smaller context
 * windows can fetch only what they need (`"all"`, `"catalogue"`, `"playbook"`, `"sections"`, `"tokens"`).
 */
export function siteGuide(topic: GuideTopic = "all"): Record<string, unknown> {
  switch (topic) {
    case "playbook":
      return {
        topic,
        schemaVersion: SCHEMA_VERSION,
        playbook: sitePlaybook(),
      };

    case "catalogue":
      return {
        topic,
        catalogue: siteCatalogue(),
      };

    case "sections": {
      const catalogue = siteCatalogue();
      return {
        topic,
        schemaVersion: catalogue.schemaVersion,
        sectionTypes: Object.keys(catalogue.schemas.sections),
        schemas: catalogue.schemas.sections,
        pageSchema: catalogue.schemas.page,
        examples: {
          craftTradesPage: catalogue.examples.craftTradesPage,
          editorialStudioPage: catalogue.examples.editorialStudioPage,
        },
      };
    }

    case "tokens": {
      const catalogue = siteCatalogue();
      return {
        topic,
        schemaVersion: catalogue.schemaVersion,
        themeSchema: catalogue.schemas.theme,
        kits: catalogue.kits,
        fonts: catalogue.fonts,
      };
    }

    case "all":
      return {
        topic,
        catalogue: siteCatalogue(),
        playbook: sitePlaybook(),
      };
  }
}
