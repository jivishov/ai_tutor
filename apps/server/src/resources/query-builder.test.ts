import { describe, expect, it } from "vitest";
import { buildPrivacySafeResourceSearchInput, toProviderResourceSearchRequest, UnsafeResourceQueryError } from "./query-builder.js";

const objective = {
  id: "10000000-0000-4000-8000-000000000001",
  studentFriendlyGoal: "Learner can compare energy transfers in a bounded system.",
  discipline: "physics" as const,
  courseLevel: "high school",
  knowledgeType: "conceptual_causal" as const,
  sourceQuestionAlignment: "raw-question-canary",
  confidenceBasis: "coach-canary",
  role: "target" as const,
  requiredStatus: "required" as const,
  prerequisites: [],
  requiredEvidenceFacets: [{ id: "facet-1", claim: "A bounded accounting statement.", minimumIndependentTasks: 2, requiresTransfer: false, requiresReasoning: true }],
  constructRelevantScoringCriteria: [{ id: "c-1", learnerFacingDescription: "Compares transfers without inventing an unobserved force.", facetIds: ["facet-1"] }],
  acceptableTaskModels: ["constructed_response" as const],
  boundaryCases: [],
  commonErrorHypotheses: [],
  learnerConfirmedAt: "2026-07-16T12:00:00.000Z"
};

describe("privacy-safe resource query", () => {
  it("passes only objective-owned normalized fields to the provider", () => {
    const input = buildPrivacySafeResourceSearchInput({ studyId: "20000000-0000-4000-8000-000000000002", objective });
    const provider = toProviderResourceSearchRequest(input);
    expect(provider).toEqual({
      discipline: "physics",
      courseLevel: "high school",
      normalizedTopic: "compare energy transfers in a bounded system",
      confirmedObjective: "Learner can compare energy transfers in a bounded system."
    });
    const serialized = JSON.stringify(provider);
    for (const canary of ["raw-question-canary", "coach-canary", "C:\\\\private", "a".repeat(64), "file_abc123"]) expect(serialized).not.toContain(canary);
    expect(serialized).not.toContain(input.studyId);
    expect(serialized).not.toContain(input.objectiveId);
  });

  it.each([
    "Learner can explain (C:\\private\\notes.txt) without copying it.",
    "Learner can compare \\\\private-server\\learner-share\\notes.txt.",
    "Learner can explain (/private/learner/notes.txt) safely.",
    "Learner can compare ../private/notes.txt with a model.",
    "Learner can explain file_abc123 without exposing the handle.",
    "Learner can explain provider_file_id=secret123 without exposing the handle.",
    `Learner can explain ${"a".repeat(64)} without exposing the fingerprint.`,
    "Learner can explain https://private.example/learner/history.",
    "Learner can explain private.learner@example.edu records."
  ])("fails closed when an included objective field contains private material: %s", (studentFriendlyGoal) => {
    expect(() => buildPrivacySafeResourceSearchInput({
      studyId: "20000000-0000-4000-8000-000000000002",
      objective: { ...objective, studentFriendlyGoal }
    })).toThrow(UnsafeResourceQueryError);
  });

  it("preserves bounded scientific and mathematical notation", () => {
    const input = buildPrivacySafeResourceSearchInput({
      studyId: "20000000-0000-4000-8000-000000000002",
      objective: {
        ...objective,
        courseLevel: "Grade 9/10",
        studentFriendlyGoal: "Learner can compare ΔE = q + w and x/y in a bounded system."
      }
    });
    expect(toProviderResourceSearchRequest(input)).toMatchObject({
      courseLevel: "Grade 9/10",
      normalizedTopic: "compare ΔE = q + w and x/y in a bounded system"
    });
  });
});
