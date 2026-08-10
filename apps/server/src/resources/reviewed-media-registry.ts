import { publicReviewedMediaSchema, type PublicReviewedMedia } from "@atlas/contracts";
import { z } from "zod";
import type { YouTubeVideoIdentity } from "./youtube-identity.js";

const trustedLocalAssetKeySchema = z.string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "Trusted-local identities must be exact registry asset keys");
const youtubeVideoIdSchema = z.string()
  .regex(/^[A-Za-z0-9_-]{11}$/, "YouTube identities require one exact video ID");
const sha256FingerprintSchema = z.string()
  .regex(/^[0-9a-f]{64}$/, "Reviewed content fingerprints must be lowercase SHA256 values");

const privateReviewedSourceIdentitySchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("trusted_local"),
    assetKey: trustedLocalAssetKeySchema
  }).strict(),
  z.object({
    provider: z.literal("youtube"),
    videoId: youtubeVideoIdSchema,
    canonicalWatchUrl: z.string().url().max(2_048)
  }).strict()
]);

export const privateReviewedMediaRecordSchema = z.object({
  schemaVersion: z.literal("reviewed-media-registry.v1"),
  registryKey: z.string().trim().min(1).max(180).regex(/^[a-z0-9][a-z0-9:._-]*$/),
  reviewerIdentity: z.string().trim().min(1).max(180),
  reviewedAt: z.string().datetime({ offset: true }),
  sourceIdentity: privateReviewedSourceIdentitySchema,
  sourcePaths: z.array(z.string().trim().min(1).max(2_048)).min(1).max(4),
  sha256Fingerprint: sha256FingerprintSchema,
  captionStatus: z.enum(["verified_present", "verified_absent", "not_applicable", "unknown"]),
  semanticAlternative: z.string().trim().min(1).max(4_000),
  targetExplanationClassification: z.enum(["non_explanatory", "contains_target_explanation"]),
  hookEligible: z.boolean(),
  embedEligible: z.boolean()
}).strict().superRefine((record, context) => {
  if (record.hookEligible && record.targetExplanationClassification !== "non_explanatory") {
    context.addIssue({
      code: "custom",
      path: ["hookEligible"],
      message: "Media containing the target explanation cannot be Hook eligible"
    });
  }

  if (record.sourceIdentity.provider === "trusted_local") {
    if (record.embedEligible) {
      context.addIssue({
        code: "custom",
        path: ["embedEligible"],
        message: "Trusted-local media is rendered locally and cannot authorize an external embed"
      });
    }
    return;
  }

  const expectedWatchUrl = canonicalYouTubeWatchUrl(record.sourceIdentity.videoId);
  if (record.sourceIdentity.canonicalWatchUrl !== expectedWatchUrl) {
    context.addIssue({
      code: "custom",
      path: ["sourceIdentity", "canonicalWatchUrl"],
      message: "Reviewed YouTube identities must use the exact normalized watch URL"
    });
  }
  if (record.sourcePaths.length !== 1 || record.sourcePaths[0] !== expectedWatchUrl) {
    context.addIssue({
      code: "custom",
      path: ["sourcePaths"],
      message: "A reviewed YouTube source path must match the normalized source identity exactly"
    });
  }
});

export type PrivateReviewedMediaRecord = z.infer<typeof privateReviewedMediaRecordSchema>;

export interface TrustedLocalHookReviewLookup {
  readonly provider: "trusted_local";
  readonly assetKey: string;
}

export interface ReviewedMediaResolver {
  resolveLocalHookAuthority(identity: TrustedLocalHookReviewLookup): PublicReviewedMedia | null;
  resolveYouTubeReview(identity: YouTubeVideoIdentity): PublicReviewedMedia | null;
}

const trustedLocalHookReviewLookupSchema = z.object({
  provider: z.literal("trusted_local"),
  assetKey: trustedLocalAssetKeySchema
}).strict();

const normalizedYouTubeIdentitySchema = z.object({
  videoId: youtubeVideoIdSchema,
  canonicalWatchUrl: z.string().url().max(2_048)
}).strict().superRefine((identity, context) => {
  if (identity.canonicalWatchUrl !== canonicalYouTubeWatchUrl(identity.videoId)) {
    context.addIssue({
      code: "custom",
      path: ["canonicalWatchUrl"],
      message: "YouTube embed authority requires an exact normalized identity"
    });
  }
});

const TRUSTED_LOCAL_SOURCE_PATHS = Object.freeze([
  "apps/web/src/trusted-local-media.tsx",
  "packages/pedagogy/src/hook-fixtures.ts"
]);
const TRUSTED_LOCAL_SOURCE_SHA256 = "5916b8e27e4587201dec5bf887379a020d307b3a55d3fbd0f705a6c52f279d8b";
const CYCLE_10_REVIEWER_IDENTITY = "adaptive-learning-atlas-cycle-10-content-review";
const CYCLE_10_REVIEWED_AT = "2026-07-15T01:52:24.000Z";

export const sourceControlledTrustedLocalReviews: readonly PrivateReviewedMediaRecord[] = Object.freeze([
  localCycle10Review(
    "flow-hook-quantitative_procedural-v1",
    "Two equal sides of a balance remain level after the same visible change marker is added to both sides; covered values and the outcome remain withheld."
  ),
  localCycle10Review(
    "flow-hook-conceptual_causal-v1",
    "Two matched systems are shown before and after one condition changes; both outcomes remain covered and no causal mechanism is supplied."
  ),
  localCycle10Review(
    "flow-hook-data_inquiry-v1",
    "Two matched trial tables show raw inputs and observations without a trend line, conclusion, or mechanism."
  ),
  localCycle10Review(
    "flow-hook-spatial_structural-v1",
    "Two orientations of the same labeled structure preserve visible connections while apparent directions change; no target explanation is supplied."
  )
]);

export const sourceControlledExternalReviews: readonly PrivateReviewedMediaRecord[] = Object.freeze([]);

const sourceControlledReviewedMediaRecords: readonly PrivateReviewedMediaRecord[] = Object.freeze([
  ...sourceControlledTrustedLocalReviews,
  ...sourceControlledExternalReviews
]);

export const reviewedMediaResolver = createReviewedMediaResolver(sourceControlledReviewedMediaRecords);

export function createReviewedMediaResolver(
  sourceRecords: readonly PrivateReviewedMediaRecord[]
): ReviewedMediaResolver {
  const records = sourceRecords.map((record) => privateReviewedMediaRecordSchema.parse(record));
  assertUniqueRecords(records);

  return Object.freeze({
    resolveLocalHookAuthority(identity: TrustedLocalHookReviewLookup): PublicReviewedMedia | null {
      const parsed = trustedLocalHookReviewLookupSchema.safeParse(identity);
      if (!parsed.success) return null;

      const record = records.find((candidate) => (
        candidate.sourceIdentity.provider === "trusted_local"
        && candidate.sourceIdentity.assetKey === parsed.data.assetKey
        && sameSourcePaths(candidate.sourcePaths, TRUSTED_LOCAL_SOURCE_PATHS)
        && candidate.sha256Fingerprint === TRUSTED_LOCAL_SOURCE_SHA256
      ));
      if (
        !record
        || !record.hookEligible
        || record.targetExplanationClassification !== "non_explanatory"
      ) return null;
      return mapReviewedMediaRecordToPublic(record);
    },

    resolveYouTubeReview(identity: YouTubeVideoIdentity): PublicReviewedMedia | null {
      const parsed = normalizedYouTubeIdentitySchema.safeParse(identity);
      if (!parsed.success) return null;

      const record = records.find((candidate) => (
        candidate.sourceIdentity.provider === "youtube"
        && candidate.sourceIdentity.videoId === parsed.data.videoId
        && candidate.sourceIdentity.canonicalWatchUrl === parsed.data.canonicalWatchUrl
        && candidate.sourcePaths.length === 1
        && candidate.sourcePaths[0] === parsed.data.canonicalWatchUrl
      ));
      return record ? mapReviewedMediaRecordToPublic(record) : null;
    }
  });
}

export function mapReviewedMediaRecordToPublic(record: PrivateReviewedMediaRecord): PublicReviewedMedia {
  const validated = privateReviewedMediaRecordSchema.parse(record);
  const identity = validated.sourceIdentity.provider === "trusted_local"
    ? { provider: "trusted_local" as const, assetKey: validated.sourceIdentity.assetKey }
    : { provider: "youtube" as const, videoId: validated.sourceIdentity.videoId };

  return publicReviewedMediaSchema.parse({
    schemaVersion: "reviewed-media.v1",
    identity,
    reviewStatus: "reviewed",
    reviewedAt: validated.reviewedAt,
    captionStatus: validated.captionStatus,
    semanticAlternative: validated.semanticAlternative,
    targetExplanationClassification: validated.targetExplanationClassification,
    hookEligible: validated.hookEligible,
    embedEligible: validated.embedEligible,
    evidenceEligible: false
  });
}

function localCycle10Review(assetKey: string, semanticAlternative: string): PrivateReviewedMediaRecord {
  return privateReviewedMediaRecordSchema.parse({
    schemaVersion: "reviewed-media-registry.v1",
    registryKey: `cycle-10:trusted-local:${assetKey}`,
    reviewerIdentity: CYCLE_10_REVIEWER_IDENTITY,
    reviewedAt: CYCLE_10_REVIEWED_AT,
    sourceIdentity: { provider: "trusted_local", assetKey },
    sourcePaths: [...TRUSTED_LOCAL_SOURCE_PATHS],
    sha256Fingerprint: TRUSTED_LOCAL_SOURCE_SHA256,
    captionStatus: "not_applicable",
    semanticAlternative,
    targetExplanationClassification: "non_explanatory",
    hookEligible: true,
    embedEligible: false
  });
}

function assertUniqueRecords(records: readonly PrivateReviewedMediaRecord[]): void {
  const registryKeys = new Set<string>();
  const sourceIdentities = new Set<string>();
  for (const record of records) {
    if (registryKeys.has(record.registryKey)) {
      throw new Error(`Duplicate reviewed-media registry key: ${record.registryKey}`);
    }
    registryKeys.add(record.registryKey);

    const identity = record.sourceIdentity.provider === "trusted_local"
      ? `trusted_local:${record.sourceIdentity.assetKey}`
      : `youtube:${record.sourceIdentity.videoId}:${record.sourceIdentity.canonicalWatchUrl}`;
    if (sourceIdentities.has(identity)) {
      throw new Error(`Duplicate reviewed-media source identity: ${identity}`);
    }
    sourceIdentities.add(identity);
  }
}

function canonicalYouTubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

function sameSourcePaths(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((path, index) => path === right[index]);
}
