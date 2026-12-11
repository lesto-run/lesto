import assert from "node:assert/strict";
import { test } from "vitest";

import { ChannelStore, MAX_PAIR_CODE_FAILURES } from "../src/store";
import { freshDb } from "./fakes";

const NOW = Date.parse("2026-12-11T12:00:00Z");

test("parallel wrong guesses get no more tries than the limit", async () => {
  const store = new ChannelStore(freshDb());
  await store.issuePairCode(0, NOW);
  const guesses = Array.from({ length: 40 }, (_, index) =>
    store.redeemPairCode(
      String(index).padStart(8, "0"),
      { channel: "sendblue", sender: `+1555${index}`, replyTo: `+1555${index}` },
      NOW,
    ),
  );
  const results = await Promise.all(guesses);
  const judged = results.filter((result) => result !== "no-live-code").length;
  assert.ok(judged <= MAX_PAIR_CODE_FAILURES, `${judged} guesses were checked against the code`);
});
