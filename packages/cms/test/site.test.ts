import assert from "node:assert/strict";
import { test } from "vitest";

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
