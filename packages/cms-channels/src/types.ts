import type { PlanView } from "@lesto/cms";

import type { ChannelSettings } from "./settings";

export type ChannelKind = "sendblue" | "slack" | "signal" | "discord";

export const CHANNEL_KINDS: readonly ChannelKind[] = ["sendblue", "slack", "signal", "discord"];

/** A message whose signature was verified: who sent it, the platform's id for it, and where replies go. */
export interface Inbound {
  readonly channel: ChannelKind;
  readonly sender: string;
  readonly messageId: string;
  readonly text: string;
  readonly replyTo: string;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What a webhook request turned into: always an HTTP answer, and a message to act on after it when there is one. */
export type Received =
  | { readonly response: Response }
  | {
      readonly response: Response;
      readonly message: Inbound;
      readonly reply: (text: string) => Promise<void>;
      /** Set when the replies travel back in this request's response (Signal's bridge), not in a later send. */
      readonly inlineResponse?: () => Response;
    };

export interface ChannelAdapter {
  readonly channel: ChannelKind;
  readonly isConfigured: (settings: ChannelSettings) => boolean;
  receive(request: Request, settings: ChannelSettings, now: number): Promise<Received>;
  /** Sends a message outside a webhook (the "live" notice). False when the platform has no way to. */
  notify(replyTo: string, text: string, settings: ChannelSettings): Promise<boolean>;
  /** What the owner sends from this channel to pair it. */
  pairInstruction(code: string, settings: ChannelSettings): string;
}

export type FileEdits = Readonly<Record<string, string | null>>;

/** The only site operations a chat can reach: no approve, no publish. Approval stays on the review page. */
export interface SiteOperations {
  readSite(path?: string): Promise<{ files: string[] } | { path: string; content: string }>;
  changePlan(input: { changes: readonly string[]; files?: FileEdits }): Promise<PlanView>;
  planStatus(planId: string): Promise<PlanView>;
  undoLastChange(): Promise<PlanView>;
  discardPlan(planId: string): Promise<PlanView>;
  admitsGeneration(generation: number): Promise<boolean>;
}

export function refused(status: number, code: string, message: string): Response {
  return Response.json({ refused: code, message }, { status });
}
