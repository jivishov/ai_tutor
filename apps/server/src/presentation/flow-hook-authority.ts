import type { HookSpec, PublicStudyRecovery } from "@atlas/contracts";
import { deriveReviewedLocalHookFixture, resolveActiveFlowObjective } from "@atlas/pedagogy";
import { reviewedMediaResolver } from "../resources/reviewed-media-registry.js";

export type FlowHookRecovery = Pick<PublicStudyRecovery, "studyId" | "objectives"> & {
  instructionPlan: Pick<NonNullable<PublicStudyRecovery["instructionPlan"]>, "objectiveId"> | null;
  assessment: Pick<NonNullable<PublicStudyRecovery["assessment"]>, "objectiveId"> | null;
};

export function resolveReviewedFlowHook(recovery: FlowHookRecovery): HookSpec | null {
  const objective = resolveActiveFlowObjective(recovery)?.contract;
  if (!objective) return null;
  const assetKey = `flow-hook-${objective.knowledgeType}-v1`;
  const review = reviewedMediaResolver.resolveLocalHookAuthority({ provider: "trusted_local", assetKey });
  return review ? deriveReviewedLocalHookFixture(recovery.studyId, objective, review) : null;
}
