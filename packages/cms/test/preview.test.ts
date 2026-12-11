import assert from "node:assert/strict";
import { test } from "vitest";

import { previewGate, verifyPreviewToken } from "../src/site/preview-gate";
import { signedPreviewLink, signPreviewToken } from "../src/preview";

const SECRET = "preview-secret";
const SITE_HOST = "owner-site.example.workers.dev";
const VERSION = "0a1b2c3d-0000-4000-8000-000000000000";
const PREVIEW_URL = `https://0a1b2c3d-${SITE_HOST}`;
const NOW = 1_800_000_000_000;
const ENV = { SITE_HOST, PREVIEW_SECRET: SECRET, CF_VERSION_METADATA: { id: VERSION } };

function request(url: string, cookie?: string): Request {
  return new Request(url, cookie === undefined ? {} : { headers: { cookie } });
}

test("the control plane's token opens exactly its version, until it expires", async () => {
  const token = signPreviewToken(SECRET, VERSION, NOW + 60_000);
  assert.equal(await verifyPreviewToken(SECRET, VERSION, token, NOW), true);
  assert.equal(
    await verifyPreviewToken(SECRET, "ffffffff-0000-4000-8000-000000000000", token, NOW),
    false,
  );
  assert.equal(await verifyPreviewToken(SECRET, VERSION, token, NOW + 60_000), false);
  assert.equal(await verifyPreviewToken("another-secret", VERSION, token, NOW), false);
  assert.equal(
    await verifyPreviewToken(
      SECRET,
      VERSION,
      `${VERSION}.${NOW + 999_999}.${token.split(".")[2]}`,
      NOW,
    ),
    false,
  );
  assert.equal(await verifyPreviewToken("", VERSION, token, NOW), false);
});

test("a preview address without the review page's link is refused", async () => {
  const refused = await previewGate(request(`${PREVIEW_URL}/posts/a`), ENV, NOW);
  assert.equal(refused?.status, 403);
  const forged = await previewGate(
    request(`${PREVIEW_URL}/?preview=${VERSION}.${NOW + 60_000}.forged`),
    ENV,
    NOW,
  );
  assert.equal(forged?.status, 403);
});

test("the review page's link opens the preview, then a cookie keeps it open on that address", async () => {
  const link = signedPreviewLink(PREVIEW_URL, SECRET, VERSION, NOW);
  const opened = await previewGate(request(link), ENV, NOW);
  assert.equal(opened?.status, 302);
  assert.equal(opened?.headers.get("location"), "/");
  const cookie = (opened?.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  assert.match(opened?.headers.get("set-cookie") ?? "", /HttpOnly; Secure; SameSite=Lax/);
  assert.equal(await previewGate(request(`${PREVIEW_URL}/posts/a`, cookie), ENV, NOW), null);
});

test("a stale link still opens the preview while the browser holds a valid cookie", async () => {
  const cookie = `owner_preview=${signPreviewToken(SECRET, VERSION, NOW + 60_000)}`;
  const staleLink = `${PREVIEW_URL}/?preview=${signPreviewToken(SECRET, VERSION, NOW - 1)}`;
  assert.equal(await previewGate(request(staleLink, cookie), ENV, NOW), null);
  assert.equal((await previewGate(request(staleLink), ENV, NOW))?.status, 403);
});

test("a preview host written with a trailing dot or capitals is still gated", async () => {
  for (const host of [`0A1B2C3D-${SITE_HOST.toUpperCase()}`, `0a1b2c3d-${SITE_HOST}.`]) {
    assert.equal(
      (await previewGate(request(`https://${host}/posts/a`), ENV, NOW))?.status,
      403,
      host,
    );
  }
});

test("the live address is never gated", async () => {
  assert.equal(await previewGate(request(`https://${SITE_HOST}/posts/a`), ENV, NOW), null);
  assert.equal(
    await previewGate(request("https://www.owner-business.example/posts/a"), ENV, NOW),
    null,
  );
});
