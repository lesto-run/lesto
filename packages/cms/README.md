# @lesto/cms (PREVIEW)

An agent-first CMS for site owners on one Cloudflare Worker. The owner changes their site by asking their own AI
(Claude.ai, ChatGPT). The AI plans a change over MCP, the change becomes a private preview version, and nothing goes
live until the owner taps Approve with a pinned passkey.

PREVIEW: not part of the supported v1 surface. Its API and its stored state can change between releases.

## Install a site: five steps

```sh
npm create lesto my-site -- --template cms
cd my-site
npx wrangler login
bun run setup "Your Business Name"
```

Then open the printed passkey link on your phone, and add `https://<your site>/mcp` to Claude.ai or ChatGPT as a
custom connector. [`examples/cms/README.md`](../../examples/cms/README.md) has every step, the API token and recovery.

## What it is, and what it is not

- **One Worker per site, in the owner's own Cloudflare account.** It serves the site (Markdown bundled into each
  immutable Worker version) and is its own control plane: state in D1 behind one fenced lease, OAuth for AI apps
  (`@cloudflare/workers-oauth-provider`), MCP tools `read_site`, `change_plan`, `plan_status`, `undo_last_change` and
  `discard_plan`, a review page with a private preview of the exact version, and a passkey Approve that deploys it.
- **Owners change content, not design.** The content model today is `content/site/site.md` (name, tagline, SEO
  title and description, `noindex`, and the home page text) and `content/posts/*.md` (title, summary, published date, body). The design is
  code that a developer changes and ships with `bun run deploy`.
- **Workers Paid is required.** Measured CPU time is 18 ms per request at p90; the Free plan allows 10 ms.
- **No hosted service.** Nothing runs outside the owner's account.

## Entry points

| Import | For |
|---|---|
| `@lesto/cms` | The Worker: `export default createCmsWorker({ contentText, selfModulesText })`, both imported as text modules. |
| `@lesto/cms/cli` | The operator commands a project runs with Bun: `setup`, `deploy`, `secretCommand`, with injected dependencies (`nodeDeps(root)`). |
| `@lesto/cms/ops` | What scripts need without `cloudflare:workers`: module names, setting names, `sha256Hex`, a software passkey authenticator for tests. |
| `@lesto/cms/bundle-stubs/*` | Stubs the Worker bundle aliases in place of `ajv`, `ajv-formats`, `zod/v3` and `zod-to-json-schema` (unused paths of the MCP SDK). |

## Security

See [SECURITY.md](./SECURITY.md) for the API token's scope, where each secret lives, and what a passkey reset does.
