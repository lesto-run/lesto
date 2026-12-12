import assert from "node:assert/strict";
import { test } from "vitest";

import { signalSignatureValid } from "../src/adapters/signal";
import { forwardSignalEvent, runSignalBridge, SseParser } from "../src/signal-bridge";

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
  assert.deepEqual(lastEventIds, [null, "run-7"]);
  assert.equal(site.calls.filter((call) => call.url.endsWith("/channels/signal")).length, 1);
});
