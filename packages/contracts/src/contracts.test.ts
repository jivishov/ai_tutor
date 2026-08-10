import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assessmentBlueprintSchema, objectiveContractSchema, publicFailureSchema, publicObjectiveStateSchema, studyCommandSchema } from "./index.js";

describe("public contracts", () => {
  it("round-trips a versioned command with validated payload", () => {
    const command = studyCommandSchema.parse({
      commandId: randomUUID(),
      studyId: randomUUID(),
      expectedStudyVersion: 4,
      kind: "request_hint",
      payload: { taskId: randomUUID(), requestedLevel: "strategy_hint" }
    });
    expect(command.expectedStudyVersion).toBe(4);
    expect(command.kind).toBe("request_hint");
  });

  it("rejects invalid or stale-style command versions at the schema boundary", () => {
    expect(studyCommandSchema.safeParse({
      commandId: randomUUID(),
      studyId: randomUUID(),
      expectedStudyVersion: -1,
      kind: "pause_study",
      payload: {}
    }).success).toBe(false);
    expect(studyCommandSchema.safeParse({
      commandId: randomUUID(),
      studyId: randomUUID(),
      expectedStudyVersion: 0,
      kind: "pause_study",
      payload: { providerFileId: "private" }
    }).success).toBe(false);
  });

  it("enforces objective roles and observable learner-can wording", () => {
    const base = {
      id: randomUUID(),
      studentFriendlyGoal: "Learner can compare two causal models.",
      discipline: "biology",
      courseLevel: "high school",
      knowledgeType: "conceptual_causal",
      sourceQuestionAlignment: "Direct",
      role: "adjacent_optional",
      requiredStatus: "optional",
      prerequisites: [],
      requiredEvidenceFacets: [{ id: "compare", claim: "Compare models", minimumIndependentTasks: 2, requiresTransfer: false, requiresReasoning: true }],
      acceptableTaskModels: ["constructed_response"],
      constructRelevantScoringCriteria: [{ id: "reasoning", learnerFacingDescription: "Names the causal distinction.", facetIds: ["compare"] }],
      boundaryCases: [],
      commonErrorHypotheses: [],
      confidenceBasis: "Confirmed question",
      learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
    };
    expect(objectiveContractSchema.safeParse(base).success).toBe(true);
    expect(objectiveContractSchema.safeParse({ ...base, requiredStatus: "required" }).success).toBe(false);
  });

  it("requires an explicit rationale before extending a checkpoint past six items", () => {
    const blueprint = { objectiveId: randomUUID(), unresolvedFacetIds: ["reasoning"], minimumItems: 3, maximumItems: 8, complexEvidenceRationale: null, stopWhenSufficient: true };
    expect(assessmentBlueprintSchema.safeParse(blueprint).success).toBe(false);
    expect(assessmentBlueprintSchema.safeParse({ ...blueprint, complexEvidenceRationale: "Three independent facets require corroboration." }).success).toBe(true);
  });

  it("provides a typed stale-version public failure", () => {
    expect(publicFailureSchema.parse({ code: "stale_version", message: "Refresh required", expectedVersion: 2, actualVersion: 3 }).code).toBe("stale_version");
  });

  it("rejects impossible immediate-evidence and delayed-review combinations", () => {
    const contract = objectiveContractSchema.parse({
      id: randomUUID(),
      studentFriendlyGoal: "Learner can compare two rates.",
      discipline: "chemistry",
      courseLevel: "high school",
      knowledgeType: "quantitative_procedural",
      sourceQuestionAlignment: "Direct",
      role: "target",
      requiredStatus: "required",
      prerequisites: [],
      requiredEvidenceFacets: [{ id: "compare", claim: "Compare rates", minimumIndependentTasks: 2, requiresTransfer: false, requiresReasoning: true }],
      acceptableTaskModels: ["constructed_response"],
      constructRelevantScoringCriteria: [{ id: "rate", learnerFacingDescription: "Compares the rates with a reason.", facetIds: ["compare"] }],
      boundaryCases: [],
      commonErrorHypotheses: [],
      confidenceBasis: "Confirmed source",
      learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
    });
    const state = { contract, evidenceState: "unassessed", retentionStage: "demonstrated_after_delay", supportedFacetIds: [], unresolvedFacetIds: ["compare"] };
    expect(publicObjectiveStateSchema.safeParse(state).success).toBe(false);
    expect(publicObjectiveStateSchema.safeParse({ ...state, evidenceState: "needs_revisit", retentionStage: "review_failed" }).success).toBe(true);
  });
});
