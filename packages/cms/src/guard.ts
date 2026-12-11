import { Refusal } from "./refusal";
import type { Plan } from "./state";

export function approveRefusal(plan: Plan, liveVersionId: string | null): Refusal | null {
  if (plan.status !== "planned") {
    return new Refusal("PLAN_NOT_PUBLISHABLE", `Plan ${plan.id} is ${plan.status}.`, {
      planId: plan.id,
      status: plan.status,
    });
  }
  if (liveVersionId !== plan.baseVersionId) {
    return new Refusal(
      "LIVE_DRIFTED",
      "The live site changed outside this tool since the plan was made. Discard this plan and make a new one.",
      {
        planId: plan.id,
        liveVersionId,
        baseVersionId: plan.baseVersionId,
      },
    );
  }
  return null;
}

export function undoTargetIndex(
  releases: readonly { readonly restores: number | null }[],
): number | null {
  const lastIndex = releases.length - 1;
  if (lastIndex < 0) return null;
  const effectivePosition = releases[lastIndex]?.restores ?? lastIndex;
  const target = effectivePosition - 1;
  return target >= 0 ? target : null;
}
