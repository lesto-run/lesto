import assert from "node:assert/strict";
import { test } from "vitest";

import { parseDecision, workersAiAssistant, type AiBinding } from "../src/assistant";
import { ORIGIN, SITE_FILE, sendblueRequest, slackRequest } from "./fakes";
import { harness, type Harness } from "./harness";

const OWNER_PHONE = "+15557654321";

async function pairedHarness(): Promise<Harness> {
  const h = await harness();
  await h.send(sendblueRequest(`pair ${await h.pairingCode()}`, { from: OWNER_PHONE }));
  return h;
}

async function text(h: Harness, body: string): Promise<string> {
  const before = h.outbound.sent.length;
  await h.send(sendblueRequest(body, { from: OWNER_PHONE }));
  return h.outbound.texts().slice(before).join("\n");
}

test('"yes" in the chat never approves: the reply points at the review page and no operation publishes', async () => {
  const h = await pairedHarness();
  const planned = await text(h, "change our Saturday hours to 9 to 2");
  const reviewUrl = /https:\S+\/review\/[0-9a-f]{32}/.exec(planned)?.[0] ?? "";
  h.assistant.next = {
    action: "answer",
    reply: "Approve it on the review page with your passkey.",
    changes: [],
    files: {},
  };
  const answered = await text(h, "YES publish it");
  assert.match(answered, new RegExp(`Waiting for your approval: ${reviewUrl}`));
  assert.deepEqual(
    [...h.site.plans.values()].map((plan) => plan.status),
    ["planned"],
  );
  assert.deepEqual(h.forwarded, []);
});

test("a second plan while one waits is refused with the waiting plan's review link", async () => {
  const h = await pairedHarness();
  await text(h, "change our Saturday hours to 9 to 2");
  const second = await text(h, "also add a post about bread");
  assert.match(second, /Another plan is waiting/);
  assert.match(second, new RegExp(`${ORIGIN}/review/`));
  assert.equal(h.site.plans.size, 1);
});

test("discard drops this chat's waiting plan; status reports it", async () => {
  const h = await pairedHarness();
  await text(h, "change our Saturday hours to 9 to 2");
  h.assistant.next = { action: "discard", reply: "", changes: [], files: {} };
  assert.match(await text(h, "never mind"), /Dropped/);
  h.assistant.next = { action: "status", reply: "", changes: [], files: {} };
  assert.match(await text(h, "is it live?"), /dropped/);
});

test("undo plans an undo, which waits for the passkey like any change", async () => {
  const h = await pairedHarness();
  h.assistant.next = { action: "undo", reply: "", changes: [], files: {} };
  const reply = await text(h, "undo the last change");
  assert.match(reply, /Undo the last change/);
  assert.match(reply, /Review and approve with your passkey/);
});

test("after the owner approves on the review page, the chat that asked gets a live notice once", async () => {
  const h = await pairedHarness();
  const planned = await text(h, "change our Saturday hours to 9 to 2");
  const planId = /\/review\/([0-9a-f]{32})/.exec(planned)?.[1] ?? "";
  const before = h.outbound.sent.length;
  for (let attempt = 0; attempt < 2; attempt += 1)
    await h.send(
      new Request(`${ORIGIN}/api/plans/${planId}/approve/verify`, { method: "POST", body: "{}" }),
    );
  const notices = h.outbound.texts().slice(before);
  assert.deepEqual(notices, [`Your change is live: ${ORIGIN}`]);
  assert.equal(h.outbound.sent.at(-1)?.url, "https://api.sendblue.com/api/send-message");
});

test("a failure after the message was read gets a reply that nothing changed", async () => {
  const h = await pairedHarness();
  h.assistant.decide = async () => {
    throw new Error("model timed out");
  };
  assert.match(
    await text(h, "change the hours"),
    /Something went wrong\. The live site did not change/,
  );
});

test("the model's model setting comes from D1, so it changes without a deploy", async () => {
  const h = await pairedHarness();
  await h.env.DB.prepare(
    "INSERT INTO settings (name, value) VALUES ('CHANNELS_MODEL', '@cf/x/y')",
  ).run();
  await text(h, "change the hours");
  assert.equal(h.settingsSeen.at(-1)?.CHANNELS_MODEL, "@cf/x/y");
});

test("a Slack pairing is per workspace user, and the reply goes to the DM channel", async () => {
  const h = await harness();
  await h.send(await slackRequest(`pair ${await h.pairingCode()}`, h.clock, { user: "U9" }));
  const sent = h.outbound.sent.at(-1);
  assert.equal(sent?.url, "https://slack.com/api/chat.postMessage");
  assert.equal(sent?.headers.get("authorization"), "Bearer xoxb-test");
  assert.equal(JSON.parse(sent?.body ?? "{}").channel, "D1");
});

test("a Discord reply edits the deferred response, with the interaction token in the path only", async () => {
  const h = await harness();
  await h.send(await h.discord.request(`pair ${await h.pairingCode()}`, h.clock, { user: "7" }));
  const sent = h.outbound.sent.at(-1);
  assert.equal(sent?.method, "PATCH");
  assert.equal(
    sent?.url,
    "https://discord.com/api/v10/webhooks/1234567890/interaction-token/messages/@original",
  );
  assert.equal(sent?.headers.get("authorization"), null);
});

test("the model's answer is checked: a plan without files is refused", () => {
  assert.throws(
    () => parseDecision({ action: "plan", reply: "", changes: ["x"], files: [] }),
    /without the changes or the files/,
  );
  assert.throws(() => parseDecision({ action: "approve", reply: "" }), /no known action/);
  assert.deepEqual(
    parseDecision(
      JSON.stringify({
        action: "plan",
        reply: "ok",
        changes: ["x"],
        files: [
          { path: SITE_FILE, content: "new" },
          { path: "content/posts/old.md", content: null },
        ],
      }),
    ).files,
    { [SITE_FILE]: "new", "content/posts/old.md": null },
  );
});

test("Workers AI is called with JSON mode and the site files, and token counts come back", async () => {
  const calls: { model: string; input: Record<string, unknown> }[] = [];
  const ai: AiBinding = {
    async run(model, input) {
      calls.push({ model, input });
      return {
        response: { action: "answer", reply: "We open at 8.", changes: [], files: [] },
        usage: { prompt_tokens: 900, completion_tokens: 20 },
      };
    },
  };
  const result = await workersAiAssistant(ai, "@cf/test/model").decide({
    message: "when do we open?",
    files: { [SITE_FILE]: "Open Saturday 8 to 4." },
    omittedFiles: [],
    today: "2026-12-11",
    pendingPlan: null,
  });
  assert.equal(calls[0]?.model, "@cf/test/model");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0]?.input.response_format)).type, "json_schema");
  assert.match(JSON.stringify(calls[0]?.input.messages), /Open Saturday 8 to 4/);
  assert.match(JSON.stringify(calls[0]?.input.messages), /Today is 2026-12-11/);
  assert.deepEqual(result.usage, { inputTokens: 900, outputTokens: 20 });
  assert.equal(result.decision.reply, "We open at 8.");
});
