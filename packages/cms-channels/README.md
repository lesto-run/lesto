# @lesto/cms-channels (PREVIEW)

The owner of a `@lesto/cms` site changes it from a chat: SMS/iMessage (Sendblue), Slack, Signal, or Discord. A message
becomes a planned change through the same operations the MCP tools call. The chat gets the plan summary and the
review link. Approval stays on the review page, with the owner's passkey. Nothing typed in a chat publishes.

Slack also works with no adapter: add `<site>/mcp` to Slackbot as a custom MCP server, like any AI app.

Why it is built this way, with measurements: [DESIGN.md](./DESIGN.md).

## Turn it on

1. Use `src/channels/worker.ts` as the Worker entry, and add the Workers AI binding to `wrangler.jsonc`. The entry file
   is named `worker.ts` because the deploy command ships `dist/worker.js`:

   ```jsonc
   "main": "src/channels/worker.ts",
   "ai": { "binding": "AI" },
   ```

   Deploy with `bun scripts/deploy.ts` as usual.

2. Set the channel's credentials as D1 settings. This makes no Worker version, so it is safe while a plan waits:

   ```sh
   printf '%s' "$VALUE" | bun scripts/channel-setting.ts SENDBLUE_WEBHOOK_SECRET
   bun scripts/channel-setting.ts --list
   ```

   | channel | settings | webhook URL |
   |---|---|---|
   | Sendblue | `SENDBLUE_API_KEY_ID`, `SENDBLUE_API_SECRET`, `SENDBLUE_FROM_NUMBER`, `SENDBLUE_WEBHOOK_SECRET` | `<site>/channels/sendblue` (set the same secret on the webhook) |
   | Slack | `SLACK_BOT_TOKEN` (`chat:write`, `im:history`), `SLACK_SIGNING_SECRET` | `<site>/channels/slack` (Events API, `message.im`) |
   | Signal | `SIGNAL_BRIDGE_SECRET` (a random value you make), `SIGNAL_NUMBER` | none: register a **separate** Signal number for the site (never your own), run `signal-cli -a <site number> daemon --http 127.0.0.1:8080`, and next to it `SIGNAL_BRIDGE_SECRET=... bun scripts/signal-bridge.ts`. You message the site number from your own Signal. |
   | Discord | `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, optional `DISCORD_BOT_TOKEN` for the "live" notice | `<site>/channels/discord` (Interactions Endpoint URL); register a `/site` command with one string option `text` |

   `CHANNELS_MODEL` changes the Workers AI model (default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`).

3. The owner opens `<site>/channels/pair`, taps their passkey, and sends `pair 1234 5678` from the chat.

## What a chat can do

- Plan a change ("change our Saturday hours to 9 to 2"), plan an undo, drop its waiting plan, ask whether it is live,
  or ask what the site says.
- `unpair` disconnects the chat. The pairing page lists paired chats and disconnects them. A passkey reset
  disconnects every chat.
- Messages from a chat that is not paired change nothing. That sender gets at most four replies a day: one "not
  connected" and up to three answers to `pair`. A new code from the pairing page gives every chat its tries back.
