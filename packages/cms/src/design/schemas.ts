import { z } from "zod";
import { Refusal } from "../refusal";
import {
  parseColor,
  resolveAndAuditPalette,
  type ContrastCheck,
  type ResolvedPalette,
  type ThemeColorsInput,
} from "./color";
import { buildFontCss, type FontId } from "./fonts";

export const SCHEMA_VERSION = 1 as const;

export type KitId =
  | "craft-trades"
  | "editorial-studio"
  | "architectural-brutalist"
  | "modern-atelier";

export type TypeScale = "compact" | "balanced" | "editorial" | "monumental";
export type HeadingWeight = 400 | 500 | 600 | 700 | 800;
export type HeadingTracking = "tight" | "normal" | "wide";
export type HeadingCase = "none" | "uppercase";
export type BodyLeading = "snug" | "normal" | "relaxed";

export type ContainerWidth = "narrow" | "standard" | "wide";
export type RadiusScale = "none" | "sm" | "md" | "lg" | "pill";
export type DensityScale = "compact" | "comfortable" | "spacious";
export type BorderStyle = "hairline" | "crisp" | "bold" | "none";
export type ElevationStyle = "flat" | "subtle" | "lifted";
export type HeaderStyle = "sticky-cta" | "editorial-split" | "minimal-bar" | "centered";
export type FooterStyle = "columns" | "editorial-statement" | "compact";
export type SectionRule = "none" | "hairline" | "band-contrast";

export interface ResolvedTypography {
  readonly headingFont: FontId;
  readonly bodyFont: FontId;
  readonly monoFont: FontId;
  readonly scale: TypeScale;
  readonly headingWeight: HeadingWeight;
  readonly headingTracking: HeadingTracking;
  readonly headingCase: HeadingCase;
  readonly bodyLeading: BodyLeading;
}

export interface ResolvedLayout {
  readonly containerWidth: ContainerWidth;
  readonly radius: RadiusScale;
  readonly density: DensityScale;
  readonly borderStyle: BorderStyle;
  readonly elevation: ElevationStyle;
  readonly headerStyle: HeaderStyle;
  readonly footerStyle: FooterStyle;
  readonly sectionRule: SectionRule;
}

export interface ArtDirectionKit {
  readonly id: KitId;
  readonly label: string;
  readonly summary: string;
  readonly colors: ThemeColorsInput;
  readonly typography: ResolvedTypography;
  readonly layout: ResolvedLayout;
}

export const ART_DIRECTION_KITS: Readonly<Record<KitId, ArtDirectionKit>> = {
  "craft-trades": {
    id: "craft-trades",
    label: "Craft Trades",
    summary:
      "Industrial precision with deep slate-navy dark bands, cobalt steel primary, warm copper accent, crisp off-white canvas, and sticky CTA header.",
    colors: {
      background: "oklch(0.985 0.004 250)",
      foreground: "oklch(0.18 0.02 255)",
      primary: "oklch(0.42 0.14 252)",
      accent: "oklch(0.48 0.14 48)",
      darkBackground: "oklch(0.19 0.03 255)",
      darkForeground: "oklch(0.965 0.006 250)",
      darkMuted: "oklch(0.77 0.015 250)",
    },
    typography: {
      headingFont: "plus-jakarta-sans",
      bodyFont: "inter",
      monoFont: "jetbrains-mono",
      scale: "balanced",
      headingWeight: 700,
      headingTracking: "tight",
      headingCase: "none",
      bodyLeading: "normal",
    },
    layout: {
      containerWidth: "standard",
      radius: "md",
      density: "comfortable",
      borderStyle: "crisp",
      elevation: "subtle",
      headerStyle: "sticky-cta",
      footerStyle: "columns",
      sectionRule: "band-contrast",
    },
  },
  "editorial-studio": {
    id: "editorial-studio",
    label: "Editorial Studio",
    summary:
      "Warm limestone canvas, deep charcoal ink, sienna-terracotta accent, expressive serif headings, razor-sharp corners, hairline rules, and generous rhythm.",
    colors: {
      background: "oklch(0.965 0.012 85)",
      foreground: "oklch(0.17 0.01 60)",
      primary: "oklch(0.44 0.13 38)",
      accent: "oklch(0.4 0.075 142)",
      darkBackground: "oklch(0.18 0.014 55)",
      darkForeground: "oklch(0.955 0.012 85)",
      darkMuted: "oklch(0.77 0.014 80)",
    },
    typography: {
      headingFont: "fraunces",
      bodyFont: "manrope",
      monoFont: "ibm-plex-mono",
      scale: "editorial",
      headingWeight: 600,
      headingTracking: "tight",
      headingCase: "none",
      bodyLeading: "relaxed",
    },
    layout: {
      containerWidth: "standard",
      radius: "none",
      density: "spacious",
      borderStyle: "hairline",
      elevation: "flat",
      headerStyle: "editorial-split",
      footerStyle: "editorial-statement",
      sectionRule: "hairline",
    },
  },
  "architectural-brutalist": {
    id: "architectural-brutalist",
    label: "Architectural Brutalist",
    summary:
      "Cool concrete alabaster, jet black ink, signal vermilion primary, cobalt accent, monumental uppercase grotesk headings, and bold structural borders.",
    colors: {
      background: "oklch(0.96 0.004 260)",
      foreground: "oklch(0.12 0 0)",
      primary: "oklch(0.47 0.19 28)",
      accent: "oklch(0.42 0.17 262)",
      darkBackground: "oklch(0.13 0.005 260)",
      darkForeground: "oklch(0.98 0 0)",
      darkMuted: "oklch(0.76 0.005 260)",
    },
    typography: {
      headingFont: "space-grotesk",
      bodyFont: "inter",
      monoFont: "jetbrains-mono",
      scale: "monumental",
      headingWeight: 700,
      headingTracking: "tight",
      headingCase: "uppercase",
      bodyLeading: "snug",
    },
    layout: {
      containerWidth: "wide",
      radius: "none",
      density: "compact",
      borderStyle: "bold",
      elevation: "flat",
      headerStyle: "minimal-bar",
      footerStyle: "compact",
      sectionRule: "hairline",
    },
  },
  "modern-atelier": {
    id: "modern-atelier",
    label: "Modern Atelier",
    summary:
      "Crisp alabaster canvas, deep forest-pine primary, antique brass accent, refined editorial serif + geometric sans pairing, and understated elevation.",
    colors: {
      background: "oklch(0.988 0.004 110)",
      foreground: "oklch(0.19 0.02 155)",
      primary: "oklch(0.36 0.075 155)",
      accent: "oklch(0.47 0.095 75)",
      darkBackground: "oklch(0.18 0.028 158)",
      darkForeground: "oklch(0.965 0.008 100)",
      darkMuted: "oklch(0.78 0.018 145)",
    },
    typography: {
      headingFont: "newsreader",
      bodyFont: "dm-sans",
      monoFont: "ibm-plex-mono",
      scale: "balanced",
      headingWeight: 600,
      headingTracking: "normal",
      headingCase: "none",
      bodyLeading: "relaxed",
    },
    layout: {
      containerWidth: "standard",
      radius: "sm",
      density: "comfortable",
      borderStyle: "hairline",
      elevation: "subtle",
      headerStyle: "centered",
      footerStyle: "columns",
      sectionRule: "none",
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Verifies that a raw JSON content document declares `schemaVersion: 1`.
 */
export function assertSchemaVersion(raw: unknown, path: string): void {
  if (!isRecord(raw)) {
    throw new Refusal("BAD_CONTENT", `${path} must be a JSON object with "schemaVersion": 1.`, {
      path,
      schemaVersion: undefined,
    });
  }

  const version = raw.schemaVersion;
  if (version === undefined) {
    throw new Refusal(
      "BAD_CONTENT",
      `${path} is missing required "schemaVersion": ${SCHEMA_VERSION}.`,
      { path, schemaVersion: undefined },
    );
  }

  if (version !== SCHEMA_VERSION) {
    throw new Refusal(
      "BAD_CONTENT",
      `${path} has unsupported schemaVersion ${String(version)}; expected ${SCHEMA_VERSION}.`,
      { path, schemaVersion: version },
    );
  }
}

function formatJsonPath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return "(root)";
  let out = "";
  for (const seg of segments) {
    if (typeof seg === "number") {
      out += `[${seg}]`;
    } else {
      const key = String(seg);
      out += out.length === 0 ? key : `.${key}`;
    }
  }
  return out;
}

function fixHintForIssue(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "invalid_type":
      return " Check the field type and provide a valid value.";
    case "too_small":
      return " Provide a non-empty value meeting the minimum length/count.";
    case "too_big":
      return " Shorten the value so it stays within the allowed maximum.";
    case "invalid_value":
      return " Choose one of the allowed option values.";
    case "invalid_format":
      return " Fix the format (e.g. valid email, URL, or slug).";
    case "unrecognized_keys":
      return " Remove unsupported fields or fix a typo in the key name.";
    default:
      return "";
  }
}

/**
 * Formats a `z.ZodError` into a coded `Refusal("BAD_CONTENT")` carrying exact
 * JSON paths (e.g. `content/pages/home.json → sections[2].items[0].price`) and fix hints.
 */
export function formatZodIssues(path: string, error: z.ZodError): Refusal {
  const formatted = error.issues.map((issue) => {
    const jsonPath = formatJsonPath(issue.path);
    const hint = fixHintForIssue(issue);
    return {
      jsonPath,
      message: issue.message,
      formatted: `${path} → ${jsonPath}: ${issue.message}${hint}`,
    };
  });

  const first = formatted[0];
  const message =
    formatted.length <= 1
      ? (first?.formatted ?? `${path} failed schema validation.`)
      : `${formatted.map((entry) => entry.formatted).join(" | ")}`;

  return new Refusal("BAD_CONTENT", message, {
    path,
    jsonPath: first?.jsonPath ?? "(root)",
    issues: formatted.map((entry) => ({ jsonPath: entry.jsonPath, message: entry.message })),
  });
}

// --- Primitive validators ---

const IMAGE_HASH_PATTERN = /^image:[a-f0-9]{64}$/;
const SECTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function isSafeHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function isSafeHref(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "mailto:" || url.protocol === "tel:";
  } catch {
    return false;
  }
}

function isSafeMediaImage(value: string): boolean {
  const trimmed = value.trim();
  if (IMAGE_HASH_PATTERN.test(trimmed)) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("..")) {
    return true;
  }
  return isSafeHttpsUrl(trimmed);
}

function isValidGoogleMapsEmbedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "www.google.com" &&
      (url.pathname === "/maps/embed" || url.pathname.startsWith("/maps/embed/"))
    );
  } catch {
    return false;
  }
}

const SafeHrefSchema = z
  .string()
  .min(1)
  .refine(isSafeHref, "Must be a relative path (/...), #anchor, https://, mailto:, or tel: URL.");

const SafeHttpsUrlSchema = z
  .string()
  .min(1)
  .refine(isSafeHttpsUrl, "Must be a valid https:// URL.");

function isValidStaticMapUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("..")) {
    return true;
  }
  try {
    const url = new URL(trimmed);
    return (
      url.protocol === "https:" &&
      url.hostname === "maps.googleapis.com" &&
      url.pathname === "/maps/api/staticmap"
    );
  } catch {
    return false;
  }
}

const GoogleMapsEmbedUrlSchema = z
  .string()
  .min(1)
  .refine(isValidGoogleMapsEmbedUrl, "Must be a valid https://www.google.com/maps/embed URL.");

const StaticMapUrlSchema = z
  .string()
  .min(1)
  .refine(
    isValidStaticMapUrl,
    "Must be a valid https://maps.googleapis.com/maps/api/staticmap URL or site-relative /path.",
  );

const ColorStringSchema = z
  .string()
  .min(1)
  .refine(
    (val) => parseColor(val) !== null,
    "Must be a valid #rgb, #rrggbb, or oklch(L C H) colour.",
  );

const FontIdSchema = z.enum([
  "instrument-serif",
  "fraunces",
  "newsreader",
  "playfair",
  "plus-jakarta-sans",
  "inter",
  "dm-sans",
  "space-grotesk",
  "manrope",
  "jetbrains-mono",
  "ibm-plex-mono",
]);

const KitIdSchema = z.enum([
  "craft-trades",
  "editorial-studio",
  "architectural-brutalist",
  "modern-atelier",
]);

// --- Shared Media & CTA schemas ---

export const MediaRefSchema = z.object({
  image: z
    .string()
    .min(1)
    .refine(
      isSafeMediaImage,
      'Must be an "image:<64-hex>" asset reference, a safe relative /path, or an https:// URL.',
    ),
  alt: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  caption: z.string().min(1).optional(),
  aspectRatio: z.enum(["16/9", "4/3", "3/2", "4/5", "1/1", "21/9"]).optional(),
});

export const CtaSchema = z.object({
  label: z.string().min(1),
  href: SafeHrefSchema,
  style: z.enum(["primary", "secondary", "outline", "ghost"]).optional(),
});

// --- BusinessSchema (content/business.json) ---

export const BusinessSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  businessType: z.string().min(1).default("LocalBusiness"),
  legalName: z.string().min(1).optional(),
  foundedYear: z.number().int().min(1800).max(2100).optional(),
  licenseNumber: z.string().min(1).optional(),
  phone: z.string().min(1),
  email: z.email(),
  priceRange: z.string().min(1).optional(),
  address: z.object({
    street: z.string().min(1),
    city: z.string().min(1),
    region: z.string().min(1),
    postalCode: z.string().min(1),
    country: z.string().min(1).optional(),
  }),
  geo: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .optional(),
  hours: z.array(
    z.object({
      days: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
      opens: z.string().min(1),
      closes: z.string().min(1),
      label: z.string().min(1).optional(),
    }),
  ),
  serviceAreas: z.array(z.string().min(1)),
  services: z.array(
    z.object({
      slug: z.string().min(1).optional(),
      name: z.string().min(1),
      summary: z.string().min(1),
      price: z.string().min(1).optional(),
      duration: z.string().min(1).optional(),
      category: z.string().min(1).optional(),
    }),
  ),
  social: z
    .array(
      z.object({
        platform: z.string().min(1),
        url: SafeHttpsUrlSchema,
      }),
    )
    .optional(),
  mapEmbedUrl: GoogleMapsEmbedUrlSchema.optional(),
  mapStaticUrl: StaticMapUrlSchema.optional(),
  aggregateRating: z
    .object({
      rating: z.number().min(1).max(5),
      count: z.number().int().positive(),
    })
    .optional(),
});

// --- ThemeSchema (content/theme.json) ---

const ThemeColorsOverrideSchema = z.object({
  background: ColorStringSchema.optional(),
  foreground: ColorStringSchema.optional(),
  primary: ColorStringSchema.optional(),
  primaryForeground: ColorStringSchema.optional(),
  accent: ColorStringSchema.optional(),
  accentForeground: ColorStringSchema.optional(),
  muted: ColorStringSchema.optional(),
  mutedForeground: ColorStringSchema.optional(),
  card: ColorStringSchema.optional(),
  cardForeground: ColorStringSchema.optional(),
  border: ColorStringSchema.optional(),
  darkBackground: ColorStringSchema.optional(),
  darkForeground: ColorStringSchema.optional(),
  darkMuted: ColorStringSchema.optional(),
  darkBorder: ColorStringSchema.optional(),
});

export const ThemeSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kit: KitIdSchema.optional(),
  colors: ThemeColorsOverrideSchema.optional(),
  typography: z
    .object({
      headingFont: FontIdSchema.optional(),
      bodyFont: FontIdSchema.optional(),
      monoFont: FontIdSchema.optional(),
      scale: z.enum(["compact", "balanced", "editorial", "monumental"]).optional(),
      headingWeight: z
        .union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)])
        .optional(),
      headingTracking: z.enum(["tight", "normal", "wide"]).optional(),
      headingCase: z.enum(["none", "uppercase"]).optional(),
      bodyLeading: z.enum(["snug", "normal", "relaxed"]).optional(),
    })
    .optional(),
  layout: z
    .object({
      containerWidth: z.enum(["narrow", "standard", "wide"]).optional(),
      radius: z.enum(["none", "sm", "md", "lg", "pill"]).optional(),
      density: z.enum(["compact", "comfortable", "spacious"]).optional(),
      borderStyle: z.enum(["hairline", "crisp", "bold", "none"]).optional(),
      elevation: z.enum(["flat", "subtle", "lifted"]).optional(),
      headerStyle: z.enum(["sticky-cta", "editorial-split", "minimal-bar", "centered"]).optional(),
      footerStyle: z.enum(["columns", "editorial-statement", "compact"]).optional(),
      sectionRule: z.enum(["none", "hairline", "band-contrast"]).optional(),
    })
    .optional(),
  brand: z
    .object({
      logoMediaHash: z
        .string()
        .regex(IMAGE_HASH_PATTERN, 'Must be an "image:<64-hex>" asset reference.')
        .optional(),
      logoAlt: z.string().min(1).optional(),
      markText: z.string().min(1).optional(),
      badgeText: z.string().min(1).optional(),
    })
    .optional(),
});

// --- NavSchema (content/nav.json) ---

export const NavSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  header: z.array(
    z.object({
      label: z.string().min(1),
      href: SafeHrefSchema,
      children: z
        .array(
          z.object({
            label: z.string().min(1),
            href: SafeHrefSchema,
            description: z.string().min(1).optional(),
          }),
        )
        .optional(),
    }),
  ),
  headerCta: z
    .object({
      label: z.string().min(1),
      href: SafeHrefSchema,
      style: z.enum(["primary", "outline", "phone"]).optional(),
    })
    .optional(),
  footerColumns: z.array(
    z.object({
      heading: z.string().min(1),
      links: z.array(
        z.object({
          label: z.string().min(1),
          href: SafeHrefSchema,
        }),
      ),
    }),
  ),
  legalLinks: z
    .array(
      z.object({
        label: z.string().min(1),
        href: SafeHrefSchema,
      }),
    )
    .optional(),
});

// --- 11 Section Schemas ---

const SectionBaseShape = {
  id: z.string().regex(SECTION_ID_PATTERN, "Section id must be lowercase kebab-case.").optional(),
  surface: z.enum(["default", "muted", "dark", "primary", "accent"]).optional(),
  spacing: z.enum(["tight", "normal", "generous"]).optional(),
  align: z.enum(["left", "center"]).optional(),
  eyebrow: z.string().min(1).optional(),
};

const StatItemSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
});

export const HeroSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("hero"),
  variant: z.enum(["split", "editorial", "full-bleed", "centered", "asymmetric"]).optional(),
  headline: z.string().min(1),
  subheadline: z.string().min(1),
  primaryCta: CtaSchema,
  secondaryCta: CtaSchema.optional(),
  media: MediaRefSchema.optional(),
  stats: z.array(StatItemSchema).optional(),
  badges: z.array(z.string().min(1)).optional(),
  announcement: z.string().min(1).optional(),
});

export const IntroSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("intro"),
  variant: z.enum(["split", "editorial-pull", "centered", "offset-grid"]).optional(),
  heading: z.string().min(1),
  body: z.string().min(1),
  media: MediaRefSchema.optional(),
  highlights: z.array(z.string().min(1)).optional(),
  cta: CtaSchema.optional(),
  statCallout: StatItemSchema.optional(),
});

export const ServicesSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("services"),
  variant: z.enum(["grid-3", "grid-2", "bento", "editorial-list"]).optional(),
  heading: z.string().min(1),
  lead: z.string().min(1).optional(),
  items: z
    .array(
      z.object({
        title: z.string().min(1),
        summary: z.string().min(1),
        href: SafeHrefSchema.optional(),
        price: z.string().min(1).optional(),
        badge: z.string().min(1).optional(),
        media: MediaRefSchema.optional(),
        features: z.array(z.string().min(1)).optional(),
      }),
    )
    .min(1),
});

export const ProofBandSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("proof-band"),
  variant: z.enum(["stat-strip", "split-cta", "monumental"]).optional(),
  heading: z.string().min(1),
  subtext: z.string().min(1).optional(),
  stats: z.array(StatItemSchema).min(1),
  cta: CtaSchema.optional(),
  secondaryCta: CtaSchema.optional(),
});

export const ReviewsSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("reviews"),
  variant: z.enum(["cards", "editorial-quote", "masonry"]).optional(),
  heading: z.string().min(1),
  ratingSummary: z.string().min(1).optional(),
  items: z
    .array(
      z.object({
        quote: z.string().min(1),
        author: z.string().min(1),
        role: z.string().min(1).optional(),
        location: z.string().min(1).optional(),
        rating: z.number().int().min(1).max(5).optional(),
        service: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

export const ValuesSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("values"),
  variant: z.enum(["numbered", "grid", "split-story"]).optional(),
  heading: z.string().min(1),
  lead: z.string().min(1).optional(),
  media: MediaRefSchema.optional(),
  items: z
    .array(
      z.object({
        number: z.string().min(1).optional(),
        title: z.string().min(1),
        description: z.string().min(1),
      }),
    )
    .min(1),
});

export const LogosSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("logos"),
  variant: z.enum(["strip", "grid"]).optional(),
  heading: z.string().min(1),
  items: z
    .array(
      z.object({
        name: z.string().min(1),
        media: MediaRefSchema.optional(),
        caption: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

export const FaqSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("faq"),
  variant: z.enum(["accordion", "two-column"]).optional(),
  heading: z.string().min(1),
  lead: z.string().min(1).optional(),
  items: z
    .array(
      z.object({
        question: z.string().min(1),
        answer: z.string().min(1),
      }),
    )
    .min(1),
});

export const CtaBandSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("cta-band"),
  variant: z.enum(["centered", "split", "editorial-banner"]).optional(),
  heading: z.string().min(1),
  body: z.string().min(1).optional(),
  primaryCta: CtaSchema,
  secondaryCta: CtaSchema.optional(),
});

export const ContactSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("contact"),
  variant: z.enum(["split-form-map", "stacked"]).optional(),
  heading: z.string().min(1),
  lead: z.string().min(1).optional(),
  showHours: z.boolean().optional(),
  showServiceAreas: z.boolean().optional(),
  showMap: z.boolean().optional(),
  mapAddressLabel: z.string().min(1).optional(),
  serviceOptions: z.array(z.string().min(1)).optional(),
  submitLabel: z.string().min(1).optional(),
  privacyNote: z.string().min(1).optional(),
});

export const ProseSectionSchema = z.object({
  ...SectionBaseShape,
  type: z.literal("prose"),
  variant: z.enum(["article", "legal", "case-study"]).optional(),
  heading: z.string().min(1),
  subtitle: z.string().min(1).optional(),
  updatedAt: z.string().min(1).optional(),
  markdown: z.string().min(1),
});

export const SectionSchema = z.discriminatedUnion("type", [
  HeroSectionSchema,
  IntroSectionSchema,
  ServicesSectionSchema,
  ProofBandSectionSchema,
  ReviewsSectionSchema,
  ValuesSectionSchema,
  LogosSectionSchema,
  FaqSectionSchema,
  CtaBandSectionSchema,
  ContactSectionSchema,
  ProseSectionSchema,
]);

export const PageSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  title: z.string().min(1),
  description: z.string().min(1),
  ogImage: z
    .string()
    .min(1)
    .refine(
      isSafeMediaImage,
      'Must be an "image:<64-hex>" asset reference, a safe relative /path, or an https:// URL.',
    )
    .optional(),
  noindex: z.boolean().optional(),
  sections: z.array(SectionSchema).min(1),
});

// --- Inferred TypeScript types ---

export type MediaRef = z.infer<typeof MediaRefSchema>;
export type Cta = z.infer<typeof CtaSchema>;
export type Business = z.infer<typeof BusinessSchema>;
export type Theme = z.infer<typeof ThemeSchema>;
export type Nav = z.infer<typeof NavSchema>;
export type Section = z.infer<typeof SectionSchema>;
export type Page = z.infer<typeof PageSchema>;

export interface ThemeBrand {
  readonly logoMediaHash?: string | undefined;
  readonly logoAlt?: string | undefined;
  readonly markText?: string | undefined;
  readonly badgeText?: string | undefined;
}

export interface CompiledTheme {
  readonly kit: KitId;
  readonly palette: ResolvedPalette;
  readonly checks: readonly ContrastCheck[];
  readonly typography: ResolvedTypography;
  readonly layout: ResolvedLayout;
  readonly brand: ThemeBrand;
  readonly cssVarsBlock: string;
}

// --- Token mappings for :root CSS custom properties ---

const CONTAINER_MAP: Readonly<Record<ContainerWidth, string>> = {
  narrow: "58rem",
  standard: "74rem",
  wide: "88rem",
};

const RADIUS_MAP: Readonly<Record<RadiusScale, { readonly base: string; readonly btn: string }>> = {
  none: { base: "0px", btn: "0px" },
  sm: { base: "0.375rem", btn: "0.375rem" },
  md: { base: "0.625rem", btn: "0.5rem" },
  lg: { base: "1rem", btn: "0.75rem" },
  pill: { base: "1.25rem", btn: "9999px" },
};

const DENSITY_MAP: Readonly<
  Record<DensityScale, { readonly sectionPy: string; readonly gap: string }>
> = {
  compact: { sectionPy: "clamp(2.5rem,5vw,4rem)", gap: "1.25rem" },
  comfortable: { sectionPy: "clamp(3.5rem,7vw,5.75rem)", gap: "1.75rem" },
  spacious: { sectionPy: "clamp(4.5rem,9vw,7.5rem)", gap: "2.25rem" },
};

const BORDER_MAP: Readonly<Record<BorderStyle, string>> = {
  none: "0px",
  hairline: "1px",
  crisp: "1.5px",
  bold: "2px",
};

const ELEVATION_MAP: Readonly<
  Record<ElevationStyle, { readonly rest: string; readonly hover: string }>
> = {
  flat: { rest: "none", hover: "none" },
  subtle: {
    rest: "0 1px 2px #0000000d,0 2px 8px #0000000a",
    hover: "0 6px 20px #00000014",
  },
  lifted: {
    rest: "0 4px 16px #00000014,0 1px 3px #0000000f",
    hover: "0 12px 32px #00000024",
  },
};

const SCALE_MAP: Readonly<
  Record<
    TypeScale,
    { readonly h1: string; readonly h2: string; readonly h3: string; readonly lead: string }
  >
> = {
  compact: {
    h1: "clamp(2rem,4vw,3.1rem)",
    h2: "clamp(1.5rem,2.8vw,2.15rem)",
    h3: "clamp(1.125rem,1.6vw,1.35rem)",
    lead: "1.0625rem",
  },
  balanced: {
    h1: "clamp(2.35rem,4.8vw,3.75rem)",
    h2: "clamp(1.75rem,3.2vw,2.5rem)",
    h3: "clamp(1.2rem,1.8vw,1.45rem)",
    lead: "1.125rem",
  },
  editorial: {
    h1: "clamp(2.6rem,5.6vw,4.5rem)",
    h2: "clamp(1.9rem,3.6vw,2.9rem)",
    h3: "clamp(1.25rem,2vw,1.6rem)",
    lead: "1.1875rem",
  },
  monumental: {
    h1: "clamp(2.3rem,4.5vw,3.85rem)",
    h2: "clamp(1.85rem,3.4vw,2.85rem)",
    h3: "clamp(1.2rem,1.9vw,1.5rem)",
    lead: "1.125rem",
  },
};

const TRACKING_MAP: Readonly<Record<HeadingTracking, string>> = {
  tight: "-0.03em",
  normal: "-0.01em",
  wide: "0.03em",
};

const LEADING_MAP: Readonly<Record<BodyLeading, string>> = {
  snug: "1.5",
  normal: "1.65",
  relaxed: "1.78",
};

/**
 * Compiles a validated `Theme` against its starting art-direction kit, derives missing
 * OKLCH tokens, enforces WCAG AA contrast across every pair, and prints the `:root{...}` block.
 */
export function compileTheme(theme: Theme, filePath: string = "content/theme.json"): CompiledTheme {
  const kitId: KitId = theme.kit ?? "craft-trades";
  const kit = ART_DIRECTION_KITS[kitId];
  const colorOverrides = theme.colors ?? {};

  const mergedColors: ThemeColorsInput = {
    background: colorOverrides.background ?? kit.colors.background,
    foreground: colorOverrides.foreground ?? kit.colors.foreground,
    primary: colorOverrides.primary ?? kit.colors.primary,
    accent: colorOverrides.accent ?? kit.colors.accent,
    primaryForeground: colorOverrides.primaryForeground ?? kit.colors.primaryForeground,
    accentForeground: colorOverrides.accentForeground ?? kit.colors.accentForeground,
    muted: colorOverrides.muted ?? kit.colors.muted,
    mutedForeground: colorOverrides.mutedForeground ?? kit.colors.mutedForeground,
    card: colorOverrides.card ?? kit.colors.card,
    cardForeground: colorOverrides.cardForeground ?? kit.colors.cardForeground,
    border: colorOverrides.border ?? kit.colors.border,
    darkBackground: colorOverrides.darkBackground ?? kit.colors.darkBackground,
    darkForeground: colorOverrides.darkForeground ?? kit.colors.darkForeground,
    darkMuted: colorOverrides.darkMuted ?? kit.colors.darkMuted,
    darkBorder: colorOverrides.darkBorder ?? kit.colors.darkBorder,
  };

  const { palette, checks } = resolveAndAuditPalette(mergedColors, filePath);

  const typography: ResolvedTypography = {
    headingFont: theme.typography?.headingFont ?? kit.typography.headingFont,
    bodyFont: theme.typography?.bodyFont ?? kit.typography.bodyFont,
    monoFont: theme.typography?.monoFont ?? kit.typography.monoFont,
    scale: theme.typography?.scale ?? kit.typography.scale,
    headingWeight: theme.typography?.headingWeight ?? kit.typography.headingWeight,
    headingTracking: theme.typography?.headingTracking ?? kit.typography.headingTracking,
    headingCase: theme.typography?.headingCase ?? kit.typography.headingCase,
    bodyLeading: theme.typography?.bodyLeading ?? kit.typography.bodyLeading,
  };

  const layout: ResolvedLayout = {
    containerWidth: theme.layout?.containerWidth ?? kit.layout.containerWidth,
    radius: theme.layout?.radius ?? kit.layout.radius,
    density: theme.layout?.density ?? kit.layout.density,
    borderStyle: theme.layout?.borderStyle ?? kit.layout.borderStyle,
    elevation: theme.layout?.elevation ?? kit.layout.elevation,
    headerStyle: theme.layout?.headerStyle ?? kit.layout.headerStyle,
    footerStyle: theme.layout?.footerStyle ?? kit.layout.footerStyle,
    sectionRule: theme.layout?.sectionRule ?? kit.layout.sectionRule,
  };

  const brand: ThemeBrand = {
    logoMediaHash: theme.brand?.logoMediaHash,
    logoAlt: theme.brand?.logoAlt,
    markText: theme.brand?.markText,
    badgeText: theme.brand?.badgeText,
  };

  const fonts = buildFontCss(typography.headingFont, typography.bodyFont, typography.monoFont);
  const radius = RADIUS_MAP[layout.radius];
  const density = DENSITY_MAP[layout.density];
  const elevation = ELEVATION_MAP[layout.elevation];
  const scale = SCALE_MAP[typography.scale];

  const vars = [
    `--background:${palette.background}`,
    `--foreground:${palette.foreground}`,
    `--primary:${palette.primary}`,
    `--primary-foreground:${palette.primaryForeground}`,
    `--accent:${palette.accent}`,
    `--accent-foreground:${palette.accentForeground}`,
    `--muted:${palette.muted}`,
    `--muted-foreground:${palette.mutedForeground}`,
    `--card:${palette.card}`,
    `--card-foreground:${palette.cardForeground}`,
    `--border:${palette.border}`,
    `--dark-bg:${palette.darkBackground}`,
    `--dark-fg:${palette.darkForeground}`,
    `--dark-muted:${palette.darkMuted}`,
    `--dark-border:${palette.darkBorder}`,
    `--fh:${fonts.cssVars.fontHeading}`,
    `--fb:${fonts.cssVars.fontBody}`,
    `--fm:${fonts.cssVars.fontMono}`,
    `--ct:${CONTAINER_MAP[layout.containerWidth]}`,
    `--radius:${radius.base}`,
    `--br:${radius.btn}`,
    `--py:${density.sectionPy}`,
    `--gap:${density.gap}`,
    `--bw:${BORDER_MAP[layout.borderStyle]}`,
    `--sh:${elevation.rest}`,
    `--sh2:${elevation.hover}`,
    `--hw:${typography.headingWeight}`,
    `--ht:${TRACKING_MAP[typography.headingTracking]}`,
    `--hc:${typography.headingCase}`,
    `--lh:${LEADING_MAP[typography.bodyLeading]}`,
    `--h1:${scale.h1}`,
    `--h2:${scale.h2}`,
    `--h3:${scale.h3}`,
    `--lead:${scale.lead}`,
  ];

  const cssVarsBlock = `:root{${vars.join(";")}}`;

  return {
    kit: kitId,
    palette,
    checks,
    typography,
    layout,
    brand,
    cssVarsBlock,
  };
}

// --- Document parse helpers ---

function parseDocument<T>(schema: z.ZodType<T>, raw: unknown, path: string): T {
  assertSchemaVersion(raw, path);
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw formatZodIssues(path, result.error);
  }
  return result.data;
}

export function parseBusiness(raw: unknown, path: string = "content/business.json"): Business {
  return parseDocument(BusinessSchema, raw, path);
}

export function parseTheme(raw: unknown, path: string = "content/theme.json"): Theme {
  return parseDocument(ThemeSchema, raw, path);
}

export function parseNav(raw: unknown, path: string = "content/nav.json"): Nav {
  return parseDocument(NavSchema, raw, path);
}

export function parsePage(raw: unknown, path: string = "content/pages/home.json"): Page {
  return parseDocument(PageSchema, raw, path);
}
