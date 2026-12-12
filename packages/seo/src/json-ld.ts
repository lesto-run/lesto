/**
 * Render a JSON-LD structured-data block as a ready-to-embed `<script>`.
 *
 * The payload is the caller's `data` framed by the two fields every schema.org
 * document needs: `@context` and `@type`. We serialize with `JSON.stringify`,
 * then neutralize `<` so a value containing the literal `</script>` can never
 * break out of the surrounding element — the standard hardening for inline
 * JSON in HTML.
 */
export function jsonLd(type: string, data: Record<string, unknown>): string {
  const document = {
    "@context": "https://schema.org",
    "@type": type,
    ...data,
  };

  const json = JSON.stringify(document).replaceAll("<", "\\u003c");

  return `<script type="application/ld+json">${json}</script>`;
}

/** Postal address block for a LocalBusiness JSON-LD document. */
export interface LocalBusinessAddress {
  readonly streetAddress: string;
  readonly addressLocality: string;
  readonly addressRegion: string;
  readonly postalCode: string;
  readonly addressCountry?: string;
}

/** Geographic coordinates for a LocalBusiness JSON-LD document. */
export interface LocalBusinessGeo {
  readonly latitude: number;
  readonly longitude: number;
}

/** A service offered by the business, emitted inside `hasOfferCatalog`. */
export interface LocalBusinessService {
  readonly name: string;
  readonly description?: string;
  readonly price?: string;
  readonly priceCurrency?: string;
}

/** Aggregate review rating summary for a LocalBusiness JSON-LD document. */
export interface LocalBusinessRating {
  readonly ratingValue: number;
  readonly reviewCount: number;
  readonly bestRating?: number;
}

/** Typed input for {@link localBusinessJsonLd}. Only `name` is required. */
export interface LocalBusinessInput {
  /** Schema.org subtype such as `"Electrician"`, `"Plumber"`, or `"LocalBusiness"`. */
  readonly type?: string;
  readonly name: string;
  readonly description?: string;
  readonly url?: string;
  readonly telephone?: string;
  readonly email?: string;
  readonly image?: string;
  readonly priceRange?: string;
  readonly address?: LocalBusinessAddress;
  readonly geo?: LocalBusinessGeo;
  readonly openingHours?: readonly string[];
  readonly areaServed?: readonly string[];
  readonly sameAs?: readonly string[];
  readonly services?: readonly LocalBusinessService[];
  readonly aggregateRating?: LocalBusinessRating;
}

/**
 * Render a typed schema.org `LocalBusiness` (or subtype such as `Electrician`)
 * JSON-LD `<script>` tag. Absent optional fields are omitted cleanly so crawlers
 * never see empty placeholders.
 */
export function localBusinessJsonLd(input: LocalBusinessInput): string {
  const data: Record<string, unknown> = { name: input.name };

  if (input.description !== undefined) data.description = input.description;
  if (input.url !== undefined) data.url = input.url;
  if (input.telephone !== undefined) data.telephone = input.telephone;
  if (input.email !== undefined) data.email = input.email;
  if (input.image !== undefined) data.image = input.image;
  if (input.priceRange !== undefined) data.priceRange = input.priceRange;

  if (input.address !== undefined) {
    const postal: Record<string, unknown> = {
      "@type": "PostalAddress",
      streetAddress: input.address.streetAddress,
      addressLocality: input.address.addressLocality,
      addressRegion: input.address.addressRegion,
      postalCode: input.address.postalCode,
    };
    if (input.address.addressCountry !== undefined) {
      postal.addressCountry = input.address.addressCountry;
    }
    data.address = postal;
  }

  if (input.geo !== undefined) {
    data.geo = {
      "@type": "GeoCoordinates",
      latitude: input.geo.latitude,
      longitude: input.geo.longitude,
    };
  }

  if (input.openingHours !== undefined && input.openingHours.length > 0) {
    data.openingHours = [...input.openingHours];
  }

  if (input.areaServed !== undefined && input.areaServed.length > 0) {
    data.areaServed = input.areaServed.map((area) => ({
      "@type": "AdministrativeArea",
      name: area,
    }));
  }

  if (input.sameAs !== undefined && input.sameAs.length > 0) {
    data.sameAs = [...input.sameAs];
  }

  if (input.services !== undefined && input.services.length > 0) {
    data.hasOfferCatalog = {
      "@type": "OfferCatalog",
      name: `${input.name} Services`,
      itemListElement: input.services.map((service) => {
        const itemOffered: Record<string, unknown> = {
          "@type": "Service",
          name: service.name,
        };
        if (service.description !== undefined) itemOffered.description = service.description;

        const offer: Record<string, unknown> = {
          "@type": "Offer",
          itemOffered,
        };
        if (service.price !== undefined) offer.price = service.price;
        if (service.priceCurrency !== undefined) offer.priceCurrency = service.priceCurrency;
        return offer;
      }),
    };
  }

  if (input.aggregateRating !== undefined) {
    data.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: input.aggregateRating.ratingValue,
      reviewCount: input.aggregateRating.reviewCount,
      bestRating: input.aggregateRating.bestRating ?? 5,
    };
  }

  return jsonLd(input.type ?? "LocalBusiness", data);
}

/** One question/answer pair for a schema.org `FAQPage` JSON-LD block. */
export interface FaqJsonLdItem {
  readonly question: string;
  readonly answer: string;
}

/** Render a schema.org `FAQPage` JSON-LD `<script>` tag. */
export function faqPageJsonLd(items: readonly FaqJsonLdItem[]): string {
  return jsonLd("FAQPage", {
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  });
}
