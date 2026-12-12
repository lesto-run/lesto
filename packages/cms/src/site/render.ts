// The site: renders the Markdown content bundled into this Worker version. No build step; a new version = new content.
import { previewGate, type PreviewEnv } from "./preview-gate";
import { safeMarkdown } from "./safe-markdown";

const markdown = safeMarkdown();

interface SiteContent {
  readonly site: Readonly<Record<string, string>>;
  readonly posts: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface Site {
  fetch(request: Request, gateEnv: PreviewEnv): Promise<Response>;
}

function escapeHtml(text: unknown): string {
  return String(text).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

export function createSite(contentText: string): Site {
  const content = JSON.parse(contentText) as SiteContent;
  const hiddenFromSearch = content.site.noindex === "true";
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy":
      "default-src 'none'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    ...(hiddenFromSearch ? { "x-robots-tag": "noindex, nofollow" } : {}),
  };

  function page(title: unknown, description: unknown, body: string): string {
    const robots = hiddenFromSearch ? `<meta name="robots" content="noindex, nofollow">` : "";
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${robots}<title>${escapeHtml(title)}</title><meta name="description" content="${escapeHtml(description)}"></head><body>${body}</body></html>`;
  }

  function home(): string {
    const posts = Object.entries(content.posts)
      .toSorted(([, a], [, b]) => String(b.published).localeCompare(String(a.published)))
      .map(
        ([slug, entry]) =>
          `<li><a href="/posts/${escapeHtml(slug)}">${escapeHtml(entry.title)}</a></li>`,
      )
      .join("");
    return page(
      content.site.seoTitle,
      content.site.seoDescription,
      `<h1>${escapeHtml(content.site.name)}</h1><p>${escapeHtml(content.site.tagline)}</p>${markdown.parse(content.site.body ?? "", { async: false })}<ul>${posts}</ul>`,
    );
  }

  function post(slug: string): string | null {
    if (!Object.hasOwn(content.posts, slug)) return null;
    const entry = content.posts[slug];
    if (entry === undefined) return null;
    return page(
      entry.seoTitle ?? entry.title,
      entry.summary,
      `<h1>${escapeHtml(entry.title)}</h1>${markdown.parse(entry.body ?? "", { async: false })}`,
    );
  }

  return {
    async fetch(request, gateEnv) {
      const gated = await previewGate(request, gateEnv, Date.now());
      if (gated !== null) return gated;
      const { pathname } = new URL(request.url);
      if (pathname === "/") return new Response(home(), { headers });
      const slug = pathname.match(/^\/posts\/([a-z0-9-]+)$/)?.[1];
      const html = slug === undefined ? null : post(slug);
      if (html === null)
        return new Response(page("Not found", content.site.seoDescription, "<h1>Not found</h1>"), {
          status: 404,
          headers,
        });
      return new Response(html, { headers });
    },
  };
}
