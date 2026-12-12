import { gateRefusal, gateRequestOf } from "@lesto/cms/ops";
import { isLestoError } from "@lesto/errors";

import { discordAdapter } from "./adapters/discord";
import { sendblueAdapter } from "./adapters/sendblue";
import { signalAdapter } from "./adapters/signal";
import { slackAdapter } from "./adapters/slack";
import { DEFAULT_MODEL, workersAiAssistant, type AiBinding, type Assistant } from "./assistant";
import { Conversation } from "./conversation";
import { randomToken } from "./crypto";
import { PAGE_HEADERS, pairPage } from "./page";
import { readChannelSettings, type ChannelSettings } from "./settings";
import { ChannelStore, type Pairing } from "./store";
import {
  CHANNEL_KINDS,
  refused,
  type ChannelAdapter,
  type ChannelKind,
  type Fetch,
  type Received,
  type SiteOperations,
} from "./types";

export const CHANNELS_PREFIX = "/channels/";
const MAX_BODY_BYTES = 100_000;
const HANDLE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PUBLISH_RESULT = /^\/api\/plans\/([0-9a-f]{32})\/(?:approve\/verify|publish\/retry)$/;
const FAILED_REPLY = "Something went wrong. The live site did not change.";
const STATUS_FOR_CODE: Readonly<Record<string, number>> = {
  BAD_REQUEST: 400,
  CONSENT_UNKNOWN: 400,
  NOT_SET_UP: 409,
  BUSY: 503,
};

/** What channels read from the Worker env; the CMS env plus the Workers AI binding satisfies it. */
export interface ChannelsEnv {
  readonly DB: D1Database;
  readonly SITE_ORIGIN: string;
  readonly AI?: AiBinding;
}

export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

/** The pinned-passkey ceremony OAuth consent uses; pairing a chat is the same trust decision as connecting an AI app. */
export interface OwnerCeremony {
  consentOptions(handle: string, client: string): Promise<{ options: unknown }>;
  verifyConsentPasskey(handle: string, response: unknown): Promise<{ generation: number }>;
}

export type ChannelSite = SiteOperations & OwnerCeremony;

export interface ChannelsOptions<E extends ChannelsEnv> {
  /** `siteControl` from `@lesto/cms`. */
  readonly siteControl: (env: E) => Promise<ChannelSite>;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly assistant?: (env: E, settings: ChannelSettings) => Assistant;
  readonly log?: (event: Record<string, unknown>) => void;
}

// Called through a wrapper: the Workers runtime throws "Illegal invocation" when its fetch is called off globalThis.
const globalFetch: Fetch = (input, init) => fetch(input, init);

function json(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

function errorResponse(error: unknown): Response {
  if (isLestoError(error))
    return json(STATUS_FOR_CODE[error.code] ?? 403, {
      refused: error.code,
      message: error.message,
    });
  console.error(error);
  return json(500, { refused: "INTERNAL_ERROR", message: "Something went wrong." });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return {};
  try {
    const parsed = JSON.parse(text === "" ? "{}" : text) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function defaultAssistant(env: ChannelsEnv, settings: ChannelSettings): Assistant {
  if (env.AI === undefined)
    throw new Error(
      'The Workers AI binding is missing: add "ai": { "binding": "AI" } to wrangler.jsonc.',
    );
  return workersAiAssistant(env.AI, settings.CHANNELS_MODEL ?? DEFAULT_MODEL);
}

function pairedView(pairings: readonly Pairing[]): { channel: ChannelKind; sender: string }[] {
  return pairings.map(({ channel, sender }) => ({ channel, sender }));
}

/**
 * Chat webhooks and the pairing page under /channels/ on the site origin, and a "live" notice to the chat that asked
 * for a plan once the owner's approval publishes it. Every other request goes to `forward` unchanged.
 */
export function channelsFetch<E extends ChannelsEnv, R extends Request, C extends WaitUntil>(
  forward: (request: R, env: E, ctx: C) => Promise<Response>,
  options: ChannelsOptions<E>,
): (request: R, env: E, ctx: C) => Promise<Response> {
  const fetcher = options.fetch ?? globalFetch;
  const now = options.now ?? Date.now;
  const log =
    options.log ?? ((event: Record<string, unknown>) => console.log(JSON.stringify(event)));
  const adapters: Readonly<Record<ChannelKind, ChannelAdapter>> = {
    sendblue: sendblueAdapter(fetcher),
    slack: slackAdapter(fetcher),
    signal: signalAdapter(),
    discord: discordAdapter(fetcher),
  };

  async function answerMessage(
    env: E,
    received: Received,
    settings: ChannelSettings,
  ): Promise<void> {
    if (!("message" in received)) return;
    const conversation = new Conversation({
      store: new ChannelStore(env.DB),
      site: () => options.siteControl(env),
      assistant: () => (options.assistant ?? defaultAssistant)(env, settings),
      origin: env.SITE_ORIGIN,
      now,
      log,
    });
    try {
      const reply = await conversation.handle(received.message);
      if (reply !== null) await received.reply(reply);
    } catch (error) {
      log({
        event: "channel.failed",
        channel: received.message.channel,
        error: error instanceof Error ? error.message : String(error),
      });
      await received.reply(FAILED_REPLY).catch(() => undefined);
    }
  }

  async function webhook(
    adapter: ChannelAdapter,
    request: Request,
    env: E,
    ctx: WaitUntil,
  ): Promise<Response> {
    const settings = await readChannelSettings(env.DB);
    const received = await adapter.receive(request, settings, now());
    if (!("message" in received)) return received.response;
    if (received.inlineResponse !== undefined) {
      await answerMessage(env, received, settings);
      return received.inlineResponse();
    }
    ctx.waitUntil(answerMessage(env, received, settings));
    return received.response;
  }

  async function pairOptions(request: Request, env: E): Promise<Response> {
    const handle = randomToken(32);
    const client = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { options: passkeyOptions } = await (
      await options.siteControl(env)
    ).consentOptions(handle, client);
    return json(200, { handle, options: passkeyOptions });
  }

  async function pairVerify(request: Request, env: E): Promise<Response> {
    const body = await readBody(request);
    const handle = typeof body.handle === "string" ? body.handle : "";
    if (!HANDLE_PATTERN.test(handle))
      return json(400, { refused: "BAD_REQUEST", message: "The pairing request is missing." });
    const { generation } = await (
      await options.siteControl(env)
    ).verifyConsentPasskey(handle, body.response);
    const store = new ChannelStore(env.DB);
    const { code, expiresAt } = await store.issuePairCode(generation, now());
    const settings = await readChannelSettings(env.DB);
    const shown = `${code.slice(0, 4)} ${code.slice(4)}`;
    return json(200, {
      code: shown,
      expiresAt: new Date(expiresAt).toISOString(),
      instructions: CHANNEL_KINDS.map((kind) => adapters[kind])
        .filter((adapter) => adapter.isConfigured(settings))
        .map((adapter) => adapter.pairInstruction(shown, settings)),
      manageToken: await store.issueManageToken(now()),
      paired: pairedView(await store.pairings()),
    });
  }

  async function unpair(request: Request, env: E): Promise<Response> {
    const body = await readBody(request);
    const store = new ChannelStore(env.DB);
    const token = typeof body.manageToken === "string" ? body.manageToken : "";
    if (!(await store.manageTokenIsLive(token, now())))
      return json(403, {
        refused: "MANAGE_TOKEN_INVALID",
        message: "This page expired. Reload it and use your passkey again.",
      });
    const channel = CHANNEL_KINDS.find((kind) => kind === body.channel);
    if (channel !== undefined && typeof body.sender === "string")
      await store.unpair(channel, body.sender);
    return json(200, { paired: pairedView(await store.pairings()) });
  }

  async function channelRoute(request: Request, env: E, ctx: WaitUntil): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/channels/pair")
      return new Response(pairPage(), { headers: PAGE_HEADERS });
    const adapter = CHANNEL_KINDS.find((kind) => pathname === `${CHANNELS_PREFIX}${kind}`);
    if (request.method === "POST" && adapter !== undefined)
      return webhook(adapters[adapter], request, env, ctx);
    const gate = gateRefusal(gateRequestOf(request), {
      origin: env.SITE_ORIGIN,
      setupSecretSha256: null,
    });
    if (gate !== null) return json(gate.status, { refused: gate.code, message: gate.message });
    if (request.method === "POST" && pathname === "/channels/api/pair/options")
      return pairOptions(request, env);
    if (request.method === "POST" && pathname === "/channels/api/pair/verify")
      return pairVerify(request, env);
    if (request.method === "POST" && pathname === "/channels/api/unpair")
      return unpair(request, env);
    return refused(404, "NOT_FOUND", "No such route.");
  }

  async function sendPublishedNotice(env: E, planId: string, published: Response): Promise<void> {
    const result = (await published.json()) as { status?: unknown; productionUrl?: unknown };
    if (result.status !== "published") return;
    const asker = await new ChannelStore(env.DB).claimPublishedNotice(planId);
    if (asker === null) return;
    const where = typeof result.productionUrl === "string" ? result.productionUrl : env.SITE_ORIGIN;
    const sent = await adapters[asker.channel].notify(
      asker.replyTo,
      `Your change is live: ${where}`,
      await readChannelSettings(env.DB),
    );
    log({ event: "channel.published-notice", channel: asker.channel, sent });
  }

  return async (request, env, ctx) => {
    const url = new URL(request.url);
    if (url.origin !== env.SITE_ORIGIN) return forward(request, env, ctx);
    if (url.pathname.startsWith(CHANNELS_PREFIX)) {
      try {
        return await channelRoute(request, env, ctx);
      } catch (error) {
        return errorResponse(error);
      }
    }
    const response = await forward(request, env, ctx);
    const published = request.method === "POST" ? PUBLISH_RESULT.exec(url.pathname) : null;
    if (published !== null && response.status === 200)
      ctx.waitUntil(
        sendPublishedNotice(env, published[1] ?? "", response.clone()).catch((error: unknown) =>
          log({
            event: "channel.published-notice-failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
    return response;
  };
}

/** Wraps the CMS Worker's handler with {@link channelsFetch}; `options.siteControl` is `siteControl` from `@lesto/cms`. */
export function withChannels<E extends ChannelsEnv>(
  cms: ExportedHandler<E>,
  options: ChannelsOptions<E>,
): ExportedHandler<E> {
  const { fetch: cmsFetch } = cms;
  if (cmsFetch === undefined) throw new Error("withChannels needs a handler with fetch.");
  return {
    ...cms,
    fetch: channelsFetch(async (request, env, ctx) => cmsFetch(request, env, ctx), options),
  };
}
