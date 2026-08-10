import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createReviewedMediaResolver,
  mapReviewedMediaRecordToPublic,
  reviewedMediaResolver,
  sourceControlledExternalReviews,
  sourceControlledTrustedLocalReviews,
  type PrivateReviewedMediaRecord
} from "./reviewed-media-registry.js";
import { normalizeYouTubeUrl } from "./youtube-identity.js";

const TRUSTED_LOCAL_KEYS = [
  "flow-hook-quantitative_procedural-v1",
  "flow-hook-conceptual_causal-v1",
  "flow-hook-data_inquiry-v1",
  "flow-hook-spatial_structural-v1"
].sort();
const TRUSTED_LOCAL_SOURCE_PATHS = [
  "apps/web/src/trusted-local-media.tsx",
  "packages/pedagogy/src/hook-fixtures.ts"
] as const;
const TRUSTED_LOCAL_SOURCE_SHA256 = "5916b8e27e4587201dec5bf887379a020d307b3a55d3fbd0f705a6c52f279d8b";
const REVIEWED_AT = "2026-07-15T01:52:24.000Z";

describe("reviewed media registry", () => {
  it("contains exactly the four Cycle 10 trusted-local reviews and no production external review", () => {
    expect(sourceControlledExternalReviews).toEqual([]);
    expect(sourceControlledTrustedLocalReviews).toHaveLength(4);
    expect(sourceControlledTrustedLocalReviews.map((record) => (
      record.sourceIdentity.provider === "trusted_local" ? record.sourceIdentity.assetKey : "unexpected"
    )).sort()).toEqual(TRUSTED_LOCAL_KEYS);

    const currentFingerprint = trustedLocalReviewFingerprint();
    expect(currentFingerprint).toBe(TRUSTED_LOCAL_SOURCE_SHA256);

    for (const record of sourceControlledTrustedLocalReviews) {
      expect(record.schemaVersion).toBe("reviewed-media-registry.v1");
      expect(record.sourceIdentity.provider).toBe("trusted_local");
      expect(record.sourcePaths).toEqual(TRUSTED_LOCAL_SOURCE_PATHS);
      expect(record.sha256Fingerprint).toBe(currentFingerprint);
      expect(record.reviewerIdentity).toBe("adaptive-learning-atlas-cycle-10-content-review");
      expect(record.reviewedAt).toBe(REVIEWED_AT);
      expect(record.captionStatus).toBe("not_applicable");
      expect(record.targetExplanationClassification).toBe("non_explanatory");
      expect(record.hookEligible).toBe(true);
      expect(record.embedEligible).toBe(false);
      expect(record.semanticAlternative.length).toBeGreaterThan(0);
    }
  });

  it("requires an exact trusted-local identity backed by the current reviewed source fingerprint", () => {
    const record = sourceControlledTrustedLocalReviews[0];
    if (!record || record.sourceIdentity.provider !== "trusted_local") throw new Error("Missing trusted-local fixture");
    const input = record.sourceIdentity;

    expect(reviewedMediaResolver.resolveLocalHookAuthority(input)?.identity).toEqual(record.sourceIdentity);
    expect(reviewedMediaResolver.resolveLocalHookAuthority({
      ...input,
      assetKey: `${input.assetKey} `
    })).toBeNull();
    expect(reviewedMediaResolver.resolveLocalHookAuthority({
      ...input,
      assetKey: "flow-hook-not-reviewed-v1"
    })).toBeNull();
    const staleFingerprintResolver = createReviewedMediaResolver([{ ...record, sha256Fingerprint: "b".repeat(64) }]);
    expect(staleFingerprintResolver.resolveLocalHookAuthority(input)).toBeNull();

    const changedTemplateFingerprint = trustedLocalReviewFingerprint("\n// Simulated unreviewed Hook-template change.");
    expect(changedTemplateFingerprint).not.toBe(TRUSTED_LOCAL_SOURCE_SHA256);
    const changedTemplateResolver = createReviewedMediaResolver([{
      ...record,
      sha256Fingerprint: changedTemplateFingerprint
    }]);
    expect(changedTemplateResolver.resolveLocalHookAuthority(input)).toBeNull();
  });

  it("maps private records through the exact public allowlist", () => {
    const record = sourceControlledTrustedLocalReviews[0];
    if (!record || record.sourceIdentity.provider !== "trusted_local") throw new Error("Missing trusted-local fixture");
    const publicReview = mapReviewedMediaRecordToPublic(record);

    expect(Object.keys(publicReview).sort()).toEqual([
      "captionStatus",
      "evidenceEligible",
      "embedEligible",
      "hookEligible",
      "identity",
      "reviewStatus",
      "reviewedAt",
      "schemaVersion",
      "semanticAlternative",
      "targetExplanationClassification"
    ].sort());
    expect(Object.keys(publicReview.identity).sort()).toEqual(["assetKey", "provider"]);
    expect(publicReview.evidenceEligible).toBe(false);

    const serialized = JSON.stringify(publicReview);
    for (const forbiddenProperty of [
      "registryKey",
      "reviewerIdentity",
      "sourcePaths",
      "sha256Fingerprint"
    ]) {
      expect(serialized).not.toContain(forbiddenProperty);
    }
    for (const privateValue of [
      record.schemaVersion,
      record.registryKey,
      record.reviewerIdentity,
      ...record.sourcePaths,
      record.sha256Fingerprint
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it("authorizes only an exact normalized YouTube identity from an injected reviewed record", () => {
    const externalRecord = testExternalRecord();
    const resolver = createReviewedMediaResolver([externalRecord]);
    const normalized = normalizeYouTubeUrl("https://youtu.be/dQw4w9WgXcQ");

    const publicReview = resolver.resolveYouTubeReview(normalized);
    expect(publicReview).toMatchObject({
      identity: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
      reviewStatus: "reviewed",
      hookEligible: false,
      evidenceEligible: false
    });
    expect(reviewedMediaResolver.resolveYouTubeReview(normalized)).toBeNull();
    expect(resolver.resolveYouTubeReview({
      ...normalized,
      canonicalWatchUrl: "https://youtu.be/dQw4w9WgXcQ"
    })).toBeNull();
    expect(resolver.resolveYouTubeReview(normalizeYouTubeUrl("https://youtu.be/abcdefghijk"))).toBeNull();

    const linkOnlyResolver = createReviewedMediaResolver([{ ...externalRecord, embedEligible: false }]);
    expect(linkOnlyResolver.resolveYouTubeReview(normalized)).toMatchObject({
      reviewStatus: "reviewed",
      embedEligible: false,
      evidenceEligible: false
    });
  });

  it("rejects contradictory authority and duplicate source-controlled records", () => {
    const localRecord = sourceControlledTrustedLocalReviews[0];
    if (!localRecord) throw new Error("Missing trusted-local fixture");
    expect(() => createReviewedMediaResolver([{ ...localRecord, embedEligible: true }])).toThrow(/cannot authorize an external embed/i);

    const externalRecord = testExternalRecord();
    expect(() => createReviewedMediaResolver([{
      ...externalRecord,
      targetExplanationClassification: "contains_target_explanation",
      hookEligible: true
    }])).toThrow(/cannot be Hook eligible/i);
    expect(() => createReviewedMediaResolver([externalRecord, externalRecord])).toThrow(/duplicate reviewed-media registry key/i);
    expect(() => createReviewedMediaResolver([
      externalRecord,
      { ...externalRecord, registryKey: "test-only:youtube:duplicate-identity" }
    ])).toThrow(/duplicate reviewed-media source identity/i);
  });
});

function testExternalRecord(): PrivateReviewedMediaRecord {
  const canonicalWatchUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  return {
    schemaVersion: "reviewed-media-registry.v1",
    registryKey: "test-only:youtube:dqw4w9wgxcq",
    reviewerIdentity: "test-only-reviewer",
    reviewedAt: "2026-07-16T12:00:00.000Z",
    sourceIdentity: {
      provider: "youtube",
      videoId: "dQw4w9WgXcQ",
      canonicalWatchUrl
    },
    sourcePaths: [canonicalWatchUrl],
    sha256Fingerprint: "f".repeat(64),
    captionStatus: "verified_present",
    semanticAlternative: "A complete semantic alternative for the explicitly reviewed test-only clip.",
    targetExplanationClassification: "non_explanatory",
    hookEligible: false,
    embedEligible: true
  };
}

function trustedLocalReviewFingerprint(templateMutation = ""): string {
  const sources = [
    {
      path: TRUSTED_LOCAL_SOURCE_PATHS[0],
      content: readFileSync(new URL("../../../web/src/trusted-local-media.tsx", import.meta.url), "utf8")
    },
    {
      path: TRUSTED_LOCAL_SOURCE_PATHS[1],
      content: `${readFileSync(new URL("../../../../packages/pedagogy/src/hook-fixtures.ts", import.meta.url), "utf8")}${templateMutation}`
    }
  ];
  const fingerprint = createHash("sha256");
  for (const source of sources) {
    fingerprint.update(source.path).update("\0").update(source.content.replace(/\r\n/gu, "\n")).update("\0");
  }
  return fingerprint.digest("hex");
}
