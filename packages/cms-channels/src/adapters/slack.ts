import { constantTimeEqual, hmacSha256Hex } from "../crypto";
import type { ChannelSettings } from "../settings";
import { refused, type ChannelAdapter, type Fetch, type Received } from "../types";

export const SLACK_POST_URL = "https://slack.com/api/chat.postMessage";
export const SLACK_MAX_SKEW_SECONDS = 5 * 60;
const MAX_BODY_BYTES = 64_000;

interface SlackEvent {
  readonly type?: unknown;
  readonly channel_type?: unknown;
  readonly subtype?: unknown;
  readonly bot_id?: unknown;
  readonly user?: unknown;
  readonly text?: unknown;
  readonly channel?: unknown;
}

interface SlackEnvelope {
  readonly type?: unknown;
  readonly challenge?: unknown;
  readonly event_id?: unknown;
  readonly team_id?: unknown;
  readonly event?: SlackEvent;
}

function isConfigured(settings: ChannelSettings): boolean {
  return settings.SLACK_SIGNING_SECRET !== null && settings.SLACK_BOT_TOKEN !== null;
}

/** Slack's v0 scheme: HMAC-SHA256 of `v0:<timestamp>:<raw body>` with the app's signing secret. */
export async function slackSignatureValid(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
  nowSeconds: number,
): Promise<boolean> {
  const sent = Number(timestamp);
  if (!Number.isInteger(sent) || Math.abs(nowSeconds - sent) > SLACK_MAX_SKEW_SECONDS) return false;
  const expected = `v0=${await hmacSha256Hex(secret, `v0:${timestamp}:${body}`)}`;
  return constantTimeEqual(signature, expected);
}

const ok = (): Received => ({ response: new Response(null, { status: 200 }) });

/** A Slack app's direct messages through the Events API (`message.im`). */
export function slackAdapter(fetcher: Fetch): ChannelAdapter {
  async function post(channel: string, text: string, settings: ChannelSettings): Promise<void> {
    const response = await fetcher(SLACK_POST_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        authorization: `Bearer ${settings.SLACK_BOT_TOKEN ?? ""}`,
      },
      body: JSON.stringify({ channel, text }),
    });
    const body = (await response.json()) as { ok?: boolean; error?: string };
    if (body.ok !== true)
      throw new Error(`Slack chat.postMessage failed: ${body.error ?? response.status}`);
  }

  return {
    channel: "slack",
    isConfigured,

    async receive(request, settings, now) {
      const secret = settings.SLACK_SIGNING_SECRET;
      if (!isConfigured(settings) || secret === null)
        return { response: refused(404, "CHANNEL_NOT_CONFIGURED", "Slack is not set up.") };
      const body = await request.text();
      if (body.length > MAX_BODY_BYTES)
        return { response: refused(413, "BODY_TOO_LARGE", "The body is too large.") };
      const valid = await slackSignatureValid(
        secret,
        request.headers.get("x-slack-request-timestamp") ?? "",
        body,
        request.headers.get("x-slack-signature") ?? "",
        Math.floor(now / 1000),
      );
      if (!valid)
        return {
          response: refused(401, "SIGNATURE_INVALID", "The Slack signature is wrong or too old."),
        };
      let envelope: SlackEnvelope;
      try {
        envelope = JSON.parse(body) as SlackEnvelope;
      } catch {
        return { response: refused(400, "BAD_REQUEST", "The body is not JSON.") };
      }
      if (envelope.type === "url_verification" && typeof envelope.challenge === "string")
        return { response: Response.json({ challenge: envelope.challenge }) };
      const event = envelope.event;
      if (
        envelope.type !== "event_callback" ||
        event === undefined ||
        event.type !== "message" ||
        event.channel_type !== "im" ||
        event.subtype !== undefined ||
        event.bot_id !== undefined ||
        typeof event.user !== "string" ||
        typeof event.text !== "string" ||
        typeof event.channel !== "string" ||
        typeof envelope.event_id !== "string" ||
        typeof envelope.team_id !== "string"
      )
        return ok();
      const channel = event.channel;
      return {
        response: new Response(null, { status: 200 }),
        message: {
          channel: "slack",
          sender: `${envelope.team_id}:${event.user}`,
          messageId: envelope.event_id,
          text: event.text,
          replyTo: channel,
        },
        reply: (text) => post(channel, text, settings),
      };
    },

    async notify(replyTo, text, settings) {
      if (!isConfigured(settings)) return false;
      await post(replyTo, text, settings);
      return true;
    },

    pairInstruction(code) {
      return `Send the site's Slack app a direct message: pair ${code}`;
    },
  };
}
