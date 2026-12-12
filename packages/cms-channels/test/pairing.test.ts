import assert from "node:assert/strict";
import { test } from "vitest";

import {
  MAX_PAIR_CODE_TRIES,
  MAX_SENDER_PAIR_TRIES,
  PAIR_CODE_TTL_MS,
  SENDER_PAIR_WINDOW_MS,
} from "../src/store";
import { ORIGIN, sendblueRequest } from "./fakes";
import { harness, type Harness } from "./harness";

const OWNER_PHONE = "+15557654321";

async function text(h: Harness, body: string, from = OWNER_PHONE): Promise<string> {
  const before = h.outbound.sent.length;
  await h.send(sendblueRequest(body, { from }));
  return h.outbound.texts().slice(before).join("\n");
}

test("a pairing code needs the owner's passkey: a wrong answer gets no code", async () => {
  const h = await harness();
  const options = await h.page<{ handle: string }>("/channels/api/pair/options", {});
  const verified = await h.page("/channels/api/pair/verify", {
    handle: options.body.handle,
    response: { id: "someone-else", response: { clientDataJSON: "x" } },
  });
  assert.equal(verified.status, 403);
  assert.equal(verified.body.refused, "ASSERTION_INVALID");
  assert.equal(verified.body.code, undefined);
});

test("the pairing API refuses a request from another origin", async () => {
  const h = await harness();
  const options = await h.page("/channels/api/pair/options", {}, "https://evil.example");
  assert.equal(options.status, 403);
  assert.equal(options.body.refused, "ORIGIN_NOT_ALLOWED");
});

test("pairing passkey challenges are budgeted per caller network, like AI sign-in", async () => {
  const h = await harness();
  await h.send(
    new Request(`${ORIGIN}/channels/api/pair/options`, {
      method: "POST",
      headers: {
        host: new URL(ORIGIN).host,
        origin: ORIGIN,
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.7",
      },
      body: "{}",
    }),
  );
  assert.deepEqual(h.site.consentClients, ["203.0.113.7"]);
});

test("the owner pairs a phone with the code, and the code works once", async () => {
  const h = await harness();
  const code = await h.pairingCode();
  assert.match(code, /^\d{4} \d{4}$/);
  assert.match(await text(h, `pair ${code}`), /^Connected\./);
  assert.match(await text(h, `pair ${code}`, "+15550009999"), /did not work/);
});

test("a pairing code expires after its window", async () => {
  const h = await harness();
  const code = await h.pairingCode();
  h.clock += PAIR_CODE_TTL_MS;
  assert.match(await text(h, `pair ${code}`), /did not work/);
});

test("wrong codes from many senders burn the live code, so it cannot be guessed", async () => {
  const h = await harness();
  const code = await h.pairingCode();
  for (let attempt = 0; attempt < MAX_PAIR_CODE_TRIES; attempt += 1)
    assert.match(await text(h, "pair 0000 0000", `+1555${attempt}`), /did not work/);
  assert.match(await text(h, `pair ${code}`), /did not work/);
});

test("a few strangers' wrong guesses leave the owner's code working", async () => {
  const h = await harness();
  const code = await h.pairingCode();
  for (let stranger = 0; stranger < 10; stranger += 1)
    await text(h, "pair 0000 0000", `+1555000${stranger}`);
  assert.match(await text(h, `pair ${code}`), /^Connected\./);
});

test("one sender gets a few pair tries a day; after that nothing is checked or answered", async () => {
  const h = await harness();
  const code = await h.pairingCode();
  const stranger = "+15550000001";
  const replies: string[] = [];
  for (let attempt = 0; attempt < MAX_SENDER_PAIR_TRIES + 3; attempt += 1)
    replies.push(await text(h, "pair 0000 0000", stranger));
  assert.equal(replies.filter((reply) => reply !== "").length, MAX_SENDER_PAIR_TRIES);
  assert.equal(await text(h, `pair ${code}`, stranger), "");
  h.clock += SENDER_PAIR_WINDOW_MS;
  assert.match(await text(h, `pair ${await h.pairingCode()}`, stranger), /^Connected\./);
});

test("an owner who used up their tries gets them back with a new code from the passkey page", async () => {
  const h = await harness();
  await h.pairingCode();
  let last = "";
  for (let attempt = 0; attempt < MAX_SENDER_PAIR_TRIES; attempt += 1)
    last = await text(h, "pair 0000 0000");
  assert.match(last, /3 tries/);
  assert.match(await text(h, `pair ${await h.pairingCode()}`), /^Connected\./);
});

test("a wrong code and an expired code get the same reply, so a stranger learns nothing", async () => {
  const h = await harness();
  const wrongWhileLive = (await h.pairingCode(), await text(h, "pair 0000 0000", "+15550000001"));
  h.clock += PAIR_CODE_TTL_MS;
  const afterExpiry = await text(h, "pair 0000 0000", "+15550000002");
  assert.equal(wrongWhileLive, afterExpiry);
});

test("the pairing page shows paired chats and disconnects one with the page's token", async () => {
  const h = await harness();
  await text(h, `pair ${await h.pairingCode()}`);
  const options = await h.page<{ handle: string }>("/channels/api/pair/options", {});
  const verified = await h.page<{ manageToken: string; paired: unknown[]; instructions: string[] }>(
    "/channels/api/pair/verify",
    { handle: options.body.handle, response: { id: "pinned", response: { clientDataJSON: "x" } } },
  );
  assert.deepEqual(verified.body.paired, [{ channel: "sendblue", sender: OWNER_PHONE }]);
  assert.equal(verified.body.instructions.length, 2);
  const forged = await h.page("/channels/api/unpair", {
    manageToken: "guess",
    channel: "sendblue",
    sender: OWNER_PHONE,
  });
  assert.equal(forged.status, 403);
  const unpaired = await h.page("/channels/api/unpair", {
    manageToken: verified.body.manageToken,
    channel: "sendblue",
    sender: OWNER_PHONE,
  });
  assert.deepEqual(unpaired.body.paired, []);
  assert.match(await text(h, "change the hours"), /not connected/);
});

test("a passkey reset disconnects every paired chat", async () => {
  const h = await harness();
  await text(h, `pair ${await h.pairingCode()}`);
  h.site.generation += 1;
  assert.match(
    await text(h, "change our Saturday hours"),
    /disconnected when the owner's passkeys were reset/,
  );
  assert.deepEqual(h.site.calls, []);
  assert.match(await text(h, "change our Saturday hours"), /not connected/);
});

test("the chat sends unpair to disconnect itself", async () => {
  const h = await harness();
  await text(h, `pair ${await h.pairingCode()}`);
  assert.match(await text(h, "unpair"), /disconnected/);
  assert.match(await text(h, "change the hours"), new RegExp(`${ORIGIN}/channels/pair`));
});

test("the pairing page is served on the site origin with a strict CSP", async () => {
  const h = await harness();
  const response = await h.send(new Request(`${ORIGIN}/channels/pair`));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy") ?? "", /form-action 'none'/);
  assert.match(await response.text(), /Get a code with my passkey/);
});

test("requests on other hosts and other paths go to the CMS untouched", async () => {
  const h = await harness();
  const preview = await h.send(new Request("https://abc-site.example.workers.dev/channels/pair"));
  assert.equal(await preview.text(), "the cms answered");
  await h.send(new Request(`${ORIGIN}/`));
  assert.deepEqual(h.forwarded, ["/channels/pair", "/"]);
});
