import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  atlasOverviewRetrievalRedaction,
  atlasOverviewLayoutPreferenceSchema,
  createDefaultAtlasOverviewLayoutPreference,
  publicAtlasOverviewProjectionSchema
} from "./atlas-overview.js";

describe("Atlas Overview public contracts", () => {
  it("accepts only the complete generic retrieval redaction shape", () => {
    const studyId = randomUUID();
    const marker = "atlas:retrieval:current";
    const safe = {
      schemaVersion: "atlas-overview.v1",
      studyId,
      studyVersion: 7,
      canonicalEpisodePhase: "checking",
      retrieval: { state: "withheld_for_retrieval", explanation: atlasOverviewRetrievalRedaction.explanation },
      regions: [{ id: atlasOverviewRetrievalRedaction.regionId, title: atlasOverviewRetrievalRedaction.regionTitle, purpose: atlasOverviewRetrievalRedaction.regionPurpose, landmarkIds: [marker], collapsedByDefault: false }],
      landmarks: [{ id: marker, canonicalEntityId: null, kind: "retrieval", regionId: atlasOverviewRetrievalRedaction.regionId, title: atlasOverviewRetrievalRedaction.title, summary: atlasOverviewRetrievalRedaction.summary, status: "redacted", sequence: 0, occurredAt: null, interactionEvidenceEligible: false, actions: [{ kind: "return_to_current", regionId: null }] }],
      edges: [],
      currentLandmarkId: marker,
      actions: [{ kind: "return_to_current", regionId: null }]
    } as const;
    expect(publicAtlasOverviewProjectionSchema.parse(safe)).toEqual(safe);
    expect(publicAtlasOverviewProjectionSchema.safeParse({ ...safe, landmarks: [{ ...safe.landmarks[0], canonicalEntityId: randomUUID() }] }).success).toBe(false);
    expect(publicAtlasOverviewProjectionSchema.safeParse({ ...safe, landmarks: [{ ...safe.landmarks[0], summary: "PRIVATE_RETRIEVAL_CANARY" }] }).success).toBe(false);
    expect(publicAtlasOverviewProjectionSchema.safeParse({ ...safe, landmarks: [{ ...safe.landmarks[0], actions: [{ kind: "open_flow", regionId: null }] }] }).success).toBe(false);
    expect(publicAtlasOverviewProjectionSchema.safeParse({ ...safe, actions: [{ kind: "open_flow", regionId: null }] }).success).toBe(false);
  });

  it("keeps layout identity and limits independent Atlas layout state", () => {
    const preference = createDefaultAtlasOverviewLayoutPreference();
    expect(preference.schemaVersion).toBe("atlas-overview-layout.v1");
    expect(preference).not.toHaveProperty("flowLayoutRevision");
    expect(preference).not.toHaveProperty("camera");
    expect(atlasOverviewLayoutPreferenceSchema.safeParse({ ...preference, schemaVersion: "flow-layout.v1" }).success).toBe(false);
  });
});
