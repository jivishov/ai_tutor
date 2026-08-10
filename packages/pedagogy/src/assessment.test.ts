import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { evidenceRecordSchema, objectiveContractSchema, type EvidenceRecord } from "@atlas/contracts";
import { buildAssessmentBlueprint, checkpointDisposition } from "./assessment.js";
import { evaluateEvidenceSufficiency } from "./evidence.js";

const objectiveId = randomUUID();
const facetId = `${objectiveId}:method`;
const objective = objectiveContractSchema.parse({
  id: objectiveId,
  studentFriendlyGoal: "Learner can justify equivalent operations in fresh equations.",
  discipline: "mathematics",
  courseLevel: "Algebra I",
  knowledgeType: "quantitative_procedural",
  sourceQuestionAlignment: "Solve 2x + 5 = 17.",
  role: "target",
  requiredStatus: "required",
  prerequisites: [],
  requiredEvidenceFacets: [{ id: facetId, claim: "Justify and check equivalent operations.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
  acceptableTaskModels: ["closed_response", "constructed_response", "transfer", "self_explanation"],
  constructRelevantScoringCriteria: [{ id: `${objectiveId}:criterion`, learnerFacingDescription: "Apply and justify a relationship.", facetIds: [facetId] }],
  boundaryCases: [],
  commonErrorHypotheses: [],
  confidenceBasis: "Learner-confirmed target.",
  learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
});

describe("assessment blueprint and stopping rules", () => {
  it("builds a bounded facet-driven blueprint and stops only after the three-item floor", () => {
    const blueprint = buildAssessmentBlueprint(objective, []);
    expect(blueprint).toMatchObject({ unresolvedFacetIds: [facetId], minimumItems: 3, maximumItems: 3, stopWhenSufficient: true });
    const evidence = [record("context-a", "transfer"), record("context-b", "self_explanation")];
    const decision = evaluateEvidenceSufficiency(objective, evidence);
    expect(decision.state).toBe("demonstrated_now");
    expect(checkpointDisposition(blueprint, 2, decision)).toBe("continue");
    expect(checkpointDisposition(blueprint, 3, decision)).toBe("demonstrated_now");
  });

  it("does not treat a revision on the same task as decisive evidence", () => {
    const revised = record("context-a", "transfer", [{ revision: 1, response: "Earlier response", recordedAt: "2026-07-14T00:00:00.000Z" }]);
    const decision = evaluateEvidenceSufficiency(objective, [revised, record("context-b", "self_explanation")]);
    expect(decision.state).toBe("learning");
    expect(decision.facets[0]?.blockers).toContain("more_independent_tasks_needed");
  });
});

function record(contextFamily: string, taskModel: EvidenceRecord["taskModel"], revisionHistory: EvidenceRecord["revisionHistory"] = []): EvidenceRecord {
  return evidenceRecordSchema.parse({
    objectiveId,
    requiredFacet: facetId,
    taskModel,
    contextFamily,
    attemptId: randomUUID(),
    timestamp: "2026-07-14T00:00:00.000Z",
    response: "A complete supported response.",
    assistanceLevel: "independent",
    solutionPreviouslyExposed: false,
    scoringMethod: "deterministic",
    rubricEvidence: [{ criterionId: "criterion", judgment: "supported", learnerFacingFeedback: "Supported." }],
    result: "supported",
    scoringStatus: "valid",
    evaluatorProvenance: { source: "deterministic", version: "test.v1" },
    revisionHistory,
    demonstratesTransfer: taskModel === "transfer",
    demonstratesReasoning: true,
    contradictsClaim: false,
    contradictionResolvedAt: null
  });
}

