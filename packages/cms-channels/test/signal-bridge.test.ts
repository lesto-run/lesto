import assert from "node:assert/strict";
import { test } from "vitest";

import { signalSignatureValid } from "../src/adapters/signal";
import {
  DELIVERY_ATTEMPTS,
  FIRST_CONNECT_EVENT_ID,
  forwardSignalEvent,
  runSignalBridge,
  SseParser,
} from "../src/signal-bridge";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const SITE = "https://site.example.test";
const DAEMON = "http://127.0.0.1:8080";
const SECRET = "bridge-secret";
const EVENT = JSON.stringify({
  account: "+15550002222",
  envelope: {
    sourceUuid: "uuid-owner",
    sourceNumber: "+15557654321",
    timestamp: 1,
    dataMessage: { message: "hi" },
  },
});

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function recorder(siteReplies: string[]): {
  calls: Call[];
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
} {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/channels/signal")) return Response.json({ replies: siteReplies });
      return Response.json({ jsonrpc: "2.0", result: { timestamp: 1 } });
    },
  };
}

test("the SSE parser joins chunks split mid-line and skips keep-alives", () => {
  const parser = new SseParser();
  const first = parser.feed('id:run-1\nevent:receive\ndata:{"a":');
  const second = parser.feed("1}\n\n:\n\nid:run-2\ndata:x\n");
  const third = parser.feed("data:y\n\n");
  assert.deepEqual(first, []);
  assert.deepEqual(second, [{ id: "run-1", data: '{"a":1}' }]);
  assert.deepEqual(third, [{ id: "run-2", data: "x\ny" }]);
});

test("a message is posted with a signature the site's adapter accepts, and each reply goes out through signal-cli", async () => {
  const { calls, fetch } = recorder(["Planned: …", "second"]);
  const sent = await forwardSignalEvent(EVENT, {
    daemonUrl: DAEMON,
    siteOrigin: SITE,
    secret: SECRET,
    fetch,
    now: () => NOW,
  });
  assert.equal(sent, 2);
  const post = calls[0];
  const headers = new Headers(post?.init?.headers);
  assert.equal(post?.url, `${SITE}/channels/signal`);
  assert.ok(
    await signalSignatureValid(
      SECRET,
      headers.get("x-signal-bridge-timestamp") ?? "",
      String(post?.init?.body),
      headers.get("x-signal-bridge-signature") ?? "",
      NOW / 1000,
    ),
  );
  const rpc = JSON.parse(String(calls[1]?.init?.body)) as { method: string; params: unknown };
  assert.equal(calls[1]?.url, `${DAEMON}/api/v1/rpc`);
  assert.equal(rpc.method, "send");
  assert.deepEqual(rpc.params, {
    account: "+15550002222",
    recipient: ["uuid-owner"],
    message: "Planned: …",
  });
});

test("receipts and typing events, which carry no message, are not sent to the site", async () => {
  const { calls, fetch } = recorder([]);
  const receipt = JSON.stringify({
    account: "+1",
    envelope: { sourceUuid: "u", receiptMessage: { when: 1 } },
  });
  assert.equal(
    await forwardSignalEvent(receipt, {
      daemonUrl: DAEMON,
      siteOrigin: SITE,
      secret: SECRET,
      fetch,
    }),
    0,
  );
  assert.deepEqual(calls, []);
});

test("after the event stream drops, the bridge reconnects from the last event it handled", async () => {
  const streams = [`id:run-7\ndata:${EVENT}\n\n`, ""];
  const lastEventIds: (string | null)[] = [];
  const controller = new AbortController();
  const site = recorder([]);
  await runSignalBridge(
    {
      daemonUrl: DAEMON,
      siteOrigin: SITE,
      secret: SECRET,
      log: () => undefined,
      sleep: async () => {
        if (lastEventIds.length >= 2) controller.abort();
      },
      fetch: async (url, init) => {
        if (!url.endsWith("/api/v1/events")) return site.fetch(url, init);
        lastEventIds.push(new Headers(init?.headers).get("last-event-id"));
        return new Response(streams.shift() ?? "");
      },
    },
    controller.signal,
  );
  assert.deepEqual(lastEventIds, [FIRST_CONNECT_EVENT_ID, "run-7"]);
  assert.equal(site.calls.filter((call) => call.url.endsWith("/channels/signal")).length, 1);
});

test("a site that fails for a moment gets the message again, so the owner's message is not lost", async () => {
  const site = recorder(["Planned: …"]);
  let failures = 1;
  const sent = await forwardSignalEvent(EVENT, {
    daemonUrl: DAEMON,
    siteOrigin: SITE,
    secret: SECRET,
    sleep: async () => undefined,
    fetch: async (url, init) => {
      if (url.endsWith("/channels/signal") && failures-- > 0)
        return new Response("busy", { status: 503 });
      return site.fetch(url, init);
    },
  });
  assert.equal(sent, 1);
  assert.equal(site.calls.filter((call) => call.url.endsWith("/api/v1/rpc")).length, 1);
});

test("a reply signal-cli fails to send once is sent again", async () => {
  const site = recorder(["Planned: …"]);
  let failures = 1;
  const sent = await forwardSignalEvent(EVENT, {
    daemonUrl: DAEMON,
    siteOrigin: SITE,
    secret: SECRET,
    sleep: async () => undefined,
    fetch: async (url, init) => {
      if (url.endsWith("/api/v1/rpc") && failures-- > 0)
        return Response.json({ jsonrpc: "2.0", error: { message: "rate limited" } });
      return site.fetch(url, init);
    },
  });
  assert.equal(sent, 1);
});

test("the bridge sends the site only what it reads, not names, quotes or contacts from the envelope", async () => {
  const { calls, fetch } = recorder([]);
  const rich = JSON.stringify({
    account: "+15550002222",
    envelope: {
      sourceUuid: "uuid-owner",
      sourceNumber: "+15557654321",
      sourceName: "Owner Name",
      timestamp: 1,
      dataMessage: { message: "hi", quote: { text: "secret quote" } },
    },
  });
  await forwardSignalEvent(rich, { daemonUrl: DAEMON, siteOrigin: SITE, secret: SECRET, fetch });
  const posted = String(calls[0]?.init?.body);
  assert.doesNotMatch(posted, /Owner Name|secret quote/);
  assert.match(posted, /"message":"hi"/);
});

test("a refused connection, which Bun reports as a plain Error, is retried like a 5xx", async () => {
  const site = recorder(["Planned: …"]);
  let failures = 2;
  const sent = await forwardSignalEvent(EVENT, {
    daemonUrl: DAEMON,
    siteOrigin: SITE,
    secret: SECRET,
    sleep: async () => undefined,
    fetch: async (url, init) => {
      if (failures-- > 0)
        throw Object.assign(new Error("Unable to connect"), { code: "ConnectionRefused" });
      return site.fetch(url, init);
    },
  });
  assert.equal(sent, 1);
});

test("a site that refuses the message (a 4xx, e.g. a wrong secret) is not retried", async () => {
  let posts = 0;
  await assert.rejects(
    forwardSignalEvent(EVENT, {
      daemonUrl: DAEMON,
      siteOrigin: SITE,
      secret: SECRET,
      sleep: async () => undefined,
      fetch: async () => {
        posts += 1;
        return new Response("no", { status: 401 });
      },
    }),
    /refused the message \(401\)/,
  );
  assert.equal(posts, 1);
});

test("a site that stays down gets exactly the delivery attempts, then the bridge gives up", async () => {
  let posts = 0;
  await assert.rejects(
    forwardSignalEvent(EVENT, {
      daemonUrl: DAEMON,
      siteOrigin: SITE,
      secret: SECRET,
      sleep: async () => undefined,
      fetch: async () => {
        posts += 1;
        return new Response("down", { status: 503 });
      },
    }),
    /answered 503/,
  );
  assert.equal(posts, DELIVERY_ATTEMPTS);
});

test("the posted body keeps groupInfo, so the site can still ignore a group message", async () => {
  const { calls, fetch } = recorder([]);
  const group = JSON.stringify({
    account: "+15550002222",
    envelope: {
      sourceUuid: "uuid-owner",
      sourceNumber: "+15557654321",
      timestamp: 5,
      dataMessage: { message: "hi", groupInfo: { groupId: "g1" } },
    },
  });
  await forwardSignalEvent(group, { daemonUrl: DAEMON, siteOrigin: SITE, secret: SECRET, fetch });
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
    account: "+15550002222",
    envelope: {
      sourceUuid: "uuid-owner",
      sourceNumber: "+15557654321",
      timestamp: 5,
      dataMessage: { message: "hi", groupInfo: { groupId: "g1" } },
    },
  });
});
