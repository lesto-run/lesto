import { constantTimeEqual } from "../crypto";
import type { ChannelSettings } from "../settings";
import { refused, type ChannelAdapter, type Fetch, type Received } from "../types";

export const SENDBLUE_SECRET_HEADER = "sb-signing-secret";
export const SENDBLUE_SEND_URL = "https://api.sendblue.com/api/send-message";
const MAX_BODY_BYTES = 64_000;

interface SendbluePayload {
  readonly content?: unknown;
  readonly number?: unknown;
  readonly message_handle?: unknown;
  readonly is_outbound?: unknown;
  readonly group_id?: unknown;
}

function isConfigured(settings: ChannelSettings): boolean {
  return (
    settings.SENDBLUE_WEBHOOK_SECRET !== null &&
    settings.SENDBLUE_API_KEY_ID !== null &&
    settings.SENDBLUE_API_SECRET !== null &&
    settings.SENDBLUE_FROM_NUMBER !== null
  );
}

const ignored = (): Received => ({ response: new Response(null, { status: 204 }) });

/** SMS and iMessage through Sendblue. Sendblue signs nothing: it sends a shared secret in a header, set per webhook. */
export function sendblueAdapter(fetcher: Fetch): ChannelAdapter {
  async function send(number: string, content: string, settings: ChannelSettings): Promise<void> {
    const response = await fetcher(SENDBLUE_SEND_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sb-api-key-id": settings.SENDBLUE_API_KEY_ID ?? "",
        "sb-api-secret-key": settings.SENDBLUE_API_SECRET ?? "",
      },
      body: JSON.stringify({ number, from_number: settings.SENDBLUE_FROM_NUMBER, content }),
    });
    if (!response.ok)
      throw new Error(
        `Sendblue send-message failed (${response.status}): ${await response.text()}`,
      );
  }

  return {
    channel: "sendblue",
    isConfigured,

    async receive(request, settings) {
      const secret = settings.SENDBLUE_WEBHOOK_SECRET;
      if (!isConfigured(settings) || secret === null)
        return { response: refused(404, "CHANNEL_NOT_CONFIGURED", "Sendblue is not set up.") };
      if (!constantTimeEqual(request.headers.get(SENDBLUE_SECRET_HEADER) ?? "", secret))
        return { response: refused(401, "SIGNATURE_INVALID", "The webhook secret is wrong.") };
      const text = await request.text();
      if (text.length > MAX_BODY_BYTES)
        return { response: refused(413, "BODY_TOO_LARGE", "The body is too large.") };
      let payload: SendbluePayload;
      try {
        payload = JSON.parse(text) as SendbluePayload;
      } catch {
        return { response: refused(400, "BAD_REQUEST", "The body is not JSON.") };
      }
      const isGroup = typeof payload.group_id === "string" && payload.group_id !== "";
      if (
        payload.is_outbound === true ||
        isGroup ||
        typeof payload.content !== "string" ||
        payload.content.trim() === "" ||
        typeof payload.number !== "string" ||
        typeof payload.message_handle !== "string"
      )
        return ignored();
      const number = payload.number;
      return {
        response: new Response(null, { status: 204 }),
        message: {
          channel: "sendblue",
          sender: number,
          messageId: payload.message_handle,
          text: payload.content,
          replyTo: number,
        },
        reply: (content) => send(number, content, settings),
      };
    },

    async notify(replyTo, text, settings) {
      if (!isConfigured(settings)) return false;
      await send(replyTo, text, settings);
      return true;
    },

    pairInstruction(code, settings) {
      return `Text "pair ${code}" to ${settings.SENDBLUE_FROM_NUMBER ?? "the site's number"}.`;
    },
  };
}
