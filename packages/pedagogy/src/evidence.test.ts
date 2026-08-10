import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BlockingEvidenceRecord, EvidenceRecord, ObjectiveContract } from "@atlas/contracts";
import { criterionJudgmentProposalSchema } from "@atlas/contracts";
import { evaluateEvidenceSufficiency, promoteBlockingPrerequisite, studyMayComplete } from "./evidence.js";

const confirmedAt = "2026-07-14T00:00:00.000Z";

describe("deterministic evidence sufficiency", () => {
  it("never closes an objective from one correct response", () => {
    fc.assert(fc.property(fc.string({ minLength: 1 }), (contextFamily) => {
      const objective = objectiveFixture();
      expect(evaluateEvidenceSufficiency(objective, [evidenceFixture(objective, contextFamily)]).state).not.toBe("demonstrated_now");
    }));
  });

  it("rejects hinted, exposed, invalid, and repeated-surface evidence", () => {
    const objective = objectiveFixture();
    fc.assert(fc.property(
      fc.constantFrom("prompt_only", "strategy_hint", "worked_step", "solution_exposed" as const),
      (assistanceLevel) => {
        const records = [
          evidenceFixture(objective, "same-context", { assistanceLevel }),
          evidenceFixture(objective, "same-context", { assistanceLevel })
        ];
        expect(evaluateEvidenceSufficiency(objective, records).state).not.toBe("demonstrated_now");
      }
    ));
    const exposed = [
      evidenceFixture(objective, "context-a", { solutionPreviouslyExposed: true }),
      evidenceFixture(objective, "context-b", { solutionPreviouslyExposed: true })
    ];
    expect(evaluateEvidenceSufficiency(objective, exposed).state).not.toBe("demonstrated_now");
  });

  it("requires every facet, distinct contexts, transfer, reasoning, and no contradictions", () => {
    const objective = objectiveFixture();
    const sufficient = [
      evidenceFixture(objective, "garden", { taskModel: "transfer", demonstratesTransfer: true, demonstratesReasoning: true }),
      evidenceFixture(objective, "laboratory", { demonstratesReasoning: true })
    ];
    expect(evaluateEvidenceSufficiency(objective, sufficient).state).toBe("demonstrated_now");
    const contradicted = [...sufficient, evidenceFixture(objective, "novel", { contradictsClaim: true, result: "not_yet_supported" })];
    expect(evaluateEvidenceSufficiency(objective, contradicted).state).not.toBe("demonstrated_now");
  });

  it("does not accept a generator-authored transfer flag on a non-transfer task model", () => {
    const objective = objectiveFixture();
    const spoofed = [
      evidenceFixture(objective, "context-a", { demonstratesTransfer: true, demonstratesReasoning: true }),
      evidenceFixture(objective, "context-b", { demonstratesTransfer: true, demonstratesReasoning: true })
    ];
    expect(evaluateEvidenceSufficiency(objective, spoofed).state).not.toBe("demonstrated_now");
  });

  it("promotes a prerequisite only from corroborated independent blocking evidence", () => {
    const prerequisite = objectiveFixture({ role: "prerequisite_candidate", requiredStatus: "candidate" });
    const targetId = randomUUID();
    const first = blockingFixture(prerequisite.id, targetId, "context-a");
    expect(promoteBlockingPrerequisite(prerequisite, [first]).requiredStatus).toBe("candidate");
    expect(promoteBlockingPrerequisite(prerequisite, [first, blockingFixture(prerequisite.id, targetId, "context-b")]).requiredStatus).toBe("required");
  });

  it("accepts one unambiguous independent source attempt or discriminating probe without weakening provisional corroboration", () => {
    const prerequisite = objectiveFixture({ role: "prerequisite_candidate", requiredStatus: "candidate" });
    const targetId = randomUUID();
    for (const observationKind of ["independent_source_attempt", "discriminating_probe"] as const) {
      const unambiguous = {
        ...blockingFixture(prerequisite.id, targetId, `${observationKind}-context`),
        observationKind,
        unambiguous: true
      };
      expect(promoteBlockingPrerequisite(prerequisite, [unambiguous]).requiredStatus).toBe("required");
    }

    const repeatedAttempt = blockingFixture(prerequisite.id, targetId, "context-a");
    expect(promoteBlockingPrerequisite(prerequisite, [
      repeatedAttempt,
      { ...repeatedAttempt, contextFamily: "context-b" }
    ]).requiredStatus).toBe("candidate");
  });

  it("never lets an optional miss block the demonstrated target", () => {
    const target = objectiveFixture();
    const optional = objectiveFixture({ role: "adjacent_optional", requiredStatus: "optional" });
    const targetEvidence = [
      evidenceFixture(target, "context-a", { taskModel: "transfer", demonstratesTransfer: true, demonstratesReasoning: true }),
      evidenceFixture(target, "context-b", { demonstratesReasoning: true })
    ];
    expect(studyMayComplete([target, optional], targetEvidence)).toBe(true);
  });

  it("rejects model proposals that attempt to set authoritative evidence state", () => {
    expect(criterionJudgmentProposalSchema.safeParse({
      criterionId: "reasoning",
      judgment: "supported",
      learnerFacingFeedback: "Your causal link is explicit.",
      evaluatorVersion: "fixture-1",
      objectiveEvidenceState: "demonstrated_now"
    }).success).toBe(false);
  });
});

function objectiveFixture(overrides: Partial<ObjectiveContract> = {}): ObjectiveContract {
  return {
    id: randomUUID(),
    studentFriendlyGoal: "Learner can explain a causal relationship and apply it in a new context.",
    discipline: "biology",
    courseLevel: "high school",
    knowledgeType: "conceptual_causal",
    sourceQuestionAlignment: "Explains the target process.",
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "causal-model", claim: "Connect cause to outcome.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"],
    constructRelevantScoringCriteria: [{ id: "reasoning", learnerFacingDescription: "The explanation connects mechanism and outcome.", facetIds: ["causal-model"] }],
    boundaryCases: [],
    commonErrorHypotheses: [],
    confidenceBasis: "Confirmed source question",
    learnerConfirmedAt: confirmedAt,
    ...overrides
  };
}

function evidenceFixture(objective: ObjectiveContract, contextFamily: string, overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    objectiveId: objective.id,
    requiredFacet: "causal-model",
    taskModel: "constructed_response",
    contextFamily,
    attemptId: randomUUID(),
    timestamp: confirmedAt,
    response: "The mechanism changes the outcome because the intermediate step is affected.",
    assistanceLevel: "independent",
    solutionPreviouslyExposed: false,
    scoringMethod: "rubric_constrained_model",
    rubricEvidence: [{ criterionId: "reasoning", judgment: "supported", learnerFacingFeedback: "The causal link is explicit." }],
    result: "supported",
    scoringStatus: "valid",
    evaluatorProvenance: { source: "model_criterion_judgment", version: "fixture-1" },
    revisionHistory: [],
    demonstratesTransfer: false,
    demonstratesReasoning: false,
    contradictsClaim: false,
    contradictionResolvedAt: null,
    ...overrides
  };
}

function blockingFixture(prerequisiteObjectiveId: string, targetObjectiveId: string, contextFamily: string): BlockingEvidenceRecord {
  return {
    prerequisiteObjectiveId,
    targetObjectiveId,
    attemptId: randomUUID(),
    contextFamily,
    observedGap: true,
    blocksTarget: true,
    assistanceLevel: "independent",
    scoringStatus: "valid",
    observationKind: "provisional_error_hypothesis",
    unambiguous: false,
    recordedAt: confirmedAt
  };
}
