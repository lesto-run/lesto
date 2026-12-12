import { ed25519Verifies } from "../crypto";
import type { ChannelSettings } from "../settings";
import { refused, type ChannelAdapter, type Fetch } from "../types";

export const DISCORD_API = "https://discord.com/api/v10";
export const DISCORD_COMMAND = "site";
export const DISCORD_TEXT_OPTION = "text";
export const DISCORD_MAX_SKEW_SECONDS = 5 * 60;
const MAX_BODY_BYTES = 64_000;
const PING = 1;
const APPLICATION_COMMAND = 2;
const PONG = 1;
const DEFERRED_CHANNEL_MESSAGE = 5;
const EPHEMERAL = 64;

interface DiscordUser {
  readonly id?: unknown;
}

interface DiscordInteraction {
  readonly id?: unknown;
  readonly type?: unknown;
  readonly token?: unknown;
  readonly application_id?: unknown;
  readonly user?: DiscordUser;
  readonly member?: { readonly user?: DiscordUser };
  readonly data?: {
    readonly name?: unknown;
    readonly options?: readonly { readonly name?: unknown; readonly value?: unknown }[];
  };
}

function isConfigured(settings: ChannelSettings): boolean {
  return settings.DISCORD_PUBLIC_KEY !== null && settings.DISCORD_APPLICATION_ID !== null;
}

/** Discord's HTTP interactions: Ed25519 over `timestamp + body` with the application's public key. */
export async function discordSignatureValid(
  publicKey: string,
  timestamp: string,
  body: string,
  signature: string,
  nowSeconds: number,
): Promise<boolean> {
  const sent = Number(timestamp);
  if (!Number.isInteger(sent) || Math.abs(nowSeconds - sent) > DISCORD_MAX_SKEW_SECONDS)
    return false;
  return ed25519Verifies(publicKey, signature, timestamp + body);
}

/**
 * The `/site` slash command over HTTP interactions. Plain Discord messages arrive only over the Gateway WebSocket,
 * which a Worker request cannot hold open, so the command is the chat here.
 */
export function discordAdapter(fetcher: Fetch): ChannelAdapter {
  async function call(path: string, init: RequestInit, botToken?: string): Promise<Response> {
    const response = await fetcher(`${DISCORD_API}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(botToken === undefined ? {} : { authorization: `Bot ${botToken}` }),
      },
    });
    if (!response.ok)
      throw new Error(
        `Discord ${init.method ?? "GET"} ${path.split("/")[1]} failed (${response.status})`,
      );
    return response;
  }

  return {
    channel: "discord",
    isConfigured,

    async receive(request, settings, now) {
      const publicKey = settings.DISCORD_PUBLIC_KEY;
      if (!isConfigured(settings) || publicKey === null)
        return { response: refused(404, "CHANNEL_NOT_CONFIGURED", "Discord is not set up.") };
      const body = await request.text();
      if (body.length > MAX_BODY_BYTES)
        return { response: refused(413, "BODY_TOO_LARGE", "The body is too large.") };
      const valid = await discordSignatureValid(
        publicKey,
        request.headers.get("x-signature-timestamp") ?? "",
        body,
        request.headers.get("x-signature-ed25519") ?? "",
        Math.floor(now / 1000),
      );
      if (!valid)
        return {
          response: refused(401, "SIGNATURE_INVALID", "The Discord signature is wrong or too old."),
        };
      let interaction: DiscordInteraction;
      try {
        interaction = JSON.parse(body) as DiscordInteraction;
      } catch {
        return { response: refused(400, "BAD_REQUEST", "The body is not JSON.") };
      }
      if (interaction.type === PING) return { response: Response.json({ type: PONG }) };
      const userId = interaction.member?.user?.id ?? interaction.user?.id;
      const text = interaction.data?.options?.find(
        (option) => option.name === DISCORD_TEXT_OPTION,
      )?.value;
      if (
        interaction.type !== APPLICATION_COMMAND ||
        interaction.data?.name !== DISCORD_COMMAND ||
        interaction.application_id !== settings.DISCORD_APPLICATION_ID ||
        typeof interaction.id !== "string" ||
        typeof interaction.token !== "string" ||
        typeof userId !== "string" ||
        typeof text !== "string"
      )
        return {
          response: refused(400, "UNSUPPORTED_INTERACTION", "Only the /site command is supported."),
        };
      const token = interaction.token;
      const applicationId = settings.DISCORD_APPLICATION_ID ?? "";
      return {
        response: Response.json({ type: DEFERRED_CHANNEL_MESSAGE, data: { flags: EPHEMERAL } }),
        message: {
          channel: "discord",
          sender: userId,
          messageId: interaction.id,
          text,
          replyTo: userId,
        },
        reply: async (content) => {
          await call(`/webhooks/${applicationId}/${token}/messages/@original`, {
            method: "PATCH",
            body: JSON.stringify({ content }),
          });
        },
      };
    },

    async notify(replyTo, text, settings) {
      const botToken = settings.DISCORD_BOT_TOKEN;
      if (!isConfigured(settings) || botToken === null) return false;
      const dm = await call(
        "/users/@me/channels",
        { method: "POST", body: JSON.stringify({ recipient_id: replyTo }) },
        botToken,
      );
      const { id } = (await dm.json()) as { id: string };
      await call(
        `/channels/${id}/messages`,
        { method: "POST", body: JSON.stringify({ content: text }) },
        botToken,
      );
      return true;
    },

    pairInstruction(code) {
      return `Run /${DISCORD_COMMAND} ${DISCORD_TEXT_OPTION}: pair ${code}`;
    },
  };
}
