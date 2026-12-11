# @lesto/cms security notes

Report a vulnerability the way the repository's [SECURITY.md](../../SECURITY.md) says. These notes say what the
package protects, and where its limits are.

## What needs the owner's passkey

- Every change to what visitors see: a plan goes live only when the owner answers a WebAuthn challenge bound to that
  plan and that exact Worker version, with a passkey pinned to the site (user verification required).
- Connecting an AI app: the OAuth consent page signs in with a pinned passkey.
- Adding a passkey: a fresh answer from a passkey that is already pinned.

The AI never receives an approval token. It gets a review link and can only plan, read, undo (as a plan) and discard.

## The Cloudflare API token

The site Worker holds one API token in its D1 database to upload and deploy its own versions.

- **Scope it to this one Worker.** Cloudflare account-owned tokens can be limited to "Specified Workers" with the
  Editor role (Cloudflare changelog, 2026-09-15). `bun run setup` asks for such a token, checks that it can read
  this Worker's deployments, and refuses a token that reaches every Worker in the account unless the developer passes
  `--account-wide-token`. The scope check asks about a Worker that does not exist: a per-Worker token gets 403, an
  account-wide one gets 404 (measured 2026-12-11). Any other answer refuses the token.
- **The public site's isolate can read it.** The Worker that renders public pages is the same Worker that holds the
  token. A bug in the site's code that let a visitor run code or read D1 would expose it. With a per-Worker token,
  that exposure is this Worker only; with an account-wide token, it is every Worker in the account.
- **Rotate it** with `printf '%s' "$TOKEN" | bun run secret -- CF_API_TOKEN`. That makes no Worker version.

## Where each secret lives

| Secret | Where | Notes |
|---|---|---|
| `CF_API_TOKEN` | D1 `settings` | Read by the Worker for every plan and approval. |
| Recovery code (`SETUP_SECRET`) | D1 `settings`, as SHA-256 only | Opens `/admin/*` for the operator and `/recover` for the owner. Each owner recovery replaces it. |
| `PREVIEW_SECRET` | D1 `settings` | Signs 30-minute preview links; rotating it closes open preview links. |
| Passkeys, plans, releases | D1 `kv` | Written only under the fenced lease. |
| OAuth grants | KV `OAUTH_KV` | Each grant carries the passkey generation; a reset makes older grants invalid at once. |

No secret is a Worker secret: a Worker secret change makes a new version, and Cloudflare then offers to publish a plan
the owner did not approve.

## Lost passkey

`/recover` takes the recovery code alone. It removes every passkey, drops waiting plans, disconnects every AI app
(the generation counter), issues a new passkey setup link, and replaces the recovery code with a new one shown once.
Attempts are limited to 5 per hour per client network (an IPv4 address, or an IPv6 /64), so guesses from other
networks cannot use up the owner's attempts. The code is 32 random bytes, so guessing it is not practical.

The operator route `/admin/passkeys/reset` also exists. It needs the recovery code as a bearer token and a
`PASSKEY_RESET_UNTIL` setting less than one hour in the future, and each window works once.

## AI app sign-in challenges

The sign-in page's passkey challenge needs no login, so challenges are budgeted per client network (5 each, 200 in all). A flood from one network evicts only its own challenges; an owner's challenge is evicted only by more than 200 requests from distinct networks inside its 2-minute life.
