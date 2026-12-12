import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ChannelKind } from "../src/types";
import { ORIGIN, sendblueRequest, slackRequest } from "./fakes";
import { harness, type Harness } from "./harness";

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

async function pair(h: Harness, platform: Platform, from: string): Promise<void> {
  const code = await h.pairingCode();
  await h.send(await platform.signed(h, `pair ${code}`, crypto.randomUUID(), from));
  assert.match(h.outbound.texts().at(-1) ?? "", /^Connected\./);
}

describe.each(PLATFORMS)("$kind", (platform) => {
  test("a forged signature is refused before anything reads the message", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const sentBefore = h.outbound.sent.length;
    const response = await h.send(await platform.forged(h, "change our Saturday hours to 9 to 2"));
    assert.equal(response.status, 401);
    assert.deepEqual(h.site.calls, []);
    assert.equal(h.assistant.asked.length, 0);
    assert.equal(h.outbound.sent.length, sentBefore);
  });

  test("an unpaired sender changes nothing and gets one pair-first reply a day", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const sentBefore = h.outbound.sent.length;
    for (const text of ["change our Saturday hours to 9 to 2", "please, change the hours"])
      await h.send(await platform.signed(h, text, crypto.randomUUID(), "stranger"));
    assert.deepEqual(h.site.calls, []);
    assert.equal(h.assistant.asked.length, 0);
    const replies = h.outbound.texts().slice(sentBefore);
    assert.equal(replies.length, 1);
    assert.match(replies[0] ?? "", new RegExp(`not connected.*${ORIGIN}/channels/pair`));
  });

  test("a replayed message is dropped: one plan, one reply", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    const sentBefore = h.outbound.sent.length;
    const id = crypto.randomUUID();
    await h.send(await platform.signed(h, "change our Saturday hours to 9 to 2", id, "owner"));
    await h.send(await platform.signed(h, "change our Saturday hours to 9 to 2", id, "owner"));
    assert.equal(h.site.calls.filter((call) => call === "changePlan").length, 1);
    assert.equal(h.outbound.sent.length - sentBefore, 1);
  });

  test("a paired sender's message becomes a plan, and the reply carries the review link", async () => {
    const h = await harness();
    await pair(h, platform, "owner");
    await h.send(
      await platform.signed(h, "change our Saturday hours to 9 to 2", crypto.randomUUID(), "owner"),
    );
    const reply = h.outbound.texts().at(-1) ?? "";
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
