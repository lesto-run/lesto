import { constantTimeEqual, hmacSha256Hex } from "../crypto";
import type { ChannelSettings } from "../settings";
import { SEEN_MESSAGE_TTL_MS } from "../store";
import { refused, type ChannelAdapter, type Received } from "../types";

export const SIGNAL_TIMESTAMP_HEADER = "x-signal-bridge-timestamp";
export const SIGNAL_SIGNATURE_HEADER = "x-signal-bridge-signature";
export const SIGNAL_MAX_SKEW_SECONDS = 5 * 60;
export const SIGNAL_MAX_MESSAGE_AGE_MS = SEEN_MESSAGE_TTL_MS / 2;
const MAX_BODY_BYTES = 64_000;

interface SignalEvent {
  readonly envelope?: {
    readonly sourceUuid?: unknown;
    readonly sourceNumber?: unknown;
    readonly timestamp?: unknown;
    readonly dataMessage?: { readonly message?: unknown; readonly groupInfo?: unknown };
  };
}

function isConfigured(settings: ChannelSettings): boolean {
  return settings.SIGNAL_BRIDGE_SECRET !== null && settings.SIGNAL_NUMBER !== null;
}

/** The bridge signs HMAC-SHA256 of `<unix seconds>.<raw body>` with the shared bridge secret. */
export async function signalSignatureValid(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
  nowSeconds: number,
): Promise<boolean> {
  const sent = Number(timestamp);
  if (!Number.isInteger(sent) || Math.abs(nowSeconds - sent) > SIGNAL_MAX_SKEW_SECONDS)
    return false;
  return constantTimeEqual(signature, await hmacSha256Hex(secret, `${timestamp}.${body}`));
}

const ignored = (): Received => ({ response: Response.json({ replies: [] }) });

/**
 * Signal through a bridge next to the owner's signal-cli (Signal has no bot API). The bridge posts each received
 * message here and sends the replies this response carries, so the owner's machine opens no port.
 */
export function signalAdapter(): ChannelAdapter {
  return {
    channel: "signal",
    isConfigured,

    async receive(request, settings, now) {
      const secret = settings.SIGNAL_BRIDGE_SECRET;
      if (!isConfigured(settings) || secret === null)
        return { response: refused(404, "CHANNEL_NOT_CONFIGURED", "Signal is not set up.") };
      const body = await request.text();
      if (body.length > MAX_BODY_BYTES)
        return { response: refused(413, "BODY_TOO_LARGE", "The body is too large.") };
      const valid = await signalSignatureValid(
        secret,
        request.headers.get(SIGNAL_TIMESTAMP_HEADER) ?? "",
        body,
        request.headers.get(SIGNAL_SIGNATURE_HEADER) ?? "",
        Math.floor(now / 1000),
      );
      if (!valid)
        return {
          response: refused(401, "SIGNATURE_INVALID", "The bridge signature is wrong or too old."),
        };
      let event: SignalEvent;
      try {
        event = JSON.parse(body) as SignalEvent;
      } catch {
        return { response: refused(400, "BAD_REQUEST", "The body is not JSON.") };
      }
      const envelope = event.envelope;
      const message = envelope?.dataMessage?.message;
      const sender =
        typeof envelope?.sourceUuid === "string" ? envelope.sourceUuid : envelope?.sourceNumber;
      if (
        envelope?.dataMessage?.groupInfo !== undefined ||
        typeof message !== "string" ||
        message.trim() === "" ||
        typeof sender !== "string" ||
        typeof envelope?.timestamp !== "number" ||
        now - envelope.timestamp > SIGNAL_MAX_MESSAGE_AGE_MS
      )
        return ignored();
      const replies: string[] = [];
      return {
        response: Response.json({ replies }),
        message: {
          channel: "signal",
          sender,
          messageId: `${sender}:${envelope.timestamp}`,
          text: message,
          replyTo: sender,
        },
        reply: async (text) => {
          replies.push(text);
        },
        inlineResponse: () => Response.json({ replies }),
      };
    },

    async notify() {
      return false;
    },

    pairInstruction(code, settings) {
      return `Send "pair ${code}" on Signal to ${settings.SIGNAL_NUMBER ?? "the site's Signal number"}.`;
    },
  };
}
