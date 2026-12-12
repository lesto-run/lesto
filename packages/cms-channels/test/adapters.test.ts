import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { SIGNAL_MAX_MESSAGE_AGE_MS } from "../src/adapters/signal";
import type { ChannelKind } from "../src/types";
import { ORIGIN, sendblueRequest, signalRequest, slackRequest } from "./fakes";
import { harness, START, type Harness } from "./harness";

interface Platform {
  readonly kind: ChannelKind;
  /** A correctly signed message; `id` is the platform's message id, `from` the sender. */
  signed(h: Harness, text: string, id: string, from: string): Promise<Request>;
  /** The same message signed with the wrong key or secret. */
  forged(h: Harness, text: string): Promise<Request>;
}

const PLATFORMS: readonly Platform[] = [
  {
    kind: "sendblue",
    signed: async (_h, text, id, from) => sendblueRequest(text, { handle: id, from }),
    forged: async (_h, text) => sendblueRequest(text, { secret: "a-guessed-secret" }),
  },
  {
    kind: "slack",
    signed: (h, text, id, from) => slackRequest(text, h.clock, { eventId: id, user: from }),
    forged: (h, text) => slackRequest(text, h.clock, { secret: "a-guessed-secret" }),
  },
  {
    kind: "signal",
    signed: async (h, text, id, from) =>
      signalRequest(text, h.clock, { from, sentAt: signalSentAt(id) }),
    forged: async (h, text) => signalRequest(text, h.clock, { secret: "a-guessed-secret" }),
  },
  {
    kind: "discord",
    signed: (h, text, id, from) => h.discord.request(text, h.clock, { id, user: from }),
    forged: async (h, text) => {
      const real = await h.discord.request(text, h.clock);
      const headers = new Headers(real.headers);
      headers.set("x-signature-ed25519", "00".repeat(64));
      return new Request(real.url, { method: "POST", headers, body: await real.text() });
    },
  },
];

function signalPlatform(): Platform {
  const signal = PLATFORMS.find((platform) => platform.kind === "signal");
  if (signal === undefined) throw new Error("PLATFORMS lists no signal entry.");
  return signal;
}

const signalTimestamps = new Map<string, number>();

/** Signal's message id is the sender plus its send time, so each test id maps to one stable time. */
function signalSentAt(id: string): number {
  const known = signalTimestamps.get(id);
  if (known !== undefined) return known;
  const next = START + signalTimestamps.size;
  signalTimestamps.set(id, next);
  return next;
}

/** Sends a request and returns every reply it caused, sent to the platform or carried in the response body. */
async function deliver(
  h: Harness,
  request: Request,
): Promise<{ status: number; replies: string[] }> {
  const before = h.outbound.sent.length;
  const response = await h.send(request);
  const inline =
    response.headers.get("content-type")?.includes("application/json") === true
      ? ((await response.clone().json()) as { replies?: unknown }).replies
      : undefined;
  const carried = Array.isArray(inline) ? inline.map(String) : [];
  return { status: response.status, replies: [...h.outbound.texts().slice(before), ...carried] };
}

async function pair(h: Harness, platform: Platform, from: string): Promise<void> {
  const code = await h.pairingCode();
  const { replies } = await deliver(
    h,
    await platform.signed(h, `pair ${code}`, crypto.randomUUID(), from),
  );
  assert.match(replies.at(-1) ?? "", /^Connected\./);
}

describe.each(PLATFORMS)("$kind", (platform) => {
  test("a forged signature is refused before anything reads the message", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const { status, replies } = await deliver(
      h,
      await platform.forged(h, "change our Saturday hours to 9 to 2"),
    );
    assert.equal(status, 401);
    assert.deepEqual(h.site.calls, []);
    assert.equal(h.assistant.asked.length, 0);
    assert.deepEqual(replies, []);
  });

  test("an unpaired sender changes nothing and gets one pair-first reply a day", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const replies: string[] = [];
    for (const text of ["change our Saturday hours to 9 to 2", "please, change the hours"])
      replies.push(
        ...(await deliver(h, await platform.signed(h, text, crypto.randomUUID(), "stranger")))
          .replies,
      );
    assert.deepEqual(h.site.calls, []);
    assert.equal(h.assistant.asked.length, 0);
    assert.equal(replies.length, 1);
    assert.match(replies[0] ?? "", new RegExp(`not connected.*${ORIGIN}/channels/pair`));
  });

  test("a replayed message is dropped: one plan, one reply", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const id = crypto.randomUUID();
    const first = await deliver(
      h,
      await platform.signed(h, "change our Saturday hours to 9 to 2", id, "owner"),
    );
    const again = await deliver(
      h,
      await platform.signed(h, "change our Saturday hours to 9 to 2", id, "owner"),
    );
    assert.equal(h.site.calls.filter((call) => call === "changePlan").length, 1);
    assert.equal(first.replies.length + again.replies.length, 1);
  });

  test("a paired sender's message becomes a plan, and the reply carries the review link", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const { replies } = await deliver(
      h,
      await platform.signed(h, "change our Saturday hours to 9 to 2", crypto.randomUUID(), "owner"),
    );
    const reply = replies.at(-1) ?? "";
    assert.match(reply, /Saturday hours are now 9 to 2/);
    assert.match(reply, new RegExp(`${ORIGIN}/review/[0-9a-f]{32}`));
    assert.match(reply, /does not change until you approve/);
    assert.equal(h.assistant.asked[0]?.files["content/site/site.md"]?.includes("8 to 4"), true);
  });

  test("an unconfigured channel refuses its webhook", async () => {
    const h = await harness();
    await h.env.DB.prepare("DELETE FROM settings").run();
    const response = await h.send(await platform.forged(h, "hello"));
    assert.equal(response.status, 404);
  });
});

test("a Slack request older than five minutes is refused even with a good signature", async () => {
  const h = await harness();
  const old = await slackRequest("hello", h.clock, { timestamp: Math.floor(h.clock / 1000) - 301 });
  assert.equal((await h.send(old)).status, 401);
});

test("a Discord request older than five minutes is refused even with a good signature", async () => {
  const h = await harness();
  const old = await h.discord.request("hello", h.clock, {
    timestamp: Math.floor(h.clock / 1000) - 301,
  });
  assert.equal((await h.send(old)).status, 401);
});

test("Slack's URL check gets its challenge back", async () => {
  const h = await harness();
  const signed = await slackRequest("x", h.clock);
  const body = JSON.stringify({ type: "url_verification", challenge: "abc" });
  const { hmacSha256Hex } = await import("../src/crypto");
  const timestamp = signed.headers.get("x-slack-request-timestamp") ?? "";
  const response = await h.send(
    new Request(signed.url, {
      method: "POST",
      headers: {
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": `v0=${await hmacSha256Hex("slack-signing-secret", `v0:${timestamp}:${body}`)}`,
      },
      body,
    }),
  );
  assert.deepEqual(await response.json(), { challenge: "abc" });
});

test("Discord's PING gets a PONG, and a command is answered with an ephemeral deferred reply", async () => {
  const h = await harness();
  const ping = await h.send(await h.discord.request("", h.clock, { type: 1 }));
  assert.deepEqual(await ping.json(), { type: 1 });
  const command = await h.send(await h.discord.request("hello", h.clock));
  assert.deepEqual(await command.json(), { type: 5, data: { flags: 64 } });
});

test("a Signal bridge request older than five minutes is refused even with a good signature", async () => {
  const h = await harness();
  const old = await signalRequest("hello", h.clock, { signedAt: h.clock - 301_000 });
  assert.equal((await h.send(old)).status, 401);
});

test("a Signal group message is ignored, so a group member cannot use a paired number's chat", async () => {
  const h = await harness();
  await pair(h, signalPlatform(), "owner");
  const { status, replies } = await deliver(
    h,
    await signalRequest("change our Saturday hours to 9 to 2", h.clock, {
      from: "owner",
      group: true,
    }),
  );
  assert.equal(status, 200);
  assert.deepEqual(replies, []);
  assert.deepEqual(h.site.calls, []);
});

test("a Signal message older than the replay window is ignored, so a replayed daemon buffer cannot run it again", async () => {
  const h = await harness();
  await pair(h, signalPlatform(), "owner");
  const { replies } = await deliver(
    h,
    await signalRequest("change our Saturday hours to 9 to 2", h.clock, {
      from: "owner",
      sentAt: h.clock - SIGNAL_MAX_MESSAGE_AGE_MS - 1,
    }),
  );
  assert.deepEqual(replies, []);
  assert.deepEqual(h.site.calls, []);
});
