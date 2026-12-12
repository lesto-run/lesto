/**
 * @lesto/seo — SEO primitives as pure string builders, no dependencies.
 *
 *   metaTags({ title: "Home", description: "Welcome" });
 *   sitemap([{ loc: "/about" }], { baseUrl: "https://example.com" });
 *   robots({ disallow: ["/admin"], sitemap: "https://example.com/sitemap.xml" });
 *   jsonLd("Article", { headline: "Hello" });
 *   ogImage({ title: "Welcome", wordmark: "Acme" });
 */

export { metaTags } from "./meta-tags";
export type { MetaTagsInput } from "./meta-tags";

export { sitemap } from "./sitemap";
export type { SitemapOptions, SitemapUrl } from "./sitemap";

export { robots } from "./robots";
export type { RobotsInput } from "./robots";

export { ogImage } from "./og-image";
export type { OgImageColors, OgImageInput } from "./og-image";

export { faqPageJsonLd, jsonLd, localBusinessJsonLd } from "./json-ld";
export type {
  FaqJsonLdItem,
  LocalBusinessAddress,
  LocalBusinessGeo,
  LocalBusinessInput,
  LocalBusinessRating,
  LocalBusinessService,
} from "./json-ld";

export { escape } from "./escape";

export { LestoError, SeoError } from "./errors";
export type { SeoErrorCode } from "./errors";
