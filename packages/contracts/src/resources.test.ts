import { describe, expect, it } from "vitest";
import {
  publicGroundedResourceSchema,
  publicResourceCollectionSchema,
  publicReviewedMediaSchema,
  resourceCollectionRequestSchema,
  serverIssuedCitationIdSchema
} from "./index.js";

const STUDY_ID = "00000000-0000-4000-8000-000000000801";
const OBJECTIVE_ID = "00000000-0000-4000-8000-000000000802";
const COLLECTION_ID = "00000000-0000-4000-8000-000000000803";
const RESUME_COMMAND_ID = "00000000-0000-4000-8000-000000000804";
const UPDATED_AT = "2026-07-16T12:00:00.000Z";

const reviewedMedia = {
  schemaVersion: "reviewed-media.v1" as const,
  identity: { provider: "youtube" as const, videoId: "dQw4w9WgXcQ" },
  reviewStatus: "reviewed" as const,
  reviewedAt: UPDATED_AT,
  captionStatus: "verified_present" as const,
  semanticAlternative: "A text explanation of the reviewed clip's relevant visual content.",
  targetExplanationClassification: "non_explanatory" as const,
  hookEligible: false,
  embedEligible: true,
  evidenceEligible: false as const
};

function resource(index: number, overrides: Record<string, unknown> = {}) {
  const suffix = String(803 + index).padStart(12, "0");
  return {
    schemaVersion: "grounded-resource.v1",
    id: `00000000-0000-4000-8000-${suffix}`,
    objectiveId: OBJECTIVE_ID,
    citationId: `cite_${String(index).padStart(32, "0")}`,
    kind: "article",
    title: `Grounded resource ${index}`,
    url: `https://example.edu/resources/${index}`,
    sourceLabel: "Example University",
    availability: "unknown",
    availabilityCheckedAt: null,
    recommendationBasis: "This source directly addresses the confirmed objective.",
    reviewedMedia: null,
    evidenceEligible: false,
    ...overrides
  };
}

function collection(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "resource-collection.v1",
    collectionId: COLLECTION_ID,
    resumeBinding: null,
    studyId: STUDY_ID,
    objectiveId: OBJECTIVE_ID,
    status: "complete",
    unavailableReason: null,
    recommendation: null,
    alternatives: [],
    updatedAt: UPDATED_AT,
    evidenceEligible: false,
    ...overrides
  };
}

describe("resource contracts", () => {
  it("exposes only the reviewed-media allowlist", () => {
    expect(publicReviewedMediaSchema.parse(reviewedMedia)).toEqual(reviewedMedia);
    expect(publicReviewedMediaSchema.safeParse({
      ...reviewedMedia,
      reviewerIdentity: "PRIVATE_REVIEWER",
      contentFingerprint: "PRIVATE_HASH",
      sourcePath: "C:\\private\\review.json",
      registryKey: "PRIVATE_REGISTRY_KEY"
    }).success).toBe(false);
    expect(publicReviewedMediaSchema.safeParse({
      ...reviewedMedia,
      identity: { provider: "youtube", videoId: "not-a-video-id" }
    }).success).toBe(false);
    expect(publicReviewedMediaSchema.safeParse({
      ...reviewedMedia,
      identity: { provider: "trusted_local", assetKey: "..\\private\\clip.mp4" }
    }).success).toBe(false);
    expect(publicReviewedMediaSchema.safeParse({ ...reviewedMedia, evidenceEligible: true }).success).toBe(false);
  });

  it("keeps search-discovered video metadata link-only unless reviewed", () => {
    const discoveredVideo = resource(1, { kind: "video" });
    expect(publicGroundedResourceSchema.parse(discoveredVideo).reviewedMedia).toBeNull();

    const reviewedVideo = resource(1, {
      kind: "video",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      reviewedMedia
    });
    expect(publicGroundedResourceSchema.parse(reviewedVideo).reviewedMedia).toEqual(reviewedMedia);
    expect(publicGroundedResourceSchema.safeParse(resource(1, { reviewedMedia })).success).toBe(false);
    expect(publicGroundedResourceSchema.safeParse(resource(1, {
      kind: "video",
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      reviewedMedia
    })).success).toBe(false);
  });

  it("requires constrained HTTPS public URLs", () => {
    for (const url of [
      "http://example.edu/resource",
      "https://user:password@example.edu/resource",
      "https://example.edu:8443/resource",
      "https://example.edu/resource#private-fragment",
      "https://EXAMPLE.edu/resource",
      "https://example.edu:443/resource",
      "https://localhost/resource",
      "https://127.0.0.1/resource",
      "https://[::1]/resource"
    ]) {
      expect(publicGroundedResourceSchema.safeParse(resource(1, { url })).success).toBe(false);
    }
    expect(publicGroundedResourceSchema.safeParse(resource(1, { evidenceEligible: true })).success).toBe(false);
  });

  it("accepts zero-result completeness and caps a recommendation set at three", () => {
    expect(publicResourceCollectionSchema.safeParse(collection()).success).toBe(true);
    expect(publicResourceCollectionSchema.safeParse(collection({
      recommendation: resource(1),
      alternatives: [resource(2), resource(3)]
    })).success).toBe(true);
    expect(publicResourceCollectionSchema.safeParse(collection({
      alternatives: [resource(1), resource(2), resource(3)]
    })).success).toBe(false);
  });

  it("rejects duplicates and cross-objective resources", () => {
    const first = resource(1);
    expect(publicResourceCollectionSchema.safeParse(collection({
      recommendation: first,
      alternatives: [resource(2, { citationId: first.citationId })]
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      recommendation: first,
      alternatives: [resource(2, { id: first.id })]
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      recommendation: first,
      alternatives: [resource(2, { url: first.url })]
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      alternatives: [resource(1, { objectiveId: "00000000-0000-4000-8000-000000000999" })]
    })).success).toBe(false);
  });

  it("exposes results only for complete collections and models unavailability explicitly", () => {
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "searching",
      recommendation: resource(1)
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "unavailable",
      unavailableReason: null
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "unavailable",
      unavailableReason: "model_unavailable"
    })).success).toBe(true);
    expect(publicResourceCollectionSchema.safeParse(collection({
      unavailableReason: "provider_unavailable"
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "not_requested",
      collectionId: COLLECTION_ID
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "not_requested",
      collectionId: null
    })).success).toBe(true);
  });

  it("exposes only a strict sanitized resume binding for nonterminal operations", () => {
    const resumeBinding = { commandId: RESUME_COMMAND_ID, expectedStudyVersion: 4 };
    for (const status of ["awaiting_confirmation", "searching", "synthesizing", "blocked_auth", "unknown_outcome"] as const) {
      expect(publicResourceCollectionSchema.safeParse(collection({ status, resumeBinding })).success).toBe(true);
      expect(publicResourceCollectionSchema.safeParse(collection({ status, resumeBinding: null })).success).toBe(false);
    }
    expect(publicResourceCollectionSchema.safeParse(collection({ resumeBinding })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "awaiting_confirmation",
      resumeBinding: { ...resumeBinding, normalizedTopic: "PRIVATE_QUERY_CANARY" }
    })).success).toBe(false);
    expect(publicResourceCollectionSchema.safeParse(collection({
      status: "awaiting_confirmation",
      resumeBinding: { commandId: "not-a-uuid", expectedStudyVersion: 4 }
    })).success).toBe(false);
  });

  it("accepts only server-owned resource request inputs", () => {
    const request = {
      commandId: "00000000-0000-4000-8000-000000000901",
      expectedStudyVersion: 4,
      objectiveId: OBJECTIVE_ID,
      proConfirmationNonce: "00000000-0000-4000-8000-000000000902"
    };
    expect(resourceCollectionRequestSchema.parse(request)).toEqual(request);

    for (const forbidden of [
      "query",
      "rawQuestion",
      "coachText",
      "screenshot",
      "attempt",
      "localPath",
      "sha256",
      "providerFileId",
      "privateHistory"
    ]) {
      expect(resourceCollectionRequestSchema.safeParse({ ...request, [forbidden]: "PRIVATE_CANARY" }).success).toBe(false);
    }
  });

  it("recognizes only server-issued citation identifiers", () => {
    expect(serverIssuedCitationIdSchema.safeParse(`cite_${"a".repeat(32)}`).success).toBe(true);
    for (const citationId of ["citation_123", "cite_ABCDEF", `cite_${"a".repeat(31)}`, `cite_${"g".repeat(32)}`]) {
      expect(serverIssuedCitationIdSchema.safeParse(citationId).success).toBe(false);
    }
  });
});
