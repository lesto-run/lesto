import assert from "node:assert/strict";
import { test } from "vitest";

import { approveRefusal, undoTargetIndex } from "../src/guard";
import type { Plan } from "../src/state";

const BASE_VERSION = "base-version";

function plan(status: Plan["status"] = "planned"): Plan {
  return {
    id: "a".repeat(32),
    kind: "change",
    status,
    changes: ["Add a lesson"],
    baseRelease: 0,
    baseVersionId: BASE_VERSION,
    versionId: "plan-version",
    previewUrl: "https://example.workers.dev",
    files: [],
    restoresRelease: null,
    createdAt: "2026-12-10T00:00:00.000Z",
    approvedBy: null,
    approvedAt: null,
    publishedAt: null,
    uploadMs: 0,
    publishMs: null,
  };
}

test("a planned change on the live base version can be approved", () => {
  assert.equal(approveRefusal(plan(), BASE_VERSION), null);
});

test("a plan made on another live version cannot be approved", () => {
  assert.equal(approveRefusal(plan(), "someone-else-deployed")?.code, "LIVE_DRIFTED");
});

test("a plan that is not waiting cannot be approved", () => {
  for (const status of ["publishing", "published", "discarded"] as const) {
    assert.equal(approveRefusal(plan(status), BASE_VERSION)?.code, "PLAN_NOT_PUBLISHABLE", status);
  }
});

test("undo goes back one release and an undo of an undo goes back further", () => {
  assert.equal(undoTargetIndex([]), null);
  assert.equal(undoTargetIndex([{ restores: null }]), null);
  assert.equal(undoTargetIndex([{ restores: null }, { restores: null }]), 0);
  assert.equal(
    undoTargetIndex([{ restores: null }, { restores: null }, { restores: null }, { restores: 1 }]),
    0,
  );
});
