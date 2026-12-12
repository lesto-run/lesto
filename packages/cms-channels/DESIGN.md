# @lesto/cms-channels — design (PREVIEW)

The owner texts "change our Saturday hours to 9–2". The site Worker turns the words into a plan with the same
operations the MCP tools call (`readSite`, `changePlan`, `planStatus`, `undoLastChange`, `discardPlan`), and replies
with the plan summary and the review link. The owner approves on the review page with the pinned passkey. Nothing in
a chat approves anything.

## 1. Runtime: direct adapters in the site Worker, not Chat SDK

Measured on 2026-12-11 with `wrangler deploy --dry-run --minify`, wrangler 4.171.1, `nodejs_compat`:

| bundle | upload | gzip |
|---|---|---|
| `chat` + `chat-adapter-sendblue` + memory state | 342 KiB | 104 KiB |
| `chat` + Sendblue + `@chat-adapter/slack` + `@chat-adapter/discord` | 1,944 KiB | 566 KiB |

The three-adapter bundle is mostly `undici` (410 KiB), `discord.js` (389 KiB), `mime-db` (134 KiB) and `axios`
(85 KiB) (esbuild metafile). The site is already 2.4 MB, so this would almost double the Worker that every plan
uploads again.

Size is not the deciding fact. These facts are:
- **Discord:** the adapter receives ordinary messages only over the Gateway WebSocket, which needs a persistent
  connection ("HTTP Interactions … do not include regular messages", chat-sdk.dev/adapters/official/discord). A Worker
  request cannot hold that connection. Slash commands come over HTTP and need no Gateway.
- **State:** every `Chat` needs a `StateAdapter` with 17 methods (locks, queues, lists, subscriptions). The only
  backends are memory, Redis, Postgres, MySQL and a Durable Object. The site has D1 only, so we would write and own a
  D1 state adapter.
- **Settings:** the adapters read their credentials from `process.env` or fixed constructor config. Ours live in D1
  and change without a deploy, so each request would build a new `Chat`.
- **Verification:** `chat-adapter-sendblue` skips verification when no secret is set, and compares the secret with
  `!==` (`dist/index.js:106-109`).

So each adapter is written directly against its platform's webhook API with Web Crypto only: no dependencies. The
size delta is measured in the report. Chat SDK stays the right choice for a separate, Node-hosted bot.

## 2. The model: Workers AI in the owner's account (default)

- Default: the `AI` binding (`"ai": { "binding": "AI" }`), model `@cf/meta/llama-3.3-70b-instruct-fp8-fast` with
  JSON mode (`response_format: json_schema`). No key to create or store. The model is a D1 setting
  (`CHANNELS_MODEL`), so the owner can change it without a deploy.
- Cost: $0.293 per M input tokens and $2.253 per M output tokens; 10,000 free neurons a day
  (developers.cloudflare.com/workers-ai/platform/pricing). A message sends the site files plus a short prompt
  (about 3,000 tokens) and gets back at most one file rewrite (about 600 tokens): about **$0.0009 + $0.0014 ≈ $0.002**
  a message. The live run records the real token counts.
- Plan uploads keep only listed binding types (`KEPT_BINDING_TYPES` in `@lesto/cms`). The seam commit adds `ai` to the
  list; without it, the first approved plan drops the binding and the channel stops working.
- Option, not built: an owner API key (Anthropic) as a D1 setting through `@lesto/ai`. The `Assistant` interface is
  the seam for it.

## 3. Who may command the site: owner-started pairing, passkey first

1. The owner opens `<site>/channels/pair` and taps Face ID. This uses the pinned-passkey ceremony that OAuth consent
   uses (`consentOptions` / `verifyConsentPasskey` with a one-time handle this package mints), so an AI app grant and a
   chat identity are the same trust decision and carry the same passkey `generation`.
2. The page shows a one-time code (8 digits, 10 minutes, one live code at a time, burned after 50 tries from all
   senders). Each sender gets 3 pair tries a day (each answered), so one stranger cannot burn the owner's code, and a wrong or
   expired code gets the same reply.
3. The owner sends `pair 1234 5678` from the chat. The verified sender id becomes a paired identity: Sendblue
   `number`, Slack `team:user`, Signal account UUID, Discord user id.
4. A message from an unpaired identity changes nothing. It gets at most four replies a day: one "pair first" and up
   to three answers to `pair`. A new code from the passkey page gives every sender its tries back.
5. A passkey reset bumps the generation. A paired identity from an older generation is dropped on its next message.

Every inbound request is verified before parsing: the Signal bridge's HMAC with a 5-minute window; Slack `v0` HMAC-SHA256 over `v0:ts:body` with a 5-minute window;
Discord Ed25519 over `timestamp + body`; Sendblue's shared `sb-signing-secret` header (Sendblue documents no HMAC and
no timestamp), compared in constant time and refused when the setting is missing. Replays are dropped by message id
(`message_handle`, `event_id`, interaction id) in D1. Settings live in the site's D1 `settings` table, never in Worker
secrets.

## 4. Approval never moves into chat

The channel code gets a `SiteOperations` type with only the five operations plus `admitsGeneration`. It cannot
reach `approveAndPublish`. A reply of "yes" or "approve" gets the review link again. After the owner approves, the
wrapper sees the review page's publish result and sends a "live" notice to the chat that asked for the plan.

## 5. Signal: a bridge next to the owner's signal-cli

Signal has no official bot API, and Chat SDK's community Signal adapter needs a Node 24 process (its
`handleWebhook()` returns 501). `signal-cli daemon --http` offers a Server-Sent Events stream (`/api/v1/events`, which
resumes with `Last-Event-ID` over its last 1,000 events) and JSON-RPC (`/api/v1/rpc`), with no auth and no webhook
(signal-cli `HttpServerHandler.java`, `SseEventBuffer.java`).

So the owner registers a separate Signal number for the site, never their own (every message to it reaches the
site, and strangers get the pair-first reply from it), and runs `scripts/signal-bridge.ts` on the machine that runs
signal-cli on `127.0.0.1`. The bridge reads the local event
stream, posts each message to `<site>/channels/signal` signed with HMAC-SHA256 of `<unix seconds>.<body>` and the
`SIGNAL_BRIDGE_SECRET` setting (5-minute window), and sends the replies the site returns in the same response
through local JSON-RPC, retrying a failed post or send. It posts only the fields the site reads. The owner's machine
opens no port to the internet. On start it asks signal-cli to replay its buffer, so messages that arrived while the
bridge was down still arrive; the site drops repeats and any message older than half its 24-hour replay window. The cost is one
always-on process the owner runs, beside the Worker; the other channels need none. There is no "live" notice for
Signal, because the site cannot reach the bridge. Group messages are ignored.

## Adapters

| adapter | inbound | reply | "live" notice |
|---|---|---|---|
| Sendblue (SMS/iMessage) | webhook, shared secret | `POST api.sendblue.com/api/send-message` | yes |
| Slack | Events API `message.im`, signing secret | `chat.postMessage` with the bot token | yes |
| Signal | the bridge posts signal-cli events, HMAC with the bridge secret | in the response; the bridge sends it | no |
| Discord | slash command `/site` over HTTP interactions, Ed25519 | deferred reply, then edit `@original` | yes, when a bot token is set (DM) |

Sendblue, Slack and Discord acknowledge at once and do the model and upload work in `ctx.waitUntil`, because Slack and
Discord need an answer within 3 seconds. Signal answers in the response, which the bridge waits for.

Slack also works without this adapter: Slackbot connects to `<site>/mcp` as a custom MCP server, like any AI app
(checked live on 2026-12-11). The adapter stays as a second option, for a workspace without that feature.
