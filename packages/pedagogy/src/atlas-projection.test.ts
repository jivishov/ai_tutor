import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PublicStudySnapshot } from "@atlas/contracts";
import { deriveAtlasOverviewProjection, deriveAtlasProjection, type AtlasOverviewProjectionRecord } from "./atlas-projection.js";

describe("derived atlas projection", () => {
  it("recreates semantic nodes from the canonical public snapshot", () => {
    const studyId = randomUUID();
    const objectiveId = randomUUID();
    const snapshot: PublicStudySnapshot = {
      id: studyId,
      version: 3,
      lifecycle: "active",
      episodePhase: "teaching",
      learnerGoal: "Understand the relationship",
      confirmedQuestion: "How does force affect acceleration?",
      objectives: [{
        contract: {
          id: objectiveId,
          studentFriendlyGoal: "Learner can relate net force, mass, and acceleration.",
          discipline: "physics",
          courseLevel: "high school",
          knowledgeType: "quantitative_procedural",
          sourceQuestionAlignment: "Direct",
          role: "target",
          requiredStatus: "required",
          prerequisites: [],
          requiredEvidenceFacets: [{ id: "relationship", claim: "Relate variables.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
          acceptableTaskModels: ["constructed_response", "transfer"],
          constructRelevantScoringCriteria: [{ id: "variables", learnerFacingDescription: "Explains how variables covary.", facetIds: ["relationship"] }],
          boundaryCases: [],
          commonErrorHypotheses: [],
          confidenceBasis: "Confirmed source",
          learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
        },
        evidenceState: "learning",
        retentionStage: "not_scheduled",
        supportedFacetIds: [],
        unresolvedFacetIds: ["relationship"]
      }],
      evidence: [],
      attachments: [],
      resources: [],
      layout: null,
      updatedAt: "2026-07-14T00:00:00.000Z"
    };
    const projection = deriveAtlasProjection(snapshot);
    expect(projection.studyVersion).toBe(3);
    expect(projection.nodes.map(({ kind }) => kind)).toEqual(["source", "objective"]);
    expect(projection.edges).toHaveLength(1);
    const movedProjection = deriveAtlasProjection({
      ...snapshot,
      layout: { nodePositions: { [objectiveId]: { x: 800, y: 200 } }, collapsedNodeIds: [], selectedView: "atlas", viewport: { x: 10, y: 20, zoom: 1.2 } }
    });
    expect(movedProjection).toEqual(projection);
  });
});

describe("Atlas Overview projection", () => {
  it("is deterministic for a real 100-landmark history and never treats interactions as evidence", () => {
    const studyId = randomUUID();
    const records: AtlasOverviewProjectionRecord[] = Array.from({ length: 100 }, (_, index) => ({
      canonicalKey: `instruction:${index.toString().padStart(3, "0")}`,
      canonicalEntityId: `node-${index.toString().padStart(3, "0")}`,
      kind: index % 10 === 0 ? "interactive" : "instruction",
      regionId: index === 99 ? "current-path" : index % 10 === 0 ? "explore" : "history",
      title: `Landmark ${index}`,
      summary: index % 10 === 0 ? "Optional interaction · not evidence" : "Completed canonical waypoint",
      status: index % 10 === 0 ? "non_evidentiary" : "complete",
      sequence: index,
      occurredAt: new Date(Date.UTC(2026, 6, 1, 0, index)).toISOString()
    }));
    const input = {
      studyId,
      studyVersion: 100,
      canonicalEpisodePhase: "teaching" as const,
      retrievalWithheld: false,
      records: [...records].reverse(),
      relationships: records.slice(1).map((record, index) => ({ fromCanonicalKey: records[index]!.canonicalKey, toCanonicalKey: record.canonicalKey, relationship: "continues" as const })),
      currentCanonicalKey: "instruction:099"
    };
    const first = deriveAtlasOverviewProjection(input);
    const second = deriveAtlasOverviewProjection({ ...input, records: [...input.records].reverse(), relationships: [...input.relationships].reverse() });
    expect(second).toEqual(first);
    expect(first.landmarks).toHaveLength(100);
    expect(first.landmarks.filter((landmark) => landmark.kind === "interactive").every((landmark) => landmark.status === "non_evidentiary" && !landmark.interactionEvidenceEligible)).toBe(true);
    expect(first.currentLandmarkId).toBe("atlas:instruction:node-099");
  });

  it("redacts every historical identity and edge during uncued delayed retrieval", () => {
    const projection = deriveAtlasOverviewProjection({
      studyId: randomUUID(),
      studyVersion: 12,
      canonicalEpisodePhase: "checking",
      retrievalWithheld: true,
      records: [],
      relationships: [],
      currentCanonicalKey: null
    });
    expect(projection.landmarks).toHaveLength(1);
    expect(projection.landmarks[0]).toMatchObject({ kind: "retrieval", canonicalEntityId: null, status: "redacted" });
    expect(projection.edges).toEqual([]);
    expect(JSON.stringify({ landmarks: projection.landmarks, edges: projection.edges })).not.toMatch(/source:|objective:|instruction:|evidence:|coach:|resource:|interactive:/);
  });
});
