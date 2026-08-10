import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ObjectiveContract } from "@atlas/contracts";
import type { PrivateStudyAggregate } from "./private-types.js";
import { toPublicStudyEvent, toPublicStudySnapshot } from "./public-mappers.js";

describe("private-to-public mappers", () => {
  it("never exposes private attachment, scoring, credential, or reasoning fields", () => {
    const canary = "PRIVATE-CANARY-DO-NOT-LEAK";
    const objective = objectiveFixture();
    const aggregate: PrivateStudyAggregate = {
      id: randomUUID(),
      version: 2,
      lifecycle: "active",
      episodePhase: "checking",
      learnerGoal: "Understand the mechanism",
      confirmedQuestion: "Why does the rate change?",
      objectives: [{
        contract: objective,
        evidenceState: "learning",
        retentionStage: "not_scheduled",
        supportedFacetIds: [],
        unresolvedFacetIds: ["reasoning"],
        answerKey: { canary },
        privateRubric: { canary }
      }],
      evidence: [{
        id: randomUUID(),
        objectiveId: objective.id,
        requiredFacet: "reasoning",
        result: "partially_supported",
        scoringStatus: "valid",
        assistanceLevel: "strategy_hint",
        solutionPreviouslyExposed: false,
        contextFamily: "enzyme-rate",
        recordedAt: "2026-07-14T00:00:00.000Z",
        response: canary,
        evaluatorReasoning: canary
      }],
      attachments: [{
        id: randomUUID(),
        mediaKind: "question_screenshot",
        state: "ready",
        width: 1200,
        height: 800,
        localPath: `C:\\private\\${canary}.png`,
        sha256: canary,
        providerFileId: canary,
        credentialFingerprint: canary
      }],
      resources: [],
      layout: null,
      updatedAt: "2026-07-14T00:00:00.000Z",
      providerReasoning: canary,
      cleanupCredentialFingerprint: canary
    };

    const publicSnapshot = toPublicStudySnapshot(aggregate);
    const serialized = JSON.stringify(publicSnapshot);
    expect(serialized).not.toContain(canary);
    const publicKeys = collectKeys(publicSnapshot);
    for (const privateField of ["localPath", "sha256", "providerFileId", "credentialFingerprint", "answerKey", "privateRubric", "providerReasoning", "evaluatorReasoning", "response"]) {
      expect(publicKeys).not.toContain(privateField);
    }
  });

  it("projects a public event without its private payload", () => {
    const canary = "PRIVATE-EVENT-CANARY";
    const publicEvent = toPublicStudyEvent({
      publicEvent: {
        eventId: 1,
        studyId: randomUUID(),
        studyVersion: 1,
        occurredAt: "2026-07-14T00:00:00.000Z",
        kind: "study_created",
        payload: {}
      },
      privatePayload: { localPath: canary, answerKey: canary },
      providerReasoning: canary
    });
    expect(JSON.stringify(publicEvent)).not.toContain(canary);
    expect(collectKeys(publicEvent)).not.toContain("privatePayload");
  });
});

function collectKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(collectKeys);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, nested]) => [key, ...collectKeys(nested)]);
}

function objectiveFixture(): ObjectiveContract {
  return {
    id: randomUUID(),
    studentFriendlyGoal: "Learner can explain how a mechanism changes a rate.",
    discipline: "biology",
    courseLevel: "high school",
    knowledgeType: "conceptual_causal",
    sourceQuestionAlignment: "Directly aligned",
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "reasoning", claim: "Connect mechanism to rate.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"],
    constructRelevantScoringCriteria: [{ id: "mechanism", learnerFacingDescription: "Names the mechanism and its consequence.", facetIds: ["reasoning"] }],
    boundaryCases: [],
    commonErrorHypotheses: [],
    confidenceBasis: "Learner-confirmed question",
    learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
  };
}
