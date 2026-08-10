import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { InstructionRoute, ObjectiveContract } from "@atlas/contracts";
import { buildInstructionFixture } from "./instruction-fixtures.js";

describe("instruction fixtures", () => {
  it.each([
    "quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural", "advanced_transfer"
  ] as const)("builds a bounded %s route with source-solution isolation", (route) => {
    const steps = buildInstructionFixture({ route, objective: objective(route), confirmedQuestion: "Solve 2x + 5 = 17." });
    expect(steps.length).toBeGreaterThanOrEqual(4);
    expect(steps.length).toBeLessThanOrEqual(12);
    expect(steps.at(-1)?.kind).toBe("transfer_destination");
    expect(steps.at(-1)?.task?.sourceQuestion).toBe(true);
    const publicProjection = steps.map((step) => ({ kind: step.kind, title: step.title, purpose: step.purpose, whyNext: step.whyNext, content: step.content, task: step.task }));
    expect(JSON.stringify(publicProjection)).not.toContain("x = 6");
    expect(JSON.stringify(steps)).not.toMatch(/learning style|mastered|100%/i);
  });

  it("uses the required scaffold-fading order for quantitative work", () => {
    const kinds = buildInstructionFixture({ route: "quantitative_procedural", objective: objective("quantitative_procedural"), confirmedQuestion: "source" }).map((step) => step.kind);
    expect(kinds).toEqual(["orientation", "concept_model", "worked_example", "guided_completion", "faded_practice", "independent_practice", "self_explanation", "error_hypothesis_check", "transfer_destination"]);
  });

  it("starts advanced work with a fresh transfer task rather than repeated explanation", () => {
    const steps = buildInstructionFixture({ route: "advanced_transfer", objective: objective("advanced_transfer"), confirmedQuestion: "source" });
    expect(steps[1]?.kind).toBe("independent_practice");
  });
});

function objective(route: InstructionRoute): ObjectiveContract {
  const id = randomUUID();
  const knowledgeType = route === "conceptual_causal" ? "conceptual_causal" : route === "data_inquiry" ? "data_inquiry" : route === "spatial_structural" ? "spatial_structural" : "quantitative_procedural";
  return {
    id, studentFriendlyGoal: "Learner can apply and explain the confirmed relationship.", discipline: "mathematics", courseLevel: "introductory", knowledgeType,
    sourceQuestionAlignment: "source", role: "target", requiredStatus: "required", prerequisites: [], requiredEvidenceFacets: [{ id: "facet", claim: "claim", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"], constructRelevantScoringCriteria: [{ id: "criterion", learnerFacingDescription: "Apply and explain.", facetIds: ["facet"] }], boundaryCases: [], commonErrorHypotheses: [], confidenceBasis: "confirmed", learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
  };
}
