import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { objectiveContractSchema } from "@atlas/contracts";
import { buildFreshAssessmentCandidate } from "./assessment-fixtures.js";
import { preflightAssessmentItem } from "./item-preflight.js";
import { privateAssessmentItemCandidateSchema } from "./private-contracts.js";

const objectiveId = randomUUID();
const facetId = `${objectiveId}:method`;
const objective = objectiveContractSchema.parse({
  id: objectiveId,
  studentFriendlyGoal: "Learner can justify equivalent operations.",
  discipline: "mathematics",
  courseLevel: "Algebra I",
  knowledgeType: "quantitative_procedural",
  sourceQuestionAlignment: "Solve 2x + 5 = 17.",
  role: "target",
  requiredStatus: "required",
  prerequisites: [],
  requiredEvidenceFacets: [{ id: facetId, claim: "Justify operations.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
  acceptableTaskModels: ["closed_response", "constructed_response", "transfer", "self_explanation", "discrimination"],
  constructRelevantScoringCriteria: [{ id: "criterion", learnerFacingDescription: "Justify operations.", facetIds: [facetId] }],
  boundaryCases: [], commonErrorHypotheses: [], confidenceBasis: "Confirmed.", learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
});

describe("adversarial assessment item preflight", () => {
  it("accepts a fresh aligned construct-relevant fixture", () => {
    const candidate = buildFreshAssessmentCandidate({ objective, unresolvedFacetIds: [facetId], roundNumber: 1, position: 1, variant: 0 });
    expect(preflightAssessmentItem({ candidate, objective, priorItems: [], sourceQuestion: objective.sourceQuestionAlignment })).toEqual({ valid: true, issues: [] });
  });

  it("rejects ambiguity, invalid keys, duplicate context, leakage, assumptions, inaccessible formats, and source overlap", () => {
    const base = buildFreshAssessmentCandidate({ objective, unresolvedFacetIds: [facetId], roundNumber: 1, position: 1, variant: 0 });
    const candidate = privateAssessmentItemCandidateSchema.parse({
      ...base,
      prompt: "Maybe enough {thing}",
      contextFamily: "used-context",
      representation: "diagram",
      accessibleAlternative: "too short",
      answerKey: { kind: "single_select", correctOptionId: "missing" },
      solutionText: "Maybe enough {thing}",
      unsupportedAssumptions: ["Assume friction is zero without saying so"]
    });
    const result = preflightAssessmentItem({ candidate, objective, priorItems: [{ contextFamily: "used-context", prompt: "Maybe enough {thing}" }], sourceQuestion: "Maybe enough {thing}" });
    expect(new Set(result.issues.map((issue) => issue.code))).toEqual(new Set(["ambiguity", "invalid_key", "duplicate_context", "answer_leakage", "unsupported_assumption", "inaccessible_format", "solution_overlap"]));
  });

  it("rejects a numeric item whose wording requires a unit but whose key omits it", () => {
    const base = buildFreshAssessmentCandidate({ objective, unresolvedFacetIds: [facetId], roundNumber: 1, position: 2, variant: 0 });
    const candidate = privateAssessmentItemCandidateSchema.parse({
      ...base,
      prompt: "Calculate the distance and include meters as the unit.",
      responseFormat: "numeric",
      options: [],
      answerKey: { kind: "numeric", expectedValue: 12, tolerance: 0.01, expectedUnit: null, compatibleUnits: [] },
      solutionText: "The distance is twelve meters."
    });
    expect(preflightAssessmentItem({ candidate, objective, priorItems: [], sourceQuestion: objective.sourceQuestionAlignment }).issues.map((issue) => issue.code)).toContain("unit_error");
  });

  it("rejects task models outside the objective contract and spoofed transfer flags", () => {
    const base = buildFreshAssessmentCandidate({ objective, unresolvedFacetIds: [facetId], roundNumber: 1, position: 2, variant: 0 });
    const unacceptable = privateAssessmentItemCandidateSchema.parse({ ...base, taskModel: "investigation", demonstratesTransfer: true });
    const spoofed = privateAssessmentItemCandidateSchema.parse({ ...base, taskModel: "constructed_response", demonstratesTransfer: true });
    expect(preflightAssessmentItem({ candidate: unacceptable, objective, priorItems: [], sourceQuestion: objective.sourceQuestionAlignment }).issues.map((issue) => issue.code)).toContain("objective_misalignment");
    expect(preflightAssessmentItem({ candidate: spoofed, objective, priorItems: [], sourceQuestion: objective.sourceQuestionAlignment }).issues.map((issue) => issue.code)).toContain("objective_misalignment");
  });
});
