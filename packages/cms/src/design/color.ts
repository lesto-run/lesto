import { Refusal } from "../refusal";

export interface ParsedColor {
  readonly l: number;
  readonly c: number;
  readonly h: number;
  readonly srgb: readonly [number, number, number];
  readonly raw: string;
}

export interface ThemeColorsInput {
  readonly background: string;
  readonly foreground: string;
  readonly primary: string;
  readonly accent: string;
  readonly primaryForeground?: string | undefined;
  readonly accentForeground?: string | undefined;
  readonly muted?: string | undefined;
  readonly mutedForeground?: string | undefined;
  readonly card?: string | undefined;
  readonly cardForeground?: string | undefined;
  readonly border?: string | undefined;
  readonly darkBackground?: string | undefined;
  readonly darkForeground?: string | undefined;
  readonly darkMuted?: string | undefined;
  readonly darkBorder?: string | undefined;
}

export interface ResolvedPalette {
  readonly background: string;
  readonly foreground: string;
  readonly primary: string;
  readonly primaryForeground: string;
  readonly accent: string;
  readonly accentForeground: string;
  readonly muted: string;
  readonly mutedForeground: string;
  readonly card: string;
  readonly cardForeground: string;
  readonly border: string;
  readonly darkBackground: string;
  readonly darkForeground: string;
  readonly darkMuted: string;
  readonly darkBorder: string;
}

export interface ContrastCheck {
  readonly pair: string;
  readonly foregroundPath: string;
  readonly backgroundPath: string;
  readonly ratio: number;
  readonly required: number;
  readonly pass: boolean;
  readonly aaa: boolean;
}

export interface PaletteAuditResult {
  readonly palette: ResolvedPalette;
  readonly checks: readonly ContrastCheck[];
}

const HEX_SHORT = /^#([0-9a-f]{3})$/i;
const HEX_LONG = /^#([0-9a-f]{6})$/i;
const OKLCH_PATTERN =
  /^oklch\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(%?))\s+([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+))(?:deg)?\s*\)$/i;

const DEFAULT_DARK_FG = "oklch(0.15 0.012 260)";
const DEFAULT_LIGHT_FG = "oklch(0.985 0.004 90)";
const PURE_BLACK = "#000000";
const PURE_WHITE = "#ffffff";
const WCAG_AA_NORMAL = 4.5;
const WCAG_AAA_NORMAL = 7.0;
const DERIVED_TARGET_RATIO = 4.8;

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function normalizeHue(h: number): number {
  const mod = h % 360;
  return mod < 0 ? mod + 360 : mod === 0 ? 0 : mod;
}

function srgbChannelToLinear(channel: number): number {
  const v = clamp01(channel);
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearChannelToSrgb(linear: number): number {
  const v = clamp01(linear);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}

function trimFixed(value: number, decimals: number): string {
  const rounded = Number(value.toFixed(decimals));
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  return String(safe);
}

/**
 * Convert OKLCH (L in [0,1], C >= 0, H in degrees) to clamped gamma-encoded sRGB [0..1].
 * Uses Björn Ottosson's exact OKLab -> LMS -> linear sRGB matrices.
 */
export function oklchToSrgb(l: number, c: number, h: number): readonly [number, number, number] {
  const hRad = (h * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const lPrime = l + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = l - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = lPrime * lPrime * lPrime;
  const m3 = mPrime * mPrime * mPrime;
  const s3 = sPrime * sPrime * sPrime;

  const rLin = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  return [
    clamp01(linearChannelToSrgb(rLin)),
    clamp01(linearChannelToSrgb(gLin)),
    clamp01(linearChannelToSrgb(bLin)),
  ];
}

/**
 * Convert gamma-encoded sRGB [0..1] to OKLCH (L in [0,1], C >= 0, H in [0,360)).
 * Uses Björn Ottosson's exact linear sRGB -> LMS -> OKLab matrices.
 */
export function srgbToOklch(r: number, g: number, b: number): readonly [number, number, number] {
  const rLin = srgbChannelToLinear(r);
  const gLin = srgbChannelToLinear(g);
  const bLin = srgbChannelToLinear(b);

  const l = 0.4122214708 * rLin + 0.5363325363 * gLin + 0.0514459929 * bLin;
  const m = 0.2119034982 * rLin + 0.6806995451 * gLin + 0.1073969566 * bLin;
  const s = 0.0883024619 * rLin + 0.2817188376 * gLin + 0.6299787005 * bLin;

  const lPrime = Math.cbrt(l);
  const mPrime = Math.cbrt(m);
  const sPrime = Math.cbrt(s);

  const okL = clamp01(0.2104542553 * lPrime + 0.793617785 * mPrime - 0.0040720468 * sPrime);
  const okA = 1.9779984951 * lPrime - 2.428592205 * mPrime + 0.4505937099 * sPrime;
  const okB = 0.0259040371 * lPrime + 0.7827717662 * mPrime - 0.808675766 * sPrime;

  const c = Math.hypot(okA, okB);
  if (c < 1e-6) {
    return [okL, 0, 0];
  }

  const h = normalizeHue((Math.atan2(okB, okA) * 180) / Math.PI);
  return [okL, c, h];
}

export function formatOklch(l: number, c: number, h: number): string {
  const clampedL = clamp01(l);
  const clampedC = c < 0 ? 0 : c;
  const normH = clampedC < 1e-6 ? 0 : normalizeHue(h);
  return `oklch(${trimFixed(clampedL, 4)} ${trimFixed(clampedC, 4)} ${trimFixed(normH, 2)})`;
}

export function parseColor(input: string): ParsedColor | null {
  const trimmed = input.trim();

  const shortMatch = trimmed.match(HEX_SHORT);
  if (shortMatch !== null) {
    const digits = shortMatch[1] ?? "";
    const r = Number.parseInt(digits.charAt(0).repeat(2), 16) / 255;
    const g = Number.parseInt(digits.charAt(1).repeat(2), 16) / 255;
    const b = Number.parseInt(digits.charAt(2).repeat(2), 16) / 255;
    const [l, c, h] = srgbToOklch(r, g, b);
    return { l, c, h, srgb: [r, g, b], raw: trimmed };
  }

  const longMatch = trimmed.match(HEX_LONG);
  if (longMatch !== null) {
    const digits = longMatch[1] ?? "";
    const r = Number.parseInt(digits.slice(0, 2), 16) / 255;
    const g = Number.parseInt(digits.slice(2, 4), 16) / 255;
    const b = Number.parseInt(digits.slice(4, 6), 16) / 255;
    const [l, c, h] = srgbToOklch(r, g, b);
    return { l, c, h, srgb: [r, g, b], raw: trimmed };
  }

  const oklchMatch = trimmed.match(OKLCH_PATTERN);
  if (oklchMatch !== null) {
    const rawL = oklchMatch[1] ?? "";
    const isPercent = oklchMatch[2] === "%";
    const parsedL = Number.parseFloat(rawL);
    const l = isPercent ? parsedL / 100 : parsedL;
    const c = Number.parseFloat(oklchMatch[3] ?? "");
    const h = Number.parseFloat(oklchMatch[4] ?? "");

    if (!Number.isFinite(l) || !Number.isFinite(c) || !Number.isFinite(h)) return null;
    if (l < 0 || l > 1 || c < 0) return null;

    const normH = normalizeHue(h);
    const srgb = oklchToSrgb(l, c, normH);
    return { l, c, h: normH, srgb, raw: trimmed };
  }

  return null;
}

/**
 * Relative luminance per IEC 61966-2-1 / WCAG 2.1.
 */
export function relativeLuminance(srgb: readonly [number, number, number]): number {
  const [r, g, b] = srgb;
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function contrastFromSrgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function requireParsedColor(value: string, label: string, filePath?: string): ParsedColor {
  const parsed = parseColor(value);
  if (parsed === null) {
    const prefix = filePath !== undefined ? `${filePath} → ${label}` : label;
    throw new Refusal(
      "BAD_CONTENT",
      `${prefix} is not a valid hex or oklch() colour: "${value}".`,
      filePath !== undefined
        ? { path: filePath, jsonPath: label, value }
        : { jsonPath: label, value },
    );
  }
  return parsed;
}

/**
 * WCAG 2.1 contrast ratio `(L1 + 0.05) / (L2 + 0.05)` between two CSS colours.
 */
export function contrastRatio(a: string, b: string): number {
  const pa = requireParsedColor(a, "colorA");
  const pb = requireParsedColor(b, "colorB");
  return contrastFromSrgb(pa.srgb, pb.srgb);
}

/**
 * Picks whichever foreground candidate delivers higher contrast against `bg`,
 * falling back to pure black or pure white if custom candidates both fall under 4.5:1.
 */
export function pickReadableForeground(
  bg: string,
  darkCandidate: string = DEFAULT_DARK_FG,
  lightCandidate: string = DEFAULT_LIGHT_FG,
): string {
  const parsedBg = requireParsedColor(bg, "background");
  const parsedDark = requireParsedColor(darkCandidate, "darkCandidate");
  const parsedLight = requireParsedColor(lightCandidate, "lightCandidate");

  const darkRatio = contrastFromSrgb(parsedBg.srgb, parsedDark.srgb);
  const lightRatio = contrastFromSrgb(parsedBg.srgb, parsedLight.srgb);

  const bestCandidate = darkRatio >= lightRatio ? darkCandidate : lightCandidate;
  const bestRatio = Math.max(darkRatio, lightRatio);

  if (bestRatio >= WCAG_AA_NORMAL) {
    return bestCandidate;
  }

  const blackRatio = contrastFromSrgb(parsedBg.srgb, [0, 0, 0]);
  const whiteRatio = contrastFromSrgb(parsedBg.srgb, [1, 1, 1]);
  return blackRatio >= whiteRatio ? PURE_BLACK : PURE_WHITE;
}

function deriveContrastingOklch(
  startL: number,
  c: number,
  h: number,
  backgrounds: readonly ParsedColor[],
  direction: "darker" | "lighter",
  targetRatio: number = DERIVED_TARGET_RATIO,
): string {
  const step = direction === "darker" ? -0.02 : 0.02;
  let currentL = clamp01(startL);

  for (let i = 0; i < 60; i++) {
    const srgb = oklchToSrgb(currentL, c, h);
    const minRatio = Math.min(...backgrounds.map((bg) => contrastFromSrgb(srgb, bg.srgb)));
    if (minRatio >= targetRatio) {
      return formatOklch(currentL, c, h);
    }

    const nextL = clamp01(currentL + step);
    if (nextL === currentL) break;
    currentL = nextL;
  }

  // Fallback with zero chroma at the pole if chromatic stepping could not clear targetRatio.
  return direction === "darker" ? PURE_BLACK : PURE_WHITE;
}

function resolvePaletteTokens(input: ThemeColorsInput, filePath?: string): ResolvedPalette {
  const bg = requireParsedColor(input.background, "colors.background", filePath);
  const fg = requireParsedColor(input.foreground, "colors.foreground", filePath);
  const pri = requireParsedColor(input.primary, "colors.primary", filePath);
  const acc = requireParsedColor(input.accent, "colors.accent", filePath);

  const isLightCanvas = bg.l >= 0.5;
  const tintHue = bg.c > 0.005 ? bg.h : pri.c > 0.02 ? pri.h : 255;

  const muted =
    input.muted !== undefined
      ? requireParsedColor(input.muted, "colors.muted", filePath).raw
      : formatOklch(
          isLightCanvas ? Math.max(0.08, bg.l - 0.038) : Math.min(0.92, bg.l + 0.05),
          Math.min(bg.c + 0.006, 0.022),
          tintHue,
        );
  const parsedMuted = requireParsedColor(muted, "colors.muted", filePath);

  const card =
    input.card !== undefined
      ? requireParsedColor(input.card, "colors.card", filePath).raw
      : formatOklch(
          isLightCanvas ? Math.min(1, bg.l + 0.018) : Math.min(0.95, bg.l + 0.03),
          Math.min(bg.c, 0.012),
          tintHue,
        );
  const parsedCard = requireParsedColor(card, "colors.card", filePath);

  const border =
    input.border !== undefined
      ? requireParsedColor(input.border, "colors.border", filePath).raw
      : formatOklch(
          isLightCanvas ? Math.max(0.15, bg.l - 0.12) : Math.min(0.85, bg.l + 0.14),
          Math.min(bg.c + 0.008, 0.024),
          tintHue,
        );

  const cardForeground =
    input.cardForeground !== undefined
      ? requireParsedColor(input.cardForeground, "colors.cardForeground", filePath).raw
      : contrastFromSrgb(fg.srgb, parsedCard.srgb) >= WCAG_AA_NORMAL
        ? fg.raw
        : pickReadableForeground(card);

  const mutedForeground =
    input.mutedForeground !== undefined
      ? requireParsedColor(input.mutedForeground, "colors.mutedForeground", filePath).raw
      : deriveContrastingOklch(
          isLightCanvas ? Math.min(0.48, fg.l + 0.24) : Math.max(0.68, fg.l - 0.16),
          Math.min(fg.c, 0.02),
          fg.c > 0.005 ? fg.h : tintHue,
          [bg, parsedMuted],
          isLightCanvas ? "darker" : "lighter",
        );

  const primaryForeground =
    input.primaryForeground !== undefined
      ? requireParsedColor(input.primaryForeground, "colors.primaryForeground", filePath).raw
      : pickReadableForeground(pri.raw);

  const accentForeground =
    input.accentForeground !== undefined
      ? requireParsedColor(input.accentForeground, "colors.accentForeground", filePath).raw
      : pickReadableForeground(acc.raw);

  const darkHue = pri.c > 0.02 ? pri.h : 255;
  const darkBackground =
    input.darkBackground !== undefined
      ? requireParsedColor(input.darkBackground, "colors.darkBackground", filePath).raw
      : formatOklch(0.19, pri.c > 0.02 ? 0.024 : 0.008, darkHue);
  const parsedDarkBg = requireParsedColor(darkBackground, "colors.darkBackground", filePath);

  const darkForeground =
    input.darkForeground !== undefined
      ? requireParsedColor(input.darkForeground, "colors.darkForeground", filePath).raw
      : pickReadableForeground(darkBackground, DEFAULT_DARK_FG, "oklch(0.965 0.006 90)");

  const darkMuted =
    input.darkMuted !== undefined
      ? requireParsedColor(input.darkMuted, "colors.darkMuted", filePath).raw
      : deriveContrastingOklch(
          0.77,
          0.014,
          darkHue,
          [parsedDarkBg],
          parsedDarkBg.l < 0.5 ? "lighter" : "darker",
        );

  const darkBorder =
    input.darkBorder !== undefined
      ? requireParsedColor(input.darkBorder, "colors.darkBorder", filePath).raw
      : formatOklch(
          parsedDarkBg.l < 0.5
            ? Math.min(0.85, parsedDarkBg.l + 0.13)
            : Math.max(0.15, parsedDarkBg.l - 0.13),
          0.018,
          parsedDarkBg.h,
        );

  return {
    background: bg.raw,
    foreground: fg.raw,
    primary: pri.raw,
    primaryForeground,
    accent: acc.raw,
    accentForeground,
    muted,
    mutedForeground,
    card,
    cardForeground,
    border,
    darkBackground,
    darkForeground,
    darkMuted,
    darkBorder,
  };
}

interface PairAuditSpec {
  readonly pair: string;
  readonly foregroundPath: string;
  readonly backgroundPath: string;
  readonly fg: (p: ResolvedPalette) => string;
  readonly bg: (p: ResolvedPalette) => string;
  readonly required: number;
}

const CONTRAST_PAIRS: readonly PairAuditSpec[] = [
  {
    pair: "body text",
    foregroundPath: "colors.foreground",
    backgroundPath: "colors.background",
    fg: (p) => p.foreground,
    bg: (p) => p.background,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "card text",
    foregroundPath: "colors.cardForeground",
    backgroundPath: "colors.card",
    fg: (p) => p.cardForeground,
    bg: (p) => p.card,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "muted text on background",
    foregroundPath: "colors.mutedForeground",
    backgroundPath: "colors.background",
    fg: (p) => p.mutedForeground,
    bg: (p) => p.background,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "muted text on muted surface",
    foregroundPath: "colors.mutedForeground",
    backgroundPath: "colors.muted",
    fg: (p) => p.mutedForeground,
    bg: (p) => p.muted,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "primary button",
    foregroundPath: "colors.primaryForeground",
    backgroundPath: "colors.primary",
    fg: (p) => p.primaryForeground,
    bg: (p) => p.primary,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "accent surface",
    foregroundPath: "colors.accentForeground",
    backgroundPath: "colors.accent",
    fg: (p) => p.accentForeground,
    bg: (p) => p.accent,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "inverted dark band",
    foregroundPath: "colors.darkForeground",
    backgroundPath: "colors.darkBackground",
    fg: (p) => p.darkForeground,
    bg: (p) => p.darkBackground,
    required: WCAG_AA_NORMAL,
  },
  {
    pair: "inverted dark muted",
    foregroundPath: "colors.darkMuted",
    backgroundPath: "colors.darkBackground",
    fg: (p) => p.darkMuted,
    bg: (p) => p.darkBackground,
    required: WCAG_AA_NORMAL,
  },
];

/**
 * Resolves secondary palette tokens and audits every foreground/background pair
 * without throwing on WCAG contrast failures (for live inspector badges & site_check).
 */
export function auditPaletteNonThrowing(
  input: ThemeColorsInput,
  filePath?: string,
): PaletteAuditResult {
  const palette = resolvePaletteTokens(input, filePath);

  const checks: ContrastCheck[] = CONTRAST_PAIRS.map((spec) => {
    const ratio = contrastRatio(spec.fg(palette), spec.bg(palette));
    return {
      pair: spec.pair,
      foregroundPath: spec.foregroundPath,
      backgroundPath: spec.backgroundPath,
      ratio,
      required: spec.required,
      pass: ratio >= spec.required,
      aaa: ratio >= WCAG_AAA_NORMAL,
    };
  });

  return { palette, checks };
}

/**
 * Resolves secondary palette tokens and enforces WCAG AA contrast across every pair.
 * Throws a coded `Refusal("BAD_CONTENT")` naming the exact JSON path and measured ratio on failure.
 */
export function resolveAndAuditPalette(
  input: ThemeColorsInput,
  filePath: string = "content/theme.json",
): PaletteAuditResult {
  const result = auditPaletteNonThrowing(input, filePath);
  const failure = result.checks.find((check) => !check.pass);

  if (failure !== undefined) {
    const rounded = Number(failure.ratio.toFixed(2));
    throw new Refusal(
      "BAD_CONTENT",
      `${filePath} → ${failure.foregroundPath} on ${failure.backgroundPath} (${failure.pair}) fails WCAG AA contrast: ${failure.ratio.toFixed(2)}:1 < ${failure.required}:1.`,
      {
        path: filePath,
        jsonPath: failure.foregroundPath,
        backgroundPath: failure.backgroundPath,
        pair: failure.pair,
        ratio: rounded,
        required: failure.required,
      },
    );
  }

  return result;
}
