import type { ChannelSettings } from "../src/settings";
import { channelsFetch, type ChannelsEnv } from "../src/worker";
import {
  configureAll,
  DiscordSigner,
  FakeContext,
  FakeSite,
  freshDb,
  GOOD_PASSKEY,
  ORIGIN,
  RecordingFetch,
  ScriptedAssistant,
} from "./fakes";

export const START = Date.parse("2026-12-11T12:00:00Z");

export interface Harness {
  readonly env: ChannelsEnv;
  readonly site: FakeSite;
  readonly assistant: ScriptedAssistant;
  readonly outbound: RecordingFetch;
  readonly discord: DiscordSigner;
  readonly forwarded: string[];
  readonly settingsSeen: ChannelSettings[];
  clock: number;
  send(request: Request): Promise<Response>;
  page<T = Record<string, unknown>>(
    path: string,
    body: unknown,
    origin?: string,
  ): Promise<{ status: number; body: T }>;
  pairingCode(): Promise<string>;
}

export async function harness(): Promise<Harness> {
  const db = freshDb();
  const discord = await DiscordSigner.create();
  await configureAll(db, discord.publicKeyHex);
  const env: ChannelsEnv = { DB: db, SITE_ORIGIN: ORIGIN };
  const site = new FakeSite();
  const assistant = new ScriptedAssistant();
  const outbound = new RecordingFetch();
  const forwarded: string[] = [];
  const settingsSeen: ChannelSettings[] = [];

  const state: Harness = {
    env,
    site,
    assistant,
    outbound,
    discord,
    forwarded,
    settingsSeen,
    clock: START,
    async send(request) {
      const ctx = new FakeContext();
      const response = await handle(request, env, ctx);
      await ctx.settle();
      return response;
    },
    async page(path, body, origin = ORIGIN) {
      const response = await state.send(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: new URL(ORIGIN).host, origin, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return { status: response.status, body: await response.json() };
    },
    async pairingCode() {
      const options = await state.page<{ handle: string }>("/channels/api/pair/options", {});
      const verified = await state.page<{ code: string }>("/channels/api/pair/verify", {
        handle: options.body.handle,
        response: GOOD_PASSKEY,
      });
      return verified.body.code;
    },
  };

  const handle = channelsFetch<ChannelsEnv, Request, FakeContext>(
    async (request) => {
      const path = new URL(request.url).pathname;
      forwarded.push(path);
      if (path.endsWith("/approve/verify")) {
        const planId = path.split("/")[3] ?? "";
        site.publish(planId);
        return Response.json({ planId, status: "published", productionUrl: ORIGIN });
      }
      return new Response("the cms answered");
    },
    {
      siteControl: async () => site,
      fetch: outbound.fetch,
      now: () => state.clock,
      assistant: (_env, settings) => {
        settingsSeen.push(settings);
        return assistant;
      },
      log: () => undefined,
    },
  );
  return state;
}
