import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

import type { FileEdit, PlanView } from "./core";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const STYLE = `
body{font-family:system-ui,sans-serif;max-width:40rem;margin:0 auto;padding:1.25rem 1rem 3rem;line-height:1.5;color:#1b1b1b;background:#fafaf8}
h1{font-size:1.35rem} h2{font-size:1.05rem;margin-top:1.5rem} pre{background:#f0efe9;padding:.75rem;overflow-x:auto;font-size:.8rem;white-space:pre-wrap}
a.preview{display:block;text-align:center;padding:.8rem;border:2px solid #1b1b1b;border-radius:.6rem;color:#1b1b1b;font-weight:600;text-decoration:none}
button{width:100%;font-size:1.05rem;padding:.9rem;border-radius:.6rem;border:0;background:#1b1b1b;color:#fff;margin-top:1rem}
button:disabled{opacity:.5} #status{margin-top:1rem;font-weight:600} details{margin:.5rem 0} .muted{color:#666;font-size:.9rem}
`;

const WEBAUTHN_HELPERS = `
async function postJson(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const json = await response.json();
  if (!response.ok) throw Object.assign(new Error(json.message ?? "refused"), { code: json.refused, status: response.status });
  return json;
}
async function assertWith(options) {
  const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
  return credential.toJSON();
}
async function registerWith(options) {
  const credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) });
  return credential.toJSON();
}
function setStatus(text, state) {
  const node = document.getElementById("status");
  node.textContent = text;
  node.dataset.state = state;
}
`;

function page(title: string, body: string, script: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}<script>${WEBAUTHN_HELPERS}${script}</script></body></html>`;
}

function fileEditHtml(edit: FileEdit): string {
  const before =
    edit.before === null ? "" : `<p class="muted">Before</p><pre>${escapeHtml(edit.before)}</pre>`;
  const after =
    edit.after === null
      ? "<p>This page is removed.</p>"
      : `<p class="muted">After</p><pre>${escapeHtml(edit.after)}</pre>`;
  return `<details><summary>${escapeHtml(edit.change)}: ${escapeHtml(edit.path)}</summary>${before}${after}</details>`;
}

function statusLine(view: PlanView): string {
  switch (view.status) {
    case "planned":
      return "";
    case "publishing":
      return `Approved. Publishing did not finish yet.${view.publishError === undefined ? "" : ` (${escapeHtml(view.publishError)})`}`;
    case "published":
      return "This change is live.";
    case "discarded":
      return "This plan was dropped. Your site did not change.";
  }
}

export function reviewPage(
  view: PlanView,
  edits: readonly FileEdit[],
  previewLink: string,
): string {
  const isUndo = view.kind === "undo";
  const changes = view.changes.map((change) => `<li>${escapeHtml(change)}</li>`).join("");
  const body = `
<h1>${isUndo ? "Undo the last change?" : "Your AI wants to change your site"}</h1>
<ul>${changes}</ul>
<a class="preview" id="preview-link" href="${escapeHtml(previewLink)}" target="_blank" rel="noopener">See the preview</a>
<p class="muted">The preview is the exact version that goes live when you approve. It cannot change after you look at it. The link opens it for 30 minutes; keep it private.</p>
${view.status === "planned" ? `<button id="approve" type="button">${isUndo ? "Approve undo" : "Approve and publish"}</button>` : ""}
${view.status === "publishing" ? `<button id="retry" type="button">Try publishing again</button>` : ""}
<p id="status" data-state="${escapeHtml(view.status)}">${statusLine(view)}</p>
<h2>Exact text</h2>
${edits.map(fileEditHtml).join("")}
<p class="muted">Live site: <a href="${escapeHtml(view.productionUrl ?? "")}" target="_blank" rel="noopener">${escapeHtml(view.productionUrl ?? "")}</a></p>`;
  const script = `
const planPath = "/api/plans/${view.planId}";
function showResult(result) {
  if (result.status === "published") { setStatus("Live now.", "published"); return; }
  location.reload();
}
function showError(error, prefix, button) {
  if (error.code === undefined) { setStatus("Connection lost. Checking…", "pending"); location.reload(); return; }
  setStatus(prefix + error.message, "refused");
  button.disabled = false;
}
const approveButton = document.getElementById("approve");
if (approveButton) approveButton.addEventListener("click", async () => {
  approveButton.disabled = true;
  setStatus("Waiting for your passkey…", "pending");
  try {
    const { options } = await postJson(planPath + "/approve/options");
    const response = await assertWith(options);
    setStatus("Publishing…", "pending");
    const result = await postJson(planPath + "/approve/verify", { response });
    approveButton.remove();
    showResult(result);
  } catch (error) {
    showError(error, "Not approved: ", approveButton);
  }
});
const retryButton = document.getElementById("retry");
if (retryButton) retryButton.addEventListener("click", async () => {
  retryButton.disabled = true;
  try {
    showResult(await postJson(planPath + "/publish/retry"));
  } catch (error) {
    showError(error, "Not published: ", retryButton);
  }
});`;
  return page(isUndo ? "Undo the last change" : "Review a change", body, script);
}

export function consentPage(input: ConsentDescription & { handle: string }): string {
  const address = input.clientDomain ?? input.redirectHost;
  const who =
    input.clientDomain === undefined
      ? `It calls itself “${escapeHtml(input.clientName)}”. Only continue if you started connecting from <strong>${escapeHtml(input.redirectHost)}</strong> just now.`
      : `Its address is verified: <strong>${escapeHtml(input.clientDomain)}</strong>. After you sign in, you go back to ${escapeHtml(input.redirectHost)}.`;
  const loopbackWarning = input.redirectIsLoopback
    ? "<p><strong>This app runs on this computer. Any program on it could receive the sign-in.</strong></p>"
    : "";
  const body = `
<h1>Let the AI app at ${escapeHtml(address)} work on your site?</h1>
<p>${who} If you do not know that address, close this page.</p>
${loopbackWarning}
<p class="muted">It can read your site, plan changes, and drop a plan you have not approved yet. Nothing goes live until you tap Approve on a change with your passkey.</p>
<button id="allow" type="button" data-consent-handle="${escapeHtml(input.handle)}">Sign in with my passkey</button>
<p id="status" data-state="idle"></p>`;
  const script = `
const consentPath = "/api/oauth/${input.handle}";
const allowButton = document.getElementById("allow");
allowButton.addEventListener("click", async () => {
  allowButton.disabled = true;
  setStatus("Waiting for your passkey…", "pending");
  try {
    const { options } = await postJson(consentPath + "/options");
    const response = await assertWith(options);
    const { redirectTo } = await postJson(consentPath + "/verify", { response });
    setStatus("Signed in. Going back…", "approved");
    location.href = redirectTo;
  } catch (error) {
    setStatus("Not signed in: " + error.message, "refused");
    allowButton.disabled = false;
  }
});`;
  return page("Connect your AI", body, script);
}

export function errorPage(title: string, message: string): string {
  return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`, "");
}

export function setupPage(): string {
  const body = `
<h1>Set up your passkey</h1>
<p>This passkey is the only key that can approve changes to your site. Use the phone you will approve changes with.</p>
<label>Name for this passkey <input id="label" value="owner phone"></label>
<button id="pin" type="button">Make my passkey</button>
<p id="status" data-state="idle"></p>`;
  const script = `
const token = location.hash.slice(1);
document.getElementById("pin").addEventListener("click", async () => {
  setStatus("Waiting for your passkey…", "pending");
  try {
    const { options } = await postJson("/api/setup/options", { token });
    const response = await registerWith(options);
    const result = await postJson("/api/setup/verify", { token, response, label: document.getElementById("label").value });
    history.replaceState(null, "", location.pathname);
    setStatus("Done. Your passkey is set up.", "pinned");
    document.body.dataset.pinned = result.pinned;
  } catch (error) {
    setStatus("Not set up: " + error.message, "refused");
  }
});`;
  return page("Set up your passkey", body, script);
}

export function addPasskeyPage(): string {
  const body = `
<h1>Add another passkey</h1>
<p>First confirm with the passkey you already have. Then make the new one on this device.</p>
<label>Name for the new passkey <input id="label" value="owner laptop"></label>
<button id="add" type="button">Confirm and add</button>
<p id="status" data-state="idle"></p>`;
  const script = `
document.getElementById("add").addEventListener("click", async () => {
  setStatus("Confirm with your passkey…", "pending");
  try {
    const assert = await postJson("/api/passkeys/add/assert/options");
    const assertion = await assertWith(assert.options);
    const { grantId } = await postJson("/api/passkeys/add/assert/verify", { response: assertion });
    const register = await postJson("/api/passkeys/add/register/options", { grantId });
    const response = await registerWith(register.options);
    await postJson("/api/passkeys/add/register/verify", { grantId, response, label: document.getElementById("label").value });
    setStatus("Added.", "pinned");
  } catch (error) {
    setStatus("Not added: " + error.message, "refused");
  }
});`;
  return page("Add another passkey", body, script);
}

export function recoverPage(): string {
  const body = `
<h1>Lost your passkey?</h1>
<p>Enter the recovery code you got when the site was set up. This removes every passkey, drops any change that waits for approval, and disconnects every AI app. Then you set up a new passkey.</p>
<label>Recovery code <input id="code" autocomplete="off" spellcheck="false"></label>
<button id="recover" type="button">Reset my passkeys</button>
<p id="status" data-state="idle"></p>
<div id="next" hidden>
<h2>Write down your new recovery code</h2>
<p>The old code no longer works. Keep this one somewhere safe; this page shows it only once.</p>
<pre id="new-code"></pre>
<a class="preview" id="setup-link" target="_blank" rel="noopener">Set up your new passkey (opens a new tab)</a>
<p class="muted">Then connect your AI app again: it was disconnected.</p>
</div>`;
  const script = `
document.getElementById("recover").addEventListener("click", async () => {
  const button = document.getElementById("recover");
  button.disabled = true;
  setStatus("Checking the code…", "pending");
  try {
    const result = await postJson("/api/recover", { code: document.getElementById("code").value });
    document.getElementById("code").value = "";
    document.getElementById("new-code").textContent = result.recoveryCode;
    document.getElementById("setup-link").href = result.setupUrl;
    document.getElementById("next").hidden = false;
    setStatus("Your passkeys were reset.", "reset");
  } catch (error) {
    button.disabled = false;
    setStatus("Not reset: " + error.message, "refused");
  }
});`;
  return page("Recover your site", body, script);
}
