import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ObjectiveContract } from "@atlas/contracts";
import { selectInstructionRoute } from "./instruction-router.js";

describe("instruction routing", () => {
  it.each([
    ["quantitative_procedural", "quantitative_procedural"],
    ["conceptual_causal", "conceptual_causal"],
    ["data_inquiry", "data_inquiry"],
    ["spatial_structural", "spatial_structural"]
  ] as const)("routes %s constructs without a learner-style label", (knowledgeType, route) => {
    const selected = selectInstructionRoute({ objective: objective(knowledgeType), diagnosticRoute: "target_instruction" });
    expect(selected.route).toBe(route);
    expect(selected.basis).not.toMatch(/learning style|visual learner|auditory learner/i);
  });

  it("routes independently scorable advanced work to transfer first", () => {
    expect(selectInstructionRoute({ objective: objective("quantitative_procedural"), diagnosticRoute: "transfer_challenge" }).route).toBe("advanced_transfer");
  });
});

function objective(knowledgeType: ObjectiveContract["knowledgeType"]): ObjectiveContract {
  const id = randomUUID();
  return {
    id, studentFriendlyGoal: "Learner can explain and apply the confirmed relationship.", discipline: "physics", courseLevel: "introductory", knowledgeType,
    sourceQuestionAlignment: "source", role: "target", requiredStatus: "required", prerequisites: [], requiredEvidenceFacets: [{ id: "facet", claim: "claim", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response"], constructRelevantScoringCriteria: [{ id: "criterion", learnerFacingDescription: "Explain the relationship.", facetIds: ["facet"] }], boundaryCases: [], commonErrorHypotheses: [], confidenceBasis: "learner-confirmed source", learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
  };
}
