import { isLestoError, type LestoError } from "@lesto/errors";
import type { PlanView } from "@lesto/cms";

import { MAX_SITE_CHARS, type Assistant, type Decision } from "./assistant";
import { MAX_SENDER_PAIR_TRIES, type ChannelStore } from "./store";
import type { Inbound, SiteOperations } from "./types";

export const PAIR_COMMAND = /^\s*pair\s+(\d{4})[\s-]?(\d{4})\s*$/i;
export const UNPAIR_COMMAND = /^\s*unpair\s*$/i;
const NOT_UNDERSTOOD = "I did not understand that. Say what to change on the site.";

export interface ConversationDeps {
  readonly store: ChannelStore;
  readonly site: () => Promise<SiteOperations>;
  readonly assistant: () => Assistant;
  readonly origin: string;
  readonly now: () => number;
  readonly log?: (event: Record<string, unknown>) => void;
}

export function pairPageUrl(origin: string): string {
  return `${origin}/channels/pair`;
}

export function planReply(view: PlanView): string {
  const changes = view.changes.map((change) => `- ${change}`).join("\n");
  return `Planned:\n${changes}\nReview and approve with your passkey: ${view.reviewUrl}\nThe live site does not change until you approve.`;
}

function statusReply(view: PlanView): string {
  switch (view.status) {
    case "planned":
      return `Waiting for your approval: ${view.reviewUrl}`;
    case "publishing":
      return `You approved it and it is going live now. ${view.reviewUrl}`;
    case "published":
      return `It is live${view.productionUrl === null ? "." : `: ${view.productionUrl}`}`;
    case "discarded":
      return "That plan was dropped. The live site did not change.";
  }
}

function refusalReply(error: LestoError): string {
  const reviewUrl = error.details.reviewUrl;
  return typeof reviewUrl === "string"
    ? `${error.message} Review it here: ${reviewUrl}`
    : error.message;
}

async function liveFiles(
  site: SiteOperations,
): Promise<{ files: Record<string, string>; omittedFiles: string[] }> {
  const listing = await site.readSite();
  const paths = "files" in listing ? listing.files : [];
  const files: Record<string, string> = {};
  const omittedFiles: string[] = [];
  let budget = MAX_SITE_CHARS;
  for (const path of paths) {
    const read = await site.readSite(path);
    const content = "content" in read ? read.content : "";
    if (content.length > budget) {
      omittedFiles.push(path);
      continue;
    }
    files[path] = content;
    budget -= content.length;
  }
  return { files, omittedFiles };
}

/** One verified message in, at most one reply out. Nothing here can approve or publish. */
export class Conversation {
  private readonly deps: ConversationDeps;

  constructor(deps: ConversationDeps) {
    this.deps = deps;
  }

  async handle(message: Inbound): Promise<string | null> {
    const { store, now } = this.deps;
    if (!(await store.firstSighting(message.channel, message.messageId, now()))) return null;
    const pairing = await store.pairing(message.channel, message.sender);
    if (pairing === null) return this.unpaired(message);

    const site = await this.deps.site();
    if (!(await site.admitsGeneration(pairing.generation))) {
      await store.unpair(message.channel, message.sender);
      return `This chat was disconnected when the owner's passkeys were reset. Connect it again at ${pairPageUrl(this.deps.origin)}`;
    }
    if (UNPAIR_COMMAND.test(message.text)) {
      await store.unpair(message.channel, message.sender);
      return "This chat is disconnected from the site.";
    }
    if (PAIR_COMMAND.test(message.text)) return "This chat is already connected to the site.";
    try {
      return await this.act(site, message);
    } catch (error) {
      if (isLestoError(error)) return refusalReply(error);
      throw error;
    }
  }

  private async unpaired(message: Inbound): Promise<string | null> {
    const { store, now } = this.deps;
    const command = PAIR_COMMAND.exec(message.text);
    if (command === null) {
      if (!(await store.shouldNudge(message.channel, message.sender, now()))) return null;
      return `This chat is not connected to the site. The owner can connect it at ${pairPageUrl(this.deps.origin)}`;
    }
    if (!(await store.takePairTry(message.channel, message.sender, now()))) {
      this.deps.log?.({ event: "channel.pair-limited", channel: message.channel });
      return null;
    }
    const redeemed = await store.redeemPairCode(
      `${command[1]}${command[2]}`,
      { channel: message.channel, sender: message.sender, replyTo: message.replyTo },
      now(),
    );
    if (redeemed === "paired")
      return 'Connected. Send a change, like "change our Saturday hours to 9 to 2". You approve every change on a review page with your passkey.';
    return `That code did not work. A chat gets ${MAX_SENDER_PAIR_TRIES} tries until a new code is made. Get a new code at ${pairPageUrl(this.deps.origin)}`;
  }

  private async pendingPlan(site: SiteOperations, message: Inbound): Promise<PlanView | null> {
    const last = await this.deps.store.lastPlan(message.channel, message.sender);
    if (last === null) return null;
    const view = await site.planStatus(last.planId);
    return view.status === "planned" ? view : null;
  }

  private async act(site: SiteOperations, message: Inbound): Promise<string> {
    const pending = await this.pendingPlan(site, message);
    const { files, omittedFiles } = await liveFiles(site);
    const { decision, usage } = await this.deps.assistant().decide({
      message: message.text,
      files,
      omittedFiles,
      today: new Date(this.deps.now()).toISOString().slice(0, 10),
      pendingPlan:
        pending === null ? null : { changes: pending.changes, reviewUrl: pending.reviewUrl },
    });
    this.deps.log?.({
      event: "channel.decision",
      channel: message.channel,
      action: decision.action,
      ...usage,
    });
    return this.carryOut(site, message, decision, pending);
  }

  private async carryOut(
    site: SiteOperations,
    message: Inbound,
    decision: Decision,
    pending: PlanView | null,
  ): Promise<string> {
    switch (decision.action) {
      case "plan":
        return this.recorded(
          message,
          await site.changePlan({ changes: decision.changes, files: decision.files }),
        );
      case "undo":
        return this.recorded(message, await site.undoLastChange());
      case "discard":
        if (pending === null) return "No plan from this chat is waiting.";
        await site.discardPlan(pending.planId);
        return "Dropped. The live site did not change.";
      case "status": {
        const last = await this.deps.store.lastPlan(message.channel, message.sender);
        if (last === null) return "This chat has not planned a change yet.";
        return statusReply(await site.planStatus(last.planId));
      }
      case "answer": {
        const answer = decision.reply === "" ? NOT_UNDERSTOOD : decision.reply;
        return pending === null
          ? answer
          : `${answer}\nWaiting for your approval: ${pending.reviewUrl}`;
      }
    }
  }

  private async recorded(message: Inbound, view: PlanView): Promise<string> {
    await this.deps.store.recordPlan(
      {
        planId: view.planId,
        channel: message.channel,
        sender: message.sender,
        replyTo: message.replyTo,
      },
      this.deps.now(),
    );
    return planReply(view);
  }
}
