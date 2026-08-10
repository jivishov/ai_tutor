import { z } from "zod";
import { publicAssessmentSessionSchema } from "./assessment.js";
import { diagnosticStateSchema, publicSourceRevisionSchema } from "./intake.js";
import { publicInstructionPlanSchema } from "./instruction.js";
import { atlasLayoutPreferencesSchema, publicObjectiveStateSchema } from "./public.js";
import { presentationPreferenceSchema } from "./flow.js";
import { publicProviderJobSchema, publicProviderJobStatusSchema } from "./provider-operations.js";
import { coachExchangeSchema } from "./coach.js";
import { publicResourceCollectionSchema } from "./resources.js";

export const studyHistoryStatusSchema = z.enum([
  "active",
  "paused",
  "session_goals_demonstrated",
  "review_due",
  "needs_revisit"
]);

export const publicCleanupStatusSchema = z.object({
  localData: z.enum(["present", "removed"]),
  providerCleanup: z.enum(["not_needed", "complete", "pending_key", "retry_pending"])
}).strict();

export const dueReviewSchema = z.object({
  objectiveId: z.string().uuid(),
  reviewNumber: z.union([z.literal(1), z.literal(2)]),
  dueAt: z.string().datetime({ offset: true }),
  overdue: z.boolean(),
  statusLabel: z.enum(["Review due", "Review overdue"])
}).strict();

export const publicStudyHistoryItemSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  status: studyHistoryStatusSchema,
  statusLabel: z.enum(["Active", "Paused", "Session goals demonstrated", "Review due", "Needs revisit"]),
  episodePhase: z.enum(["drafting", "diagnosing", "teaching", "checking", "remediating", "complete", "paused"]),
  dueReview: dueReviewSchema.nullable(),
  cleanup: publicCleanupStatusSchema,
  updatedAt: z.string().datetime({ offset: true })
}).strict();

export const publicJobRecoveryStatusSchema = publicProviderJobStatusSchema;

export const publicStudyRecoverySchema = z.object({
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  phase: z.enum(["intake", "confirmation", "route_selection", "diagnostic", "instruction", "assessment"]),
  presentationPreference: presentationPreferenceSchema.nullable(),
  presentationRevision: z.number().int().nonnegative(),
  sourceRevision: publicSourceRevisionSchema.nullable(),
  diagnostic: diagnosticStateSchema.nullable(),
  instructionPlan: publicInstructionPlanSchema.nullable(),
  assessment: publicAssessmentSessionSchema.nullable(),
  coachExchanges: z.array(coachExchangeSchema),
  resourceCollection: publicResourceCollectionSchema.nullable().optional(),
  objectives: z.array(publicObjectiveStateSchema),
  dueReview: dueReviewSchema.nullable(),
  recovery: z.object({
    sourceRevisionCount: z.number().int().nonnegative(),
    episodeCount: z.number().int().nonnegative(),
    attemptCount: z.number().int().nonnegative(),
    evidenceCount: z.number().int().nonnegative(),
    jobStatuses: z.array(publicJobRecoveryStatusSchema),
    jobs: z.array(publicProviderJobSchema),
    generatedArtifactCount: z.number().int().nonnegative(),
    layoutPreferences: atlasLayoutPreferencesSchema.nullable(),
    unknownProviderOutcomeRequiresAction: z.boolean()
  }).strict()
}).strict();

export const lifecycleMutationRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative()
}).strict();

export const startDelayedReviewRequestSchema = lifecycleMutationRequestSchema.extend({
  objectiveId: z.string().uuid(),
  reviewNumber: z.union([z.literal(1), z.literal(2)]),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export type StudyHistoryStatus = z.infer<typeof studyHistoryStatusSchema>;
export type PublicCleanupStatus = z.infer<typeof publicCleanupStatusSchema>;
export type DueReview = z.infer<typeof dueReviewSchema>;
export type PublicStudyHistoryItem = z.infer<typeof publicStudyHistoryItemSchema>;
export type PublicStudyRecovery = z.infer<typeof publicStudyRecoverySchema>;
