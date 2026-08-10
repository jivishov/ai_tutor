import { z } from "zod";

export const serverIssuedCitationIdSchema = z.string()
  .regex(/^cite_[0-9a-f]{32}$/, "Citation identifiers must use the server-issued citation namespace");

export const publicResourceItemAvailabilitySchema = z.enum([
  "unknown",
  "available",
  "unavailable"
]);

export const publicResourceCollectionStatusSchema = z.enum([
  "not_requested",
  "awaiting_confirmation",
  "searching",
  "synthesizing",
  "blocked_auth",
  "complete",
  "unavailable",
  "failed",
  "canceled",
  "unknown_outcome"
]);

export const publicResourceResumeBindingSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative()
}).strict();

export const publicResourceUnavailableReasonSchema = z.enum([
  "model_unavailable",
  "web_search_unsupported",
  "provider_unavailable"
]);

const trustedLocalAssetKeySchema = z.string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "Trusted local media identities cannot contain paths or URLs");

const youtubeVideoIdSchema = z.string()
  .regex(/^[A-Za-z0-9_-]{11}$/, "YouTube media identities require one validated video identifier");

export const publicReviewedMediaIdentitySchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("trusted_local"),
    assetKey: trustedLocalAssetKeySchema
  }).strict(),
  z.object({
    provider: z.literal("youtube"),
    videoId: youtubeVideoIdSchema
  }).strict()
]);

export const publicReviewedMediaSchema = z.object({
  schemaVersion: z.literal("reviewed-media.v1"),
  identity: publicReviewedMediaIdentitySchema,
  reviewStatus: z.literal("reviewed"),
  reviewedAt: z.string().datetime({ offset: true }),
  captionStatus: z.enum(["verified_present", "verified_absent", "not_applicable", "unknown"]),
  semanticAlternative: z.string().trim().min(1).max(4_000),
  targetExplanationClassification: z.enum(["non_explanatory", "contains_target_explanation"]),
  hookEligible: z.boolean(),
  embedEligible: z.boolean(),
  evidenceEligible: z.literal(false)
}).strict().superRefine((media, context) => {
  if (media.hookEligible && media.targetExplanationClassification !== "non_explanatory") {
    context.addIssue({ code: "custom", path: ["hookEligible"], message: "Only non-explanatory reviewed media can be Hook eligible" });
  }
  if (media.embedEligible && media.identity.provider !== "youtube") {
    context.addIssue({ code: "custom", path: ["embedEligible"], message: "Only reviewed YouTube identities can use the external embed path" });
  }
});

export const publicHttpsResourceUrlSchema = z.string().url().superRefine((value, context) => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    context.addIssue({ code: "custom", message: "Resource URLs must be valid HTTPS URLs" });
    return;
  }
  if (parsed.protocol !== "https:") {
    context.addIssue({ code: "custom", message: "Resource URLs must use HTTPS" });
  }
  if (parsed.toString() !== value) {
    context.addIssue({ code: "custom", message: "Resource URLs must use their normalized HTTPS form" });
  }
  if (parsed.username || parsed.password) {
    context.addIssue({ code: "custom", message: "Resource URLs cannot contain user information" });
  }
  if (parsed.port && parsed.port !== "443") {
    context.addIssue({ code: "custom", message: "Resource URLs cannot use a non-HTTPS port" });
  }
  if (parsed.hash) {
    context.addIssue({ code: "custom", message: "Resource URLs must not contain fragments" });
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    hostname === "localhost"
    || hostname.endsWith(".localhost")
    || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)
    || /^\[[0-9a-f:.]+\]$/i.test(hostname)
  ) {
    context.addIssue({ code: "custom", message: "Resource URLs cannot use localhost or IP-literal hosts" });
  }
});

export const publicGroundedResourceSchema = z.object({
  schemaVersion: z.literal("grounded-resource.v1"),
  id: z.string().uuid(),
  objectiveId: z.string().uuid(),
  citationId: serverIssuedCitationIdSchema,
  kind: z.enum(["article", "video", "reference"]),
  title: z.string().trim().min(1).max(300),
  url: publicHttpsResourceUrlSchema,
  sourceLabel: z.string().trim().min(1).max(160),
  availability: publicResourceItemAvailabilitySchema,
  availabilityCheckedAt: z.string().datetime({ offset: true }).nullable(),
  recommendationBasis: z.string().trim().min(1).max(1_500),
  reviewedMedia: publicReviewedMediaSchema.nullable(),
  evidenceEligible: z.literal(false)
}).strict().superRefine((resource, context) => {
  if (resource.reviewedMedia !== null && resource.kind !== "video") {
    context.addIssue({
      code: "custom",
      path: ["reviewedMedia"],
      message: "Reviewed media identities are reserved for video resources"
    });
  }
  if (
    resource.reviewedMedia?.identity.provider === "youtube"
    && resource.url !== `https://www.youtube.com/watch?v=${resource.reviewedMedia.identity.videoId}`
  ) {
    context.addIssue({
      code: "custom",
      path: ["reviewedMedia", "identity"],
      message: "Reviewed YouTube identity must match the exact normalized resource URL"
    });
  }
});

export const publicResourceCollectionSchema = z.object({
  schemaVersion: z.literal("resource-collection.v1"),
  collectionId: z.string().uuid().nullable(),
  resumeBinding: publicResourceResumeBindingSchema.nullable(),
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  status: publicResourceCollectionStatusSchema,
  unavailableReason: publicResourceUnavailableReasonSchema.nullable(),
  recommendation: publicGroundedResourceSchema.nullable(),
  alternatives: z.array(publicGroundedResourceSchema).max(2),
  updatedAt: z.string().datetime({ offset: true }),
  evidenceEligible: z.literal(false)
}).strict().superRefine((collection, context) => {
  if (collection.status === "not_requested" && collection.collectionId !== null) {
    context.addIssue({ code: "custom", path: ["collectionId"], message: "A resource collection is not issued before a request" });
  }
  if (collection.status !== "not_requested" && collection.collectionId === null) {
    context.addIssue({ code: "custom", path: ["collectionId"], message: "Requested resource collections require a server-issued identifier" });
  }

  const resumable = ["awaiting_confirmation", "searching", "synthesizing", "blocked_auth", "unknown_outcome"].includes(collection.status);
  if (resumable && collection.resumeBinding === null) {
    context.addIssue({ code: "custom", path: ["resumeBinding"], message: "In-progress resource collections require a sanitized resume binding" });
  }
  if (!resumable && collection.resumeBinding !== null) {
    context.addIssue({ code: "custom", path: ["resumeBinding"], message: "Only resumable resource collections can expose a resume binding" });
  }

  const resources = [collection.recommendation, ...collection.alternatives]
    .filter((resource): resource is z.infer<typeof publicGroundedResourceSchema> => resource !== null);
  if (collection.status !== "complete" && resources.length > 0) {
    context.addIssue({ code: "custom", path: ["status"], message: "Only complete resource collections can expose results" });
  }

  if (collection.status === "unavailable" && collection.unavailableReason === null) {
    context.addIssue({ code: "custom", path: ["unavailableReason"], message: "Unavailable resource collections require a typed reason" });
  }
  if (collection.status !== "unavailable" && collection.unavailableReason !== null) {
    context.addIssue({ code: "custom", path: ["unavailableReason"], message: "Unavailable reasons are reserved for unavailable collections" });
  }

  const identifiers = resources.map((resource) => resource.id);
  const citations = resources.map((resource) => resource.citationId);
  const urls = resources.map((resource) => resource.url);
  if (new Set(identifiers).size !== identifiers.length) {
    context.addIssue({ code: "custom", path: ["alternatives"], message: "Resource identifiers must be unique within a collection" });
  }
  if (new Set(citations).size !== citations.length) {
    context.addIssue({ code: "custom", path: ["alternatives"], message: "Citation identifiers must be unique within a collection" });
  }
  if (new Set(urls).size !== urls.length) {
    context.addIssue({ code: "custom", path: ["alternatives"], message: "Resource URLs must be unique within a collection" });
  }
  for (const [index, resource] of resources.entries()) {
    if (resource.objectiveId !== collection.objectiveId) {
      context.addIssue({ code: "custom", path: index === 0 && collection.recommendation ? ["recommendation", "objectiveId"] : ["alternatives", Math.max(0, index - (collection.recommendation ? 1 : 0)), "objectiveId"], message: "Every resource must belong to the collection objective" });
    }
  }
});

export const resourceCollectionRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  objectiveId: z.string().uuid(),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export const resourceCollectionResponseSchema = z.object({
  studyVersion: z.number().int().nonnegative(),
  collection: publicResourceCollectionSchema
}).strict();

export type ServerIssuedCitationId = z.infer<typeof serverIssuedCitationIdSchema>;
export type PublicResourceItemAvailability = z.infer<typeof publicResourceItemAvailabilitySchema>;
export type PublicResourceCollectionStatus = z.infer<typeof publicResourceCollectionStatusSchema>;
export type PublicResourceResumeBinding = z.infer<typeof publicResourceResumeBindingSchema>;
export type PublicResourceUnavailableReason = z.infer<typeof publicResourceUnavailableReasonSchema>;
export type PublicReviewedMediaIdentity = z.infer<typeof publicReviewedMediaIdentitySchema>;
export type PublicReviewedMedia = z.infer<typeof publicReviewedMediaSchema>;
export type PublicGroundedResource = z.infer<typeof publicGroundedResourceSchema>;
export type PublicResourceCollection = z.infer<typeof publicResourceCollectionSchema>;
export type ResourceCollectionRequest = z.infer<typeof resourceCollectionRequestSchema>;
export type ResourceCollectionResponse = z.infer<typeof resourceCollectionResponseSchema>;
