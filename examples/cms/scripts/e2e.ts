// End to end against the deployed one-Worker site and the real Cloudflare API:
// bootstrap → pin passkey → OAuth connect like an AI app → MCP plan → preview → refused approvals → Approve tap publishes → undo
// → a Worker secret change makes a new live version that planning adopts → a D1 setting changes while a plan waits
// → the recovery page and the freeze token → passkey reset → owner recovery with the recovery code.
// Usage: SETUP_SECRET=... E2E_WRANGLER_CONFIG=<wrangler.jsonc> bun scripts/e2e.ts <site-origin> <evidence.jsonl>
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

import { SoftAuthenticator } from "@lesto/cms/ops";

const [origin = "", evidencePath = ""] = process.argv.slice(2);
const setupSecret = process.env.SETUP_SECRET ?? "";
const rpId = new URL(origin).hostname;
const SLUG = "e2e-hosted-lesson";
const MARKER = `E2E-${Date.now()}`;
const results: { step: string; ok: boolean }[] = [];

function record(step: string, ok: boolean, details: Record<string, unknown> = {}): void {
  results.push({ step, ok });
  const line = { step, ok, ...details };
  appendFileSync(evidencePath, `${JSON.stringify(line)}\n`);
  console.log(`${ok ? "PASS" : "FAIL"} ${step} ${JSON.stringify(details)}`);
}

async function post(path: string, body: unknown, headers: Record<string, string> = { origin }): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

const admin = (path: string, body: unknown = {}) => post(path, body, { authorization: `Bearer ${setupSecret}` });

let mcpToken = "";
let rpcId = 0;
async function tool(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: Record<string, unknown> }> {
  rpcId += 1;
  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcpToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const payload = (await response.json()) as { result?: { content?: { text: string }[]; isError?: boolean }; error?: unknown };
  if (payload.result === undefined) throw new Error(`MCP ${name} failed: ${JSON.stringify(payload.error ?? payload)}`);
  return { isError: payload.result.isError === true, body: JSON.parse(payload.result.content?.[0]?.text ?? "{}") as Record<string, unknown> };
}

async function pageText(url: string): Promise<{ status: number; text: string }> {
  const response = await fetch(url, { headers: { "cache-control": "no-cache" } });
  return { status: response.status, text: await response.text() };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<number | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

async function approveWith(authenticator: SoftAuthenticator, planId: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const options = await post(`/api/plans/${planId}/approve/options`, {});
  const challenge = (options.json.options as { challenge: string }).challenge;
  return post(`/api/plans/${planId}/approve/verify`, { response: authenticator.assert({ challenge, origin, rpId }) });
}

const SITE_MD = "---\nname: Anaheim Heating and Air\ntagline: Furnace and AC repair in Anaheim\nseoTitle: Furnace and AC repair in Anaheim\nseoDescription: Same-day furnace and AC repair in Anaheim.\nnoindex: true\n---\n";
const WELCOME_MD = "---\ntitle: Welcome to our new website\nsummary: Why we built a new site.\npublished: 2026-12-01\n---\n\nWe built this site so you can see our hours and prices in one place.\n";
const LESSON_MD = `---\ntitle: Check your furnace filter\nsummary: A two-minute check before winter.\npublished: 2026-12-10\n---\n\nMarker ${MARKER}. Swap the filter every three months. [Call us](tel:+17145550100) or [not this](javascript:alert(1)).\n`;

const boot = await admin("/admin/bootstrap", { files: { "content/site/site.md": SITE_MD, "content/posts/welcome.md": WELCOME_MD } });
const alreadySetUp = boot.status === 403 && boot.json.refused === "ALREADY_SET_UP";
const productionUrl = alreadySetUp ? (process.env.PRODUCTION_URL ?? "") : String(boot.json.productionUrl ?? "");
record("bootstrap deploys the first version, or it was already done", boot.status === 200 || alreadySetUp, { status: boot.status, alreadySetUp, versionId: boot.json.versionId, productionUrl });
const homeMs = await waitFor(async () => (await pageText(productionUrl)).text.includes("Anaheim Heating and Air"));
record("production serves the bootstrap content", homeMs !== null, { ms: homeMs });
let home = { html: "", robots: null as string | null, csp: "" };
const homeSeoMs = await waitFor(async () => {
  const response = await fetch(productionUrl);
  home = { html: await response.text(), robots: response.headers.get("x-robots-tag"), csp: response.headers.get("content-security-policy") ?? "" };
  return home.html.includes('<meta name="description" content="Same-day furnace and AC repair in Anaheim.">') && home.robots === "noindex, nofollow";
});
record("the home page carries the SEO description, and this test site stays out of search", homeSeoMs !== null, { ms: homeSeoMs });
record(
  "site pages share the origin with the approve pages, so their CSP allows no script",
  home.csp.includes("default-src 'none'") && !home.csp.includes("script-src"),
  { csp: home.csp },
);

const again = await admin("/admin/bootstrap", { files: { "content/site/site.md": SITE_MD } });
record("a second bootstrap is refused", again.status === 403 && again.json.refused === "ALREADY_SET_UP", { status: again.status, refused: again.json.refused });

const setupUrl = String((await admin("/admin/setup-link")).json.setupUrl ?? "");
const setupToken = new URL(setupUrl).hash.slice(1);
const owner = new SoftAuthenticator();
const registration = await post("/api/setup/options", { token: setupToken });
const challenge = (registration.json.options as { challenge: string }).challenge;
const pinned = await post("/api/setup/verify", { token: setupToken, response: owner.register({ challenge, origin, rpId }), label: "e2e owner" });
record("the owner's first passkey is pinned through the setup link", pinned.status === 200, { status: pinned.status });
const reuse = await post("/api/setup/options", { token: setupToken });
record("the setup link works once", reuse.status === 403 && reuse.json.refused === "SETUP_TOKEN_INVALID", { status: reuse.status });

const REDIRECT_URI = "https://e2e-client.example.test/callback";
const unauthenticated = await fetch(`${origin}/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }),
});
const challengeHeader = unauthenticated.headers.get("www-authenticate") ?? "";
const resourceMetadataUrl = challengeHeader.match(/resource_metadata="([^"]+)"/)?.[1] ?? "";
record("MCP without a token is refused and points at the resource metadata", unauthenticated.status === 401 && resourceMetadataUrl !== "", { status: unauthenticated.status, resourceMetadataUrl });
const resourceMetadata = (await (await fetch(resourceMetadataUrl)).json()) as { resource: string; authorization_servers?: string[] };
const issuer = resourceMetadata.authorization_servers?.[0] ?? origin;
const serverMetadata = (await (await fetch(`${issuer}/.well-known/oauth-authorization-server`)).json()) as {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
};
record("the control plane publishes OAuth metadata", resourceMetadata.resource === `${origin}/mcp` && serverMetadata.registration_endpoint !== undefined, {
  resource: resourceMetadata.resource,
  endpoints: serverMetadata,
});
const oauthClient = (await (
  await fetch(serverMetadata.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "E2E AI app", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  })
).json()) as { client_id: string };
const verifier = randomBytes(32).toString("base64url");
const authorizeUrl = new URL(serverMetadata.authorization_endpoint);
for (const [name, value] of Object.entries({
  response_type: "code",
  client_id: oauthClient.client_id,
  redirect_uri: REDIRECT_URI,
  scope: "site",
  state: "e2e-state",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  code_challenge_method: "S256",
  resource: resourceMetadata.resource,
})) {
  authorizeUrl.searchParams.set(name, value);
}
async function openSignIn(url: URL): Promise<{ handle: string; cookie: string; html: string; frameOptions: string | null }> {
  const response = await fetch(url);
  const html = await response.text();
  return {
    handle: html.match(/data-consent-handle="([A-Za-z0-9_-]{43})"/)?.[1] ?? "",
    cookie: response.headers.getSetCookie().map((setCookie) => setCookie.split(";")[0]).join("; "),
    html,
    frameOptions: response.headers.get("x-frame-options"),
  };
}
async function answerSignIn(handle: string, cookie: string, authenticator: SoftAuthenticator): Promise<{ status: number; json: Record<string, unknown> }> {
  const options = await post(`/api/oauth/${handle}/options`, {});
  if (options.status !== 200) return options;
  const challenge = (options.json.options as { challenge: string }).challenge;
  const headers: Record<string, string> = cookie === "" ? { origin } : { origin, cookie };
  return post(`/api/oauth/${handle}/verify`, { response: authenticator.assert({ challenge, origin, rpId }) }, headers);
}
const signIn = await openSignIn(authorizeUrl);
const consentId = signIn.handle;
record("the sign-in page names the AI app and where it goes back to, and cannot be framed", consentId !== "" && signIn.cookie !== "" && signIn.frameOptions === "DENY" && signIn.html.includes("E2E AI app") && signIn.html.includes("e2e-client.example.test"));
async function signInWith(authenticator: SoftAuthenticator): Promise<{ status: number; json: Record<string, unknown> }> {
  return answerSignIn(consentId, signIn.cookie, authenticator);
}
const verifyWithoutOrigin = await post(`/api/oauth/${consentId}/verify`, { response: {} }, {});
record("a sign-in answer without the control plane's Origin is refused", verifyWithoutOrigin.status === 403 && verifyWithoutOrigin.json.refused === "ORIGIN_NOT_ALLOWED", { status: verifyWithoutOrigin.status });
const rogueSignIn = await signInWith(new SoftAuthenticator());
record("a passkey that is not pinned cannot connect an AI app", rogueSignIn.json.refused === "CREDENTIAL_NOT_PINNED", { status: rogueSignIn.status });
const signedIn = await signInWith(owner);
const callback = new URL(String(signedIn.json.redirectTo ?? "about:blank"));
const code = callback.searchParams.get("code") ?? "";
record("the owner's passkey sign-in sends the AI app back with a code", signedIn.status === 200 && callback.origin === "https://e2e-client.example.test" && code !== "" && callback.searchParams.get("state") === "e2e-state", { status: signedIn.status });
const tokenResponse = await fetch(serverMetadata.token_endpoint, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: oauthClient.client_id, code_verifier: verifier, resource: resourceMetadata.resource }),
});
const tokens = (await tokenResponse.json()) as { access_token?: string; refresh_token?: string };
mcpToken = tokens.access_token ?? "";
record("the AI app trades the code for an access token", tokenResponse.status === 200 && mcpToken !== "" && tokens.refresh_token !== undefined, { status: tokenResponse.status });
const replay = await signInWith(owner);
record("a sign-in request works once", replay.status === 400 && replay.json.refused === "CONSENT_UNKNOWN", { status: replay.status });
const elsewhere = await openSignIn(authorizeUrl);
const withoutCookie = await answerSignIn(elsewhere.handle, "", owner);
record("a sign-in finished without its browser cookie is refused", withoutCookie.status === 400 && withoutCookie.json.refused === "CONSENT_UNKNOWN", { status: withoutCookie.status });
const first = await openSignIn(authorizeUrl);
const second = await openSignIn(authorizeUrl);
const otherBrowser = await answerSignIn(second.handle, first.cookie, owner);
record("a sign-in finished with another sign-in's browser cookie is refused", otherBrowser.status === 400 && otherBrowser.json.refused === "CONSENT_UNKNOWN", { status: otherBrowser.status });

const started = Date.now();
const plan = await tool("change_plan", { changes: ["Add a lesson on checking the furnace filter"], files: { [`content/posts/${SLUG}.md`]: LESSON_MD } });
const planMs = Date.now() - started;
const planId = String(plan.body.planId ?? "");
record("change_plan over MCP returns a plan and a review link, never a bare preview address", !plan.isError && planId.length === 32 && plan.body.previewUrl === undefined && String(plan.body.reviewUrl).includes(planId), {
  planMs,
  planId,
  status: plan.body.status,
});
const review = await pageText(`${origin}/review/${planId}`);
const previewLink = (review.text.match(/id="preview-link" href="([^"]+)"/)?.[1] ?? "").replaceAll("&amp;", "&");
const previewUrl = previewLink === "" ? "" : new URL(previewLink).origin;
record("the review page offers Approve and a signed preview link", review.status === 200 && review.text.includes("Approve and publish") && previewLink.startsWith(`${previewUrl}/?preview=`), { previewUrl });

const bareMs = await waitFor(async () => {
  const bare = await pageText(`${previewUrl}/posts/${SLUG}`);
  return bare.status === 403 && bare.text.includes("This preview is private");
});
record("the bare preview address is private (403)", bareMs !== null, { msAfterPlan: bareMs });
const opened = await fetch(previewLink, { redirect: "manual" });
const previewCookie = (opened.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
record("the review page's preview link opens the preview and sets a cookie", opened.status === 302 && previewCookie.startsWith("owner_preview="), { status: opened.status });
const previewPage = async () => {
  const response = await fetch(`${previewUrl}/posts/${SLUG}`, { headers: { cookie: previewCookie } });
  return { status: response.status, text: await response.text() };
};
const previewMs = await waitFor(async () => (await previewPage()).text.includes(MARKER));
record("the preview serves the change to the owner", previewMs !== null, { msAfterPlan: previewMs });
const previewHtml = (await previewPage()).text;
record("the preview drops the script link and keeps the phone link", !previewHtml.includes("javascript:") && previewHtml.includes('href="tel:+17145550100"'));
const realToken = previewCookie.slice("owner_preview=".length);
const forgedToken = realToken.slice(0, -1) + (realToken.endsWith("A") ? "B" : "A");
const forgedCookie = await fetch(`${previewUrl}/posts/${SLUG}`, { headers: { cookie: `owner_preview=${forgedToken}` } });
record("a forged preview cookie is refused", forgedCookie.status === 403, { status: forgedCookie.status });
record("production does not serve the change before approval", (await pageText(`${productionUrl}/posts/${SLUG}`)).status === 404);
const controlOnPreview = [];
for (const path of ["/.well-known/oauth-authorization-server", `/review/${planId}`, "/setup", "/mcp"]) {
  const response = await fetch(`${previewUrl}${path}`, { headers: { cookie: previewCookie } });
  controlOnPreview.push({ path, status: response.status, type: response.headers.get("content-type") });
}
const adminOnPreview = await fetch(`${previewUrl}/admin/setup-link`, {
  method: "POST",
  headers: { cookie: previewCookie, authorization: `Bearer ${setupSecret}`, "content-type": "application/json" },
  body: "{}",
});
controlOnPreview.push({ path: "POST /admin/setup-link", status: adminOnPreview.status, type: adminOnPreview.headers.get("content-type") });
record(
  "the preview host serves only the site: control routes there are the site's 404 page",
  controlOnPreview.every((probe) => probe.status === 404 && String(probe.type).startsWith("text/html")),
  { controlOnPreview },
);

const rogue = await approveWith(new SoftAuthenticator(), planId);
record("a passkey that is not pinned cannot approve", rogue.json.refused === "CREDENTIAL_NOT_PINNED", { status: rogue.status, refused: rogue.json.refused });
const noOrigin = await post(`/api/plans/${planId}/approve/options`, {}, {});
record("an approval request without the control plane's Origin is refused", noOrigin.status === 403, { status: noOrigin.status });
const noToken = await fetch(`${origin}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
record("MCP without the token is refused", noToken.status === 401, { status: noToken.status });
const noSecret = await post("/admin/setup-link", {}, {});
record("admin without the setup secret is refused", noSecret.status === 401, { status: noSecret.status });
record("production still does not serve the change", (await pageText(`${productionUrl}/posts/${SLUG}`)).status === 404);

const approveStarted = Date.now();
const approved = await approveWith(owner, planId);
const approveMs = Date.now() - approveStarted;
record("the owner's Approve tap publishes", approved.status === 200 && approved.json.status === "published", { status: approved.status, planStatus: approved.json.status, approveMs, publishError: approved.json.publishError });
const liveMs = await waitFor(async () => (await pageText(`${productionUrl}/posts/${SLUG}`)).text.includes(MARKER));
record("production serves the change after the tap", liveMs !== null, { msAfterTap: liveMs });
const status = await tool("plan_status", { planId });
record("plan_status tells the AI it is live", status.body.status === "published", { status: status.body.status });

const undo = await tool("undo_last_change", {});
const undoId = String(undo.body.planId ?? "");
record("undo_last_change plans an undo with a preview", !undo.isError && undo.body.kind === "undo", { undoId, files: undo.body.files });
const undoApproved = await approveWith(owner, undoId);
record("approving the undo publishes it", undoApproved.json.status === "published", { planStatus: undoApproved.json.status });
const goneMs = await waitFor(async () => (await pageText(`${productionUrl}/posts/${SLUG}`)).status === 404);
record("production no longer serves the change after undo", goneMs !== null, { msAfterTap: goneMs });

const wranglerConfig = process.env.E2E_WRANGLER_CONFIG;
if (wranglerConfig !== undefined) {
  execFileSync("npx", ["wrangler", "secret", "put", "E2E_ADOPT_PROBE", "--config", wranglerConfig], { input: MARKER, stdio: ["pipe", "ignore", "inherit"] });
  const ADOPT_SLUG = "after-secret-change";
  const ADOPT_MD = LESSON_MD.replace("Check your furnace filter", "Lesson after a secret change");
  let adoptPlan: { isError: boolean; body: Record<string, unknown> } = { isError: true, body: {} };
  const adoptMs = await waitFor(async () => {
    adoptPlan = await tool("change_plan", { changes: ["Add a lesson after a secret change"], files: { [`content/posts/${ADOPT_SLUG}.md`]: ADOPT_MD } });
    return !adoptPlan.isError;
  }, 60_000);
  record("after a secret change makes a new live version, the AI can still plan (the version is adopted)", adoptMs !== null, {
    msAfterSecretChange: adoptMs,
    lastRefusal: adoptPlan.isError ? adoptPlan.body.refused : null,
  });
  const adoptApproved = await approveWith(owner, String(adoptPlan.body.planId ?? ""));
  const adoptLiveMs = await waitFor(async () => (await pageText(`${productionUrl}/posts/${ADOPT_SLUG}`)).text.includes(MARKER));
  record("a plan made after the secret change publishes on the Approve tap", adoptApproved.json.status === "published" && adoptLiveMs !== null, {
    planStatus: adoptApproved.json.status,
    publishError: adoptApproved.json.publishError,
  });
  const adoptUndo = await tool("undo_last_change", {});
  const adoptUndoApproved = await approveWith(owner, String(adoptUndo.body.planId ?? ""));
  const adoptGoneMs = await waitFor(async () => (await pageText(`${productionUrl}/posts/${ADOPT_SLUG}`)).status === 404);
  record("undo after the adopted version removes only that last lesson", adoptUndoApproved.json.status === "published" && adoptGoneMs !== null, {
    files: adoptUndo.body.files,
  });

  const WAITING_SLUG = "waiting-during-rotation";
  const liveVersion = async () => {
    let versionId: unknown;
    await waitFor(async () => {
      const answer = await admin("/admin/live-content");
      versionId = answer.json.versionId;
      return answer.status === 200;
    });
    return versionId;
  };
  const liveBefore = await liveVersion();
  await tool("change_plan", {
    changes: ["Add a lesson that waits while the reset window is set"],
    files: { [`content/posts/${WAITING_SLUG}.md`]: LESSON_MD.replace("Check your furnace filter", "Waiting lesson") },
  });
  let rotated = true;
  try {
    const resetUntil = new Date(Date.now() + 55 * 60_000).toISOString();
    execFileSync("bun", ["scripts/secret.ts", "PASSKEY_RESET_UNTIL"], { input: resetUntil, stdio: ["pipe", "ignore", "inherit"] });
  } catch {
    rotated = false;
  }
  const liveAfter = await liveVersion();
  const waitingIsLive = (await pageText(`${productionUrl}/posts/${WAITING_SLUG}`)).status !== 404;
  record("setting PASSKEY_RESET_UNTIL while a plan waits makes no Worker version and does not put the plan live", rotated && liveBefore === liveAfter && !waitingIsLive, {
    rotated,
    liveBefore,
    liveAfter,
    waitingIsLive,
  });
}

const recoverPage = await pageText(`${origin}/recover`);
record("the recovery page loads on the site origin", recoverPage.status === 200 && recoverPage.text.includes("Recovery code"), { status: recoverPage.status });
const wrongRecovery = await post("/api/recover", { code: "not-the-recovery-code" });
record("a wrong recovery code is refused", wrongRecovery.status === 403 && wrongRecovery.json.refused === "RECOVERY_CODE_INVALID", { status: wrongRecovery.status, refused: wrongRecovery.json.refused });
const recoveryWithoutOrigin = await post("/api/recover", { code: setupSecret }, {});
record("a recovery request without the site's Origin is refused", recoveryWithoutOrigin.status === 403 && recoveryWithoutOrigin.json.refused === "ORIGIN_NOT_ALLOWED", { status: recoveryWithoutOrigin.status });

const freeze = await admin("/admin/code-deploy/begin");
const secondFreeze = await admin("/admin/code-deploy/begin");
record("a code deploy cannot begin while another holds the freeze", freeze.status === 200 && secondFreeze.status === 503 && secondFreeze.json.refused === "BUSY", { first: freeze.status, second: secondFreeze.status });
const wrongEnd = await admin("/admin/code-deploy/end", { freezeToken: "not-the-token" });
const rightEnd = await admin("/admin/code-deploy/end", { freezeToken: freeze.json.freezeToken });
record("only the token that began a freeze ends it", wrongEnd.status === 403 && wrongEnd.json.refused === "FREEZE_TOKEN_INVALID" && rightEnd.status === 200, { wrong: wrongEnd.status, right: rightEnd.status });

if (process.env.E2E_RESET === "1") {
  const reset = await admin("/admin/passkeys/reset");
  // KV list is eventually consistent, so revokedAppGrants can miss grants made minutes ago; the generation check below is what disconnects them.
  const waitingPlansDiscarded = wranglerConfig === undefined ? 0 : 1;
  record("a passkey reset (window set in D1) succeeds and discards the waiting plan", reset.status === 200 && reset.json.discardedPlans === waitingPlansDiscarded, reset.json);
  const afterReset = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcpToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" }),
  });
  record("the AI app's old token stops working after the reset", afterReset.status === 401, { status: afterReset.status });
  const revokeAgain = await admin("/admin/apps/revoke");
  record("disconnecting AI apps can be retried on its own", revokeAgain.status === 200, revokeAgain.json);

  const newPhone = new SoftAuthenticator();
  const newSetupToken = new URL(String((await admin("/admin/setup-link")).json.setupUrl ?? "")).hash.slice(1);
  const newRegistration = await post("/api/setup/options", { token: newSetupToken });
  const newChallenge = (newRegistration.json.options as { challenge: string }).challenge;
  await post("/api/setup/verify", { token: newSetupToken, response: newPhone.register({ challenge: newChallenge, origin, rpId }), label: "new phone" });
  const newToken = await connectAgain(newPhone);
  const afterReconnect = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${newToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 100, method: "tools/list" }),
  });
  record("after the reset, a connection made with the new passkey works (its grant carries the new generation)", afterReconnect.status === 200, { status: afterReconnect.status });

  const recovered = await post("/api/recover", { code: setupSecret });
  const newRecoveryCode = String(recovered.json.recoveryCode ?? "");
  record("the recovery code alone resets the passkeys and returns a new code and a setup link", recovered.status === 200 && newRecoveryCode.length > 20 && String(recovered.json.setupUrl).startsWith(`${origin}/setup#`), {
    status: recovered.status,
    removed: recovered.json.removed,
  });
  const afterRecovery = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${newToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 101, method: "tools/list" }),
  });
  record("the AI app's token stops working after a recovery", afterRecovery.status === 401, { status: afterRecovery.status });
  const oldCodeAdmin = await admin("/admin/live-content");
  const newCodeAdmin = await post("/admin/live-content", {}, { authorization: `Bearer ${newRecoveryCode}` });
  record("the old recovery code stops working and the new one opens admin", oldCodeAdmin.status === 401 && newCodeAdmin.status === 200, { old: oldCodeAdmin.status, new: newCodeAdmin.status });
  execFileSync("bun", ["scripts/secret.ts", "SETUP_SECRET"], { input: setupSecret, env: { ...process.env, WRANGLER_CONFIG: wranglerConfig ?? "" }, stdio: ["pipe", "ignore", "inherit"] });
  record("the operator can set the recovery code back without a Worker version", (await admin("/admin/live-content")).status === 200);
}

async function connectAgain(authenticator: SoftAuthenticator): Promise<string> {
  const freshVerifier = randomBytes(32).toString("base64url");
  const url = new URL(serverMetadata.authorization_endpoint);
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: oauthClient.client_id,
    redirect_uri: REDIRECT_URI,
    scope: "site",
    state: "again",
    code_challenge: createHash("sha256").update(freshVerifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: resourceMetadata.resource,
  })) {
    url.searchParams.set(name, value);
  }
  const opened = await openSignIn(url);
  const verified = await answerSignIn(opened.handle, opened.cookie, authenticator);
  const code = new URL(String(verified.json.redirectTo ?? "about:blank")).searchParams.get("code") ?? "";
  const exchanged = await fetch(serverMetadata.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: oauthClient.client_id, code_verifier: freshVerifier, resource: resourceMetadata.resource }),
  });
  return ((await exchanged.json()) as { access_token?: string }).access_token ?? "";
}
const revokeWithoutSecret = await post("/admin/apps/revoke", {}, {});
record("disconnecting AI apps needs the setup secret", revokeWithoutSecret.status === 401, { status: revokeWithoutSecret.status });

const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
