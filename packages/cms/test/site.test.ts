import assert from "node:assert/strict";
import { test } from "vitest";

import { siteContent } from "../src/content";
import { createSite } from "../src/site/render";
import { safeMarkdown } from "../src/site/safe-markdown";

const markdown = safeMarkdown();

test("owner Markdown drops raw HTML", () => {
  const html = markdown.parse(
    'Hello <script>alert("x")</script><img src=x onerror="alert(1)">',
  ) as string;
  assert.doesNotMatch(html, /<script|onerror/);
});

test("owner Markdown neutralises script links and images", () => {
  for (const href of [
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:x",
    "&#106;avascript:alert(1)",
  ]) {
    const html = markdown.parse(`[call us](${href}) ![logo](${href})`) as string;
    assert.match(html, /<a href="#">call us<\/a>/, href);
    assert.match(html, /<img src="#" alt="logo">/, href);
  }
});

test("owner Markdown keeps web, mail, phone and same-site links", () => {
  for (const href of [
    "https://example.com/a?b=1",
    "http://example.com",
    "mailto:shop@example.com",
    "tel:+17145550100",
    "/posts/welcome",
    "#hours",
  ]) {
    const html = markdown.parse(`[x](${href})`) as string;
    assert.ok(html.includes(`href="${href.replaceAll("&", "&amp;")}"`), `${href} → ${html}`);
  }
});

const HOURS_SITE =
  "---\nname: Anaheim Heating\ntagline: Furnace and AC repair\nseoTitle: Furnace repair\nseoDescription: Same-day repair.\n---\n\n**Saturday:** 9 to 2. Call [714-555-0100](tel:+17145550100). <script>alert(1)</script>\n";

test("the text after site.md's field block is the home page text, as safe Markdown", async () => {
  const content = siteContent({ "content/site/site.md": HOURS_SITE });
  assert.match(content.site.body ?? "", /Saturday/);
  const home = await createSite(JSON.stringify(content)).fetch(
    new Request("https://site.example.workers.dev/"),
    {
      SITE_HOST: "site.example.workers.dev",
      PREVIEW_SECRET: "",
      CF_VERSION_METADATA: { id: "v" },
    },
  );
  const html = await home.text();
  assert.match(html, /<strong>Saturday:<\/strong> 9 to 2/);
  assert.match(html, /href="tel:\+17145550100"/);
  assert.doesNotMatch(html, /<script/);
});

test("a post slug that names an Object.prototype key is not found", async () => {
  const content = siteContent({ "content/site/site.md": HOURS_SITE });
  const response = await createSite(JSON.stringify(content)).fetch(
    new Request("https://site.example.workers.dev/posts/constructor"),
    {
      SITE_HOST: "site.example.workers.dev",
      PREVIEW_SECRET: "",
      CF_VERSION_METADATA: { id: "v" },
    },
  );
  assert.equal(response.status, 404);
});
