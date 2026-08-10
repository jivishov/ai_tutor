import { describe, expect, it } from "vitest";
import type { ObjectiveContract } from "@atlas/contracts";
import { resolveReviewedFlowHook, type FlowHookRecovery } from "./flow-hook-authority.js";

const studyId = "00000000-0000-4000-8000-000000000701";
const targetId = "00000000-0000-4000-8000-000000000702";
const prerequisiteId = "00000000-0000-4000-8000-000000000703";

describe("Flow Hook authority", () => {
  it("follows the active prerequisite and returns to the target after the detour", () => {
    const target = objective(targetId, "target", "quantitative_procedural");
    const prerequisite = objective(prerequisiteId, "prerequisite_candidate", "data_inquiry");
    const objectives: FlowHookRecovery["objectives"] = [
      objectiveState(target),
      objectiveState(prerequisite)
    ];

    const duringDetour = resolveReviewedFlowHook({
      studyId,
      objectives,
      instructionPlan: { objectiveId: prerequisiteId },
      assessment: null
    });
    expect(duringDetour).toMatchObject({
      studyId,
      objectiveId: prerequisiteId,
      media: { localAssetKey: "flow-hook-data_inquiry-v1", provenance: "trusted_local" },
      evidenceEligible: false
    });

    const afterReturn = resolveReviewedFlowHook({
      studyId,
      objectives,
      instructionPlan: { objectiveId: prerequisiteId },
      assessment: { objectiveId: targetId }
    });
    expect(afterReturn).toMatchObject({
      studyId,
      objectiveId: targetId,
      media: { localAssetKey: "flow-hook-quantitative_procedural-v1", provenance: "trusted_local" },
      evidenceEligible: false
    });
  });
});

function objectiveState(contract: ObjectiveContract): FlowHookRecovery["objectives"][number] {
  return {
    contract,
    evidenceState: "learning",
    retentionStage: "not_scheduled",
    supportedFacetIds: [],
    unresolvedFacetIds: ["reasoning"]
  };
}

function objective(
  id: string,
  role: ObjectiveContract["role"],
  knowledgeType: ObjectiveContract["knowledgeType"]
): ObjectiveContract {
  return {
    id,
    studentFriendlyGoal: role === "target"
      ? "Learner can justify equivalent operations."
      : "Learner can identify variables and controls.",
    discipline: "mathematics",
    courseLevel: "high school",
    knowledgeType,
    sourceQuestionAlignment: "Confirmed local objective.",
    role,
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "reasoning", claim: "Explain the governing relationship.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"],
    constructRelevantScoringCriteria: [{ id: "reasoning", learnerFacingDescription: "Explains the governing relationship.", facetIds: ["reasoning"] }],
    boundaryCases: [],
    commonErrorHypotheses: [],
    confidenceBasis: "Confirmed objective.",
    learnerConfirmedAt: "2026-07-16T12:00:00.000Z"
  };
}
