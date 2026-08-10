import { z } from "zod";
import { publicStudyEventSchema } from "./public.js";

export const providerOperationKindSchema = z.enum([
  "intake_analysis",
  "objective_proposal",
  "diagnostic_probe",
  "instruction_episode",
  "guided_practice",
  "different_example",
  "source_solution",
  "assessment_item_generation",
  "criterion_evaluation",
  "remediation_generation",
  "contextual_coaching",
  "resource_search",
  "resource_synthesis",
  "simulation_spec_generation"
]);

export const publicProviderJobStatusSchema = z.enum([
  "queued",
  "awaiting_confirmation",
  "running",
  "succeeded",
  "failed",
  "canceled",
  "blocked_auth",
  "unknown_outcome",
  "superseded"
]);

export const publicProviderFailureSchema = z.object({
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(500)
}).strict();

export const publicProviderJobSchema = z.object({
  id: z.string().uuid(),
  studyId: z.string().uuid(),
  operationKind: providerOperationKindSchema,
  status: publicProviderJobStatusSchema,
  predecessorJobId: z.string().uuid().nullable(),
  possibleDuplicateCost: z.boolean(),
  error: publicProviderFailureSchema.nullable(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true })
}).strict();

export const publicProviderAuthorizationChallengeSchema = z.object({
  jobId: z.string().uuid(),
  nonce: z.string().uuid(),
  expiresAt: z.string().datetime({ offset: true }),
  operationKind: providerOperationKindSchema,
  model: z.string().min(1),
  effort: z.string().min(1),
  mode: z.literal("pro"),
  catalogRevision: z.string().min(1),
  possibleDuplicateCost: z.boolean()
}).strict();

export const publicStreamEventSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.number().int().positive(),
    kind: z.literal("domain"),
    studyId: z.string().uuid(),
    studyVersion: z.number().int().nonnegative(),
    occurredAt: z.string().datetime({ offset: true }),
    event: publicStudyEventSchema
  }).strict(),
  z.object({
    id: z.number().int().positive(),
    kind: z.literal("provider_job"),
    studyId: z.string().uuid(),
    studyVersion: z.number().int().nonnegative(),
    occurredAt: z.string().datetime({ offset: true }),
    job: publicProviderJobSchema
  }).strict()
]);

export const providerJobCancellationRequestSchema = z.object({
  commandId: z.string().uuid()
}).strict();

export const providerJobRetryRequestSchema = z.object({
  commandId: z.string().uuid(),
  learnerApprovedPossibleDuplicateCost: z.literal(true)
}).strict();

export type ProviderOperationKind = z.infer<typeof providerOperationKindSchema>;
export type PublicProviderJobStatus = z.infer<typeof publicProviderJobStatusSchema>;
export type PublicProviderJob = z.infer<typeof publicProviderJobSchema>;
export type PublicProviderAuthorizationChallenge = z.infer<typeof publicProviderAuthorizationChallengeSchema>;
export type PublicStreamEvent = z.infer<typeof publicStreamEventSchema>;
