import { hmacSha256Hex } from "./crypto";
import { SIGNAL_SIGNATURE_HEADER, SIGNAL_TIMESTAMP_HEADER } from "./adapters/signal";
import type { Fetch } from "./types";

export const RECONNECT_PAUSE_MS = 5_000;
// signal-cli replays its whole buffer for an id it does not know, so the first connect also gets the messages that
// arrived while the bridge was down; the site drops repeats and messages older than its replay window.
export const FIRST_CONNECT_EVENT_ID = "0";
export const DELIVERY_ATTEMPTS = 3;
export const RETRY_PAUSE_MS = 2_000;

export interface SseEvent {
  readonly id: string | null;
  readonly data: string;
}

/** Splits a Server-Sent Events stream into events; chunks may end anywhere, even inside a line. */
export class SseParser {
  private buffer = "";
  private id: string | null = null;
  private data: string[] = [];

  feed(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    const events: SseEvent[] = [];
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line === "") {
        if (this.data.length > 0) events.push({ id: this.id, data: this.data.join("\n") });
        this.data = [];
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "data") this.data.push(value);
      if (field === "id") this.id = value;
    }
    return events;
  }
}

export interface SignalBridgeOptions {
  /** signal-cli `daemon --http` address, e.g. http://127.0.0.1:8080. */
  readonly daemonUrl: string;
  /** The site's origin, e.g. https://my-site.example.workers.dev. */
  readonly siteOrigin: string;
  /** The site's SIGNAL_BRIDGE_SECRET setting. */
  readonly secret: string;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

interface ReceivedEvent {
  readonly account?: unknown;
  readonly envelope?: {
    readonly sourceUuid?: unknown;
    readonly sourceNumber?: unknown;
    readonly timestamp?: unknown;
    readonly dataMessage?: { readonly message?: unknown; readonly groupInfo?: unknown };
  };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Called through a wrapper, like the Worker code: some runtimes refuse a fetch called off globalThis.
const globalFetch: Fetch = (input, init) => fetch(input, init);

/** A failure that another attempt cannot fix, such as the site refusing the signature. Everything else is retried. */
class FinalFailure extends Error {
  override readonly name = "FinalFailure";
}

async function withRetries<T>(work: () => Promise<T>, options: SignalBridgeOptions): Promise<T> {
  const sleep = options.sleep ?? pause;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const isLastAttempt = attempt >= DELIVERY_ATTEMPTS;
      if (isLastAttempt || error instanceof FinalFailure) throw error;
      await sleep(RETRY_PAUSE_MS * attempt);
    }
  }
}

/** Posts one signal-cli receive event to the site and sends each reply the site returns. Returns the reply count. */
export async function forwardSignalEvent(
  data: string,
  options: SignalBridgeOptions,
): Promise<number> {
  const send = options.fetch ?? globalFetch;
  let event: ReceivedEvent;
  try {
    event = JSON.parse(data) as ReceivedEvent;
  } catch {
    return 0;
  }
  const envelope = event.envelope;
  const message = envelope?.dataMessage?.message;
  const recipient =
    typeof envelope?.sourceUuid === "string" ? envelope.sourceUuid : envelope?.sourceNumber;
  if (typeof message !== "string" || typeof recipient !== "string") return 0;
  const body = JSON.stringify({
    account: event.account,
    envelope: {
      sourceUuid: envelope?.sourceUuid,
      sourceNumber: envelope?.sourceNumber,
      timestamp: envelope?.timestamp,
      dataMessage: { message, groupInfo: envelope?.dataMessage?.groupInfo },
    },
  });
  const texts = await withRetries(async () => {
    const timestamp = String(Math.floor((options.now ?? Date.now)() / 1000));
    const answer = await send(`${options.siteOrigin}/channels/signal`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SIGNAL_TIMESTAMP_HEADER]: timestamp,
        [SIGNAL_SIGNATURE_HEADER]: await hmacSha256Hex(options.secret, `${timestamp}.${body}`),
      },
      body,
    });
    if (answer.status >= 500) throw new Error(`The site answered ${answer.status}.`);
    if (!answer.ok) throw new FinalFailure(`The site refused the message (${answer.status}).`);
    const { replies } = (await answer.json()) as { replies?: unknown };
    return Array.isArray(replies) ? replies.filter((reply) => typeof reply === "string") : [];
  }, options);
  for (const reply of texts) {
    await withRetries(async () => {
      const sent = await send(`${options.daemonUrl}/api/v1/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method: "send",
          params: {
            ...(typeof event.account === "string" ? { account: event.account } : {}),
            recipient: [recipient],
            message: reply,
          },
        }),
      });
      if (!sent.ok) throw new Error(`signal-cli answered ${sent.status}.`);
      const result = (await sent.json()) as { error?: { message?: string } };
      if (result.error !== undefined)
        throw new Error(
          `signal-cli did not send the reply: ${result.error.message ?? "no reason"}`,
        );
    }, options);
  }
  return texts.length;
}

/**
 * Follows signal-cli's event stream and forwards every message to the site, one at a time. Reconnects after a drop
 * and resumes from the last event it saw (signal-cli keeps the last 1000). Runs until `signal` aborts.
 */
export async function runSignalBridge(
  options: SignalBridgeOptions,
  signal: AbortSignal,
): Promise<void> {
  const send = options.fetch ?? globalFetch;
  const sleep = options.sleep ?? pause;
  const log = options.log ?? ((line: string) => console.log(line));
  let lastEventId = FIRST_CONNECT_EVENT_ID;
  while (!signal.aborted) {
    try {
      const stream = await send(`${options.daemonUrl}/api/v1/events`, {
        headers: {
          accept: "text/event-stream",
          "last-event-id": lastEventId,
        },
        signal,
      });
      if (!stream.ok || stream.body === null)
        throw new Error(`signal-cli events answered ${stream.status}.`);
      const parser = new SseParser();
      const decoder = new TextDecoder();
      for await (const chunk of stream.body) {
        for (const event of parser.feed(decoder.decode(chunk, { stream: true }))) {
          try {
            const replies = await forwardSignalEvent(event.data, options);
            if (replies > 0)
              log(`answered a message with ${replies} repl${replies === 1 ? "y" : "ies"}`);
          } catch (error) {
            log(
              `a message was not answered: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          if (event.id !== null) lastEventId = event.id;
        }
      }
    } catch (error) {
      if (signal.aborted) break;
      log(`event stream dropped: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!signal.aborted) await sleep(RECONNECT_PAUSE_MS);
  }
}
