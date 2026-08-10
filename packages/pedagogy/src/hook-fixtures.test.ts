import { describe, expect, it } from "vitest";
import { hookSpecSchema, type ObjectiveContract } from "@atlas/contracts";
import { deriveReviewedLocalHookFixture } from "./hook-fixtures.js";

const studyId = "00000000-0000-4000-8000-000000000201";
const objectiveBase: Omit<ObjectiveContract, "knowledgeType"> = {
  id: "00000000-0000-4000-8000-000000000202",
  studentFriendlyGoal: "Learner can explain the observed relationship.",
  discipline: "physics",
  courseLevel: "high school",
  sourceQuestionAlignment: "The fixture remains tied to the confirmed source.",
  role: "target",
  requiredStatus: "required",
  prerequisites: [],
  requiredEvidenceFacets: [{ id: "relationship", claim: "Explain the relationship.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
  acceptableTaskModels: ["transfer"],
  constructRelevantScoringCriteria: [{ id: "reason", learnerFacingDescription: "Explain the relationship.", facetIds: ["relationship"] }],
  boundaryCases: [],
  commonErrorHypotheses: [],
  confidenceBasis: "Learner-confirmed target.",
  learnerConfirmedAt: "2026-07-14T12:00:00.000Z"
};

describe("deterministic local Hook fixtures", () => {
  it.each(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural"] as const)("builds a validated, non-explanatory %s Hook without external media", (knowledgeType) => {
    const objective: ObjectiveContract = { ...objectiveBase, knowledgeType };
    const review = reviewedLocal(`flow-hook-${knowledgeType}-v1`);
    const first = deriveReviewedLocalHookFixture(studyId, objective, review);
    const second = deriveReviewedLocalHookFixture(studyId, structuredClone(objective), structuredClone(review));
    expect(second).toEqual(first);
    expect(hookSpecSchema.parse(first)).toEqual(first);
    expect(first.media).toMatchObject({ provenance: "trusted_local", url: null, containsTargetExplanation: false, review: { hookEligible: true, targetExplanationClassification: "non_explanatory" } });
    expect(first.evidenceEligible).toBe(false);
    expect(first.learnerPrompt).toContain(objective.studentFriendlyGoal);
  });

  it("rejects a self-asserted or mismatched review identity", () => {
    const objective: ObjectiveContract = { ...objectiveBase, knowledgeType: "conceptual_causal" };
    expect(() => deriveReviewedLocalHookFixture(studyId, objective, reviewedLocal("flow-hook-data_inquiry-v1"))).toThrow(/not authorized/i);
    expect(() => deriveReviewedLocalHookFixture(studyId, objective, { ...reviewedLocal("flow-hook-conceptual_causal-v1"), hookEligible: false })).toThrow(/not authorized/i);
  });
});

function reviewedLocal(assetKey: string) {
  return {
    schemaVersion: "reviewed-media.v1" as const,
    identity: { provider: "trusted_local" as const, assetKey },
    reviewStatus: "reviewed" as const,
    reviewedAt: "2026-07-15T01:52:24.000Z",
    captionStatus: "not_applicable" as const,
    semanticAlternative: "The text phenomenon and prompt provide an equivalent non-explanatory Hook.",
    targetExplanationClassification: "non_explanatory" as const,
    hookEligible: true,
    embedEligible: false,
    evidenceEligible: false as const
  };
}
