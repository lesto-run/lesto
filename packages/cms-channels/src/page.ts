export const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const STYLE = `
body{font-family:system-ui,sans-serif;max-width:40rem;margin:0 auto;padding:1.25rem 1rem 3rem;line-height:1.5;color:#1b1b1b;background:#fafaf8}
h1{font-size:1.35rem} h2{font-size:1.05rem;margin-top:1.5rem}
button{width:100%;font-size:1.05rem;padding:.9rem;border-radius:.6rem;border:0;background:#1b1b1b;color:#fff;margin-top:1rem}
button.small{width:auto;font-size:.9rem;padding:.4rem .8rem;margin:0 0 0 .5rem;background:#8a1c1c}
button:disabled{opacity:.5} #status{margin-top:1rem;font-weight:600} .muted{color:#666;font-size:.9rem}
#code{font-size:2rem;font-weight:700;letter-spacing:.15em;text-align:center;margin:1rem 0}
li{margin:.4rem 0}
`;

// Every value from the server is placed with textContent: paired sender ids come from chat platforms.
const SCRIPT = `
async function postJson(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const json = await response.json();
  if (!response.ok) throw Object.assign(new Error(json.message ?? "refused"), { code: json.refused });
  return json;
}
function setStatus(text, state) {
  const node = document.getElementById("status");
  node.textContent = text;
  node.dataset.state = state;
}
function item(text) {
  const li = document.createElement("li");
  li.textContent = text;
  return li;
}
let manageToken = "";
function showPaired(paired) {
  const list = document.getElementById("paired");
  list.replaceChildren();
  if (paired.length === 0) list.append(item("No chats are connected."));
  for (const chat of paired) {
    const li = item(chat.channel + ": " + chat.sender);
    const button = document.createElement("button");
    button.className = "small";
    button.type = "button";
    button.textContent = "Disconnect";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const result = await postJson("/channels/api/unpair", { manageToken, channel: chat.channel, sender: chat.sender });
        showPaired(result.paired);
      } catch (error) {
        setStatus("Not disconnected: " + error.message, "refused");
        button.disabled = false;
      }
    });
    li.append(button);
    list.append(li);
  }
}
const pairButton = document.getElementById("pair");
pairButton.addEventListener("click", async () => {
  pairButton.disabled = true;
  setStatus("Waiting for your passkey…", "pending");
  try {
    const { handle, options } = await postJson("/channels/api/pair/options");
    const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
    const result = await postJson("/channels/api/pair/verify", { handle, response: credential.toJSON() });
    manageToken = result.manageToken;
    document.getElementById("code").textContent = result.code;
    const steps = document.getElementById("steps");
    steps.replaceChildren(...result.instructions.map(item));
    if (result.instructions.length === 0) steps.append(item("No chat channel is set up on this site yet."));
    showPaired(result.paired);
    document.getElementById("result").hidden = false;
    setStatus("This code works once, for 10 minutes.", "issued");
  } catch (error) {
    setStatus("No code: " + error.message, "refused");
    pairButton.disabled = false;
  }
});
`;

export function pairPage(): string {
  const body = `
<h1>Connect a chat to your site</h1>
<p>A connected chat can read your site and plan changes. It cannot approve them: every change still waits for your passkey on its review page.</p>
<button id="pair" type="button">Get a code with my passkey</button>
<p id="status" data-state="idle"></p>
<div id="result" hidden>
<p id="code"></p>
<ul id="steps"></ul>
<h2>Connected chats</h2>
<ul id="paired"></ul>
<p class="muted">A chat also disconnects when it sends "unpair", or when you reset your passkeys.</p>
</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Connect a chat</title><style>${STYLE}</style></head><body>${body}<script>${SCRIPT}</script></body></html>`;
}
