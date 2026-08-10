import type { PublicAtlasOverviewProjection } from "@atlas/contracts";

export const ATLAS_OVERVIEW_TEST_FIXTURE_SENTINEL = "ATLAS_OVERVIEW_100_NODE_TEST_FIXTURE_ONLY";

export function atlasOverview100NodeFixture(studyId: string): PublicAtlasOverviewProjection {
  const landmarks = Array.from({ length: 100 }, (_, index): PublicAtlasOverviewProjection["landmarks"][number] => {
    const id = `atlas:${index % 10 === 0 ? "interactive" : "instruction"}:node-${index.toString().padStart(3, "0")}`;
    return {
      id,
      canonicalEntityId: `node-${index.toString().padStart(3, "0")}`,
      kind: index % 10 === 0 ? "interactive" : "instruction",
      regionId: index === 99 ? "current-path" : index % 10 === 0 ? "explore" : "history",
      title: index === 99 ? "Current transfer task" : `Durable landmark ${index + 1}`,
      summary: index % 10 === 0 ? "Optional validated interaction · not evidence" : "Completed canonical learning waypoint.",
      status: index === 99 ? "active" : index % 10 === 0 ? "non_evidentiary" : "complete",
      sequence: index,
      occurredAt: new Date(Date.UTC(2026, 6, 1, 0, index)).toISOString(),
      interactionEvidenceEligible: false,
      actions: index === 99 ? [{ kind: "return_to_current", regionId: null }] : []
    };
  });
  const bySequence = new Map(landmarks.map((landmark) => [landmark.sequence, landmark]));
  const edges = landmarks.slice(1).map((landmark, index) => ({
    id: `atlas-edge:continues:${bySequence.get(index)!.id}:${landmark.id}`,
    from: bySequence.get(index)!.id,
    to: landmark.id,
    relationship: "continues" as const
  }));
  return {
    schemaVersion: "atlas-overview.v1",
    studyId,
    studyVersion: 4,
    canonicalEpisodePhase: "teaching",
    retrieval: { state: "available" },
    regions: [
      { id: "current-path", title: "Current learning trail", purpose: "Current canonical work.", landmarkIds: landmarks.filter((landmark) => landmark.regionId === "current-path").map((landmark) => landmark.id), collapsedByDefault: false },
      { id: "history", title: "Completed field history", purpose: "Completed canonical learning history.", landmarkIds: landmarks.filter((landmark) => landmark.regionId === "history").map((landmark) => landmark.id), collapsedByDefault: true },
      { id: "explore", title: "Explore", purpose: "Optional non-evidentiary interactives.", landmarkIds: landmarks.filter((landmark) => landmark.regionId === "explore").map((landmark) => landmark.id), collapsedByDefault: true }
    ],
    landmarks,
    edges,
    currentLandmarkId: landmarks[99]!.id,
    actions: [
      { kind: "return_to_current", regionId: null },
      { kind: "open_guided", regionId: null },
      { kind: "open_outline", regionId: null },
      { kind: "open_flow", regionId: null },
      { kind: "fit_current", regionId: null },
      { kind: "home", regionId: null }
    ]
  };
}
