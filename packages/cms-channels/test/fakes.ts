import type { PlanView } from "@lesto/cms";
import { LestoError } from "@lesto/errors";

import type { Assistant, AssistantInput, Decision } from "../src/assistant";
import { hmacSha256Hex } from "../src/crypto";
import type { ChannelSettingName } from "../src/settings";
import type { ChannelSite, WaitUntil } from "../src/worker";
import { SqliteD1 } from "./sqlite-d1";

export const ORIGIN = "https://site.example.test";
export const GOOD_PASSKEY = { id: "pinned", response: { clientDataJSON: "x" } };
export const SENDBLUE_SECRET = "sendblue-webhook-secret";
export const SLACK_SECRET = "slack-signing-secret";
export const SIGNAL_SECRET = "signal-bridge-secret";
export const DISCORD_APP = "1234567890";
export const SITE_FILE = "content/site/site.md";
export const SITE_MD = "---\nname: Corner Bakery\n---\nOpen Saturday 8 to 4.\n";

/** The site operations as a chat sees them, with an owner ceremony that accepts only GOOD_PASSKEY. */
export class FakeSite implements ChannelSite {
  files: Record<string, string> = { [SITE_FILE]: SITE_MD };
  generation = 0;
  readonly plans = new Map<string, PlanView>();
  readonly calls: string[] = [];
  private readonly handles = new Set<string>();

  private view(planId: string, changes: readonly string[]): PlanView {
    return {
      planId,
      kind: "change",
      status: "planned",
      changes,
      files: [],
      productionUrl: ORIGIN,
      reviewUrl: `${ORIGIN}/review/${planId}`,
      approved: false,
      publishedAt: null,
      timings: { uploadMs: 1, publishMs: null },
      nextStep: "Send the owner the review link.",
    };
  }

  private requireNoPending(): void {
    const pending = [...this.plans.values()].find((plan) => plan.status === "planned");
    if (pending !== undefined)
      throw new LestoError("PLAN_PENDING", "Another plan is waiting for the owner.", {
        reviewUrl: pending.reviewUrl,
      });
  }

  async readSite(path?: string): Promise<{ files: string[] } | { path: string; content: string }> {
    this.calls.push(path === undefined ? "readSite" : `readSite ${path}`);
    if (path === undefined) return { files: Object.keys(this.files) };
    return { path, content: this.files[path] ?? "" };
  }

  async changePlan(input: {
    changes: readonly string[];
    files?: Readonly<Record<string, string | null>>;
  }): Promise<PlanView> {
    this.calls.push("changePlan");
    this.requireNoPending();
    const planId = String(this.plans.size + 1).padStart(32, "a");
    const view = this.view(planId, input.changes);
    this.plans.set(planId, view);
    return view;
  }

  async planStatus(planId: string): Promise<PlanView> {
    this.calls.push("planStatus");
    const plan = this.plans.get(planId);
    if (plan === undefined) throw new LestoError("PLAN_NOT_FOUND", `No plan ${planId}.`);
    return plan;
  }

  async undoLastChange(): Promise<PlanView> {
    this.calls.push("undoLastChange");
    this.requireNoPending();
    const planId = String(this.plans.size + 1).padStart(32, "b");
    const view = this.view(planId, ["Undo the last change."]);
    this.plans.set(planId, view);
    return view;
  }

  async discardPlan(planId: string): Promise<PlanView> {
    this.calls.push("discardPlan");
    const plan = await this.planStatus(planId);
    const discarded = { ...plan, status: "discarded" as const };
    this.plans.set(planId, discarded);
    return discarded;
  }

  async admitsGeneration(generation: number): Promise<boolean> {
    return generation === this.generation;
  }

  readonly consentClients: string[] = [];

  async consentOptions(handle: string, client: string): Promise<{ options: unknown }> {
    this.consentClients.push(client);
    this.handles.add(handle);
    return { options: { challenge: "challenge" } };
  }

  async verifyConsentPasskey(handle: string, response: unknown): Promise<{ generation: number }> {
    if (!this.handles.delete(handle) || JSON.stringify(response) !== JSON.stringify(GOOD_PASSKEY))
      throw new LestoError("ASSERTION_INVALID", "That passkey is not the owner's.");
    return { generation: this.generation };
  }

  publish(planId: string): void {
    const plan = this.plans.get(planId);
    if (plan !== undefined) this.plans.set(planId, { ...plan, status: "published" });
  }
}

/** An assistant that answers from a script and records what it was asked. */
export class ScriptedAssistant implements Assistant {
  readonly asked: AssistantInput[] = [];
  next: Decision = {
    action: "plan",
    reply: "Planned.",
    changes: ["Saturday hours are now 9 to 2."],
    files: { [SITE_FILE]: SITE_MD.replace("8 to 4", "9 to 2") },
  };

  async decide(
    input: AssistantInput,
  ): Promise<{ decision: Decision; usage: { inputTokens: number; outputTokens: number } }> {
    this.asked.push(input);
    return { decision: this.next, usage: { inputTokens: 100, outputTokens: 50 } };
  }
}

export interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

/** A recording fetch: every outbound platform call lands in `sent` and gets a 200 the platform would send. */
export class RecordingFetch {
  readonly sent: SentRequest[] = [];

  readonly fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    this.sent.push({
      url: input,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    if (input.includes("slack.com")) return Response.json({ ok: true });
    if (input.endsWith("/users/@me/channels")) return Response.json({ id: "dm-1" });
    return Response.json({ status: "QUEUED" });
  };

  texts(): string[] {
    return this.sent.map((request) => {
      const body = JSON.parse(request.body === "" ? "{}" : request.body) as Record<string, unknown>;
      return String(body.content ?? body.text ?? "");
    });
  }
}

export class FakeContext implements WaitUntil {
  readonly pending: Promise<unknown>[] = [];

  waitUntil(promise: Promise<unknown>): void {
    this.pending.push(promise);
  }

  async settle(): Promise<void> {
    while (this.pending.length > 0) await this.pending.shift();
  }
}

export function freshDb(): D1Database {
  return new SqliteD1().asD1();
}

export async function putSetting(
  db: D1Database,
  name: ChannelSettingName,
  value: string,
): Promise<void> {
  await db
    .prepare("CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)")
    .run();
  await db
    .prepare(
      "INSERT INTO settings (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
    )
    .bind(name, value)
    .run();
}

export async function configureAll(db: D1Database, discordPublicKeyHex: string): Promise<void> {
  await putSetting(db, "SENDBLUE_WEBHOOK_SECRET", SENDBLUE_SECRET);
  await putSetting(db, "SENDBLUE_API_KEY_ID", "key-id");
  await putSetting(db, "SENDBLUE_API_SECRET", "key-secret");
  await putSetting(db, "SENDBLUE_FROM_NUMBER", "+15550001111");
  await putSetting(db, "SLACK_SIGNING_SECRET", SLACK_SECRET);
  await putSetting(db, "SLACK_BOT_TOKEN", "xoxb-test");
  await putSetting(db, "DISCORD_PUBLIC_KEY", discordPublicKeyHex);
  await putSetting(db, "DISCORD_APPLICATION_ID", DISCORD_APP);
  await putSetting(db, "DISCORD_BOT_TOKEN", "discord-bot-token");
  await putSetting(db, "SIGNAL_BRIDGE_SECRET", SIGNAL_SECRET);
  await putSetting(db, "SIGNAL_NUMBER", "+15550002222");
}

export function sendblueRequest(
  text: string,
  options: { from?: string; handle?: string; secret?: string } = {},
): Request {
  return new Request(`${ORIGIN}/channels/sendblue`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sb-signing-secret": options.secret ?? SENDBLUE_SECRET,
    },
    body: JSON.stringify({
      content: text,
      number: options.from ?? "+15557654321",
      from_number: options.from ?? "+15557654321",
      to_number: "+15550001111",
      message_handle: options.handle ?? crypto.randomUUID(),
      is_outbound: false,
      service: "iMessage",
    }),
  });
}

/** What the Signal bridge posts: a signal-cli receive event, signed with the bridge secret. */
export async function signalRequest(
  text: string,
  nowMs: number,
  options: {
    from?: string;
    sentAt?: number;
    signedAt?: number;
    secret?: string;
    group?: boolean;
  } = {},
): Promise<Request> {
  const body = JSON.stringify({
    account: "+15550002222",
    envelope: {
      sourceUuid: options.from ?? "uuid-stranger",
      sourceNumber: "+15557654321",
      timestamp: options.sentAt ?? nowMs,
      dataMessage: {
        timestamp: options.sentAt ?? nowMs,
        message: text,
        ...(options.group === true ? { groupInfo: { groupId: "g1" } } : {}),
      },
    },
  });
  const timestamp = String(Math.floor((options.signedAt ?? nowMs) / 1000));
  const signature = await hmacSha256Hex(options.secret ?? SIGNAL_SECRET, `${timestamp}.${body}`);
  return new Request(`${ORIGIN}/channels/signal`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signal-bridge-timestamp": timestamp,
      "x-signal-bridge-signature": signature,
    },
    body,
  });
}

export async function slackRequest(
  text: string,
  nowMs: number,
  options: { user?: string; eventId?: string; secret?: string; timestamp?: number } = {},
): Promise<Request> {
  const body = JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event_id: options.eventId ?? `Ev${crypto.randomUUID()}`,
    event: {
      type: "message",
      channel_type: "im",
      user: options.user ?? "U1",
      text,
      channel: "D1",
    },
  });
  const timestamp = String(options.timestamp ?? Math.floor(nowMs / 1000));
  const signature = `v0=${await hmacSha256Hex(options.secret ?? SLACK_SECRET, `v0:${timestamp}:${body}`)}`;
  return new Request(`${ORIGIN}/channels/slack`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": signature,
    },
    body,
  });
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class DiscordSigner {
  private constructor(
    private readonly keys: CryptoKeyPair,
    readonly publicKeyHex: string,
  ) {}

  static async create(): Promise<DiscordSigner> {
    const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    return new DiscordSigner(
      keys,
      hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer),
    );
  }

  async request(
    text: string,
    nowMs: number,
    options: { user?: string; id?: string; timestamp?: number; type?: number } = {},
  ): Promise<Request> {
    const body = JSON.stringify({
      id: options.id ?? crypto.randomUUID(),
      type: options.type ?? 2,
      token: "interaction-token",
      application_id: DISCORD_APP,
      member: { user: { id: options.user ?? "42" } },
      data: { name: "site", options: [{ name: "text", value: text }] },
    });
    const timestamp = String(options.timestamp ?? Math.floor(nowMs / 1000));
    const signature = await crypto.subtle.sign(
      "Ed25519",
      this.keys.privateKey,
      new TextEncoder().encode(timestamp + body),
    );
    return new Request(`${ORIGIN}/channels/discord`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-signature-timestamp": timestamp,
        "x-signature-ed25519": hex(signature),
      },
      body,
    });
  }
}
