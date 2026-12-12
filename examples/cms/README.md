# my-site

A website its owner changes by asking their own AI (Claude.ai or ChatGPT). The AI plans a change, the owner checks a
private preview on their phone, and nothing goes live until they tap Approve with their passkey (Face ID or Touch ID).

It is one Cloudflare Worker in your own Cloudflare account. It serves the site, and it is its own control plane:
it keeps its state in D1, connects AI apps with OAuth, and publishes each approved change as a new Worker version.
Built on `@lesto/cms` (PREVIEW).

## Before you start

- A Cloudflare account on **Workers Paid** ($5/month). The site uses about 18 ms of CPU per request at p90; the Free
  plan allows 10 ms.
- [Bun](https://bun.sh) 1.3 or later.
- A phone or laptop with a passkey (Face ID, Touch ID, Windows Hello or a security key).

## Install: five steps

1. Make the project:

   ```sh
   npm create lesto my-site -- --template cms
   cd my-site
   ```

2. Log in to Cloudflare:

   ```sh
   npx wrangler login
   ```

   Use a login that has exactly one Cloudflare account. Setup refuses a login that sees more than one.

3. Set up the site:

   ```sh
   bun run setup "Your Business Name"
   ```

   Setup creates a D1 database and a KV namespace, deploys the Worker, and puts a first version live. The site starts
   hidden from search engines (`noindex: true`). Setup also asks for one API token (see "The API token" below).
   It prints three things: the site address, a passkey setup link, and a recovery code. **Write the recovery code
   down.** It is shown once.

   If setup stops part way, run the same command again. It finishes what is left and never creates anything twice.
   It never overwrites a Worker, D1 database or KV namespace that it did not create.

4. Open the passkey setup link on the phone that will approve changes, and make your passkey.

5. In Claude.ai or ChatGPT, add a custom connector with the address `https://<your site>/mcp`. Sign in with your
   passkey when it asks. Then ask it to change your site.

## What the owner can change

- **Content, not design.** The owner's AI edits Markdown: `content/site/site.md` (name, tagline, SEO title and
  description, `noindex`, and the home page text: hours, prices, phone, address) and `content/posts/<name>.md` (title, summary, published date, body). The look of the site
  is code; a developer changes it and ships it with `bun run deploy`.
- **Every change waits for the owner.** The AI gets a review link, never a publish button. The owner opens the link,
  checks the private preview, and taps Approve. The AI can also plan an undo of the last change, which the owner
  approves the same way.

## The API token

The site needs one Cloudflare API token to publish the versions its owner approves. Setup prints a link that opens the
token form with the permission filled in:

1. Keep the **Workers Scripts** permission.
2. Under its resources choose **Specified Workers**, pick this site's Worker, and give it the **Editor** role.
3. Create the token and paste it into setup.

A token scoped like this can change only this one Worker. Setup checks the token: it must be active and able to read
this Worker's deployments (the first publish then proves it can deploy). If the token reaches every Worker in the
account, setup says so and refuses it, unless you run `bun run setup "Name" --account-wide-token` to accept an
account-wide token on purpose. If setup cannot tell the token's scope, it refuses the token.

The token lives in the site's D1 database, not in a Worker secret and not on your computer. The Worker that serves
the public site can read it. A bug in the site's code could therefore misuse it, and a per-Worker token keeps that to
this one Worker.

## Lost passkey

Open `https://<your site>/recover` and enter the recovery code. It removes every passkey, drops any change that waits
for approval, and disconnects every AI app. You get a new recovery code (the old one stops working) and a link to set
up a new passkey. Each network gets 5 tries per hour.

The recovery code is also the setup secret for the operator commands below.

## Operator commands

| Command | What it does |
|---|---|
| `bun run setup "Name"` | Creates and deploys the site (see above). |
| `SETUP_SECRET=<recovery code> bun run deploy` | Ships new code. It freezes approvals during the deploy and carries the live content into the new version. Never use a plain `wrangler deploy`. |
| `printf '%s' "$VALUE" \| bun run secret -- NAME` | Changes one setting in D1: `CF_API_TOKEN`, `SETUP_SECRET`, `PREVIEW_SECRET` or `PASSKEY_RESET_UNTIL`. It makes no Worker version, so it is safe while a change waits for approval. |

Settings live in D1, never in Worker secrets: a Worker secret change makes a new Worker version, and Cloudflare then
offers to publish a change that the owner did not approve.
