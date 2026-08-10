import { z } from "zod";
import {
  episodePhaseSchema,
  evidenceResultSchema,
  objectiveContractSchema,
  objectiveEvidenceStateSchema,
  retentionStageSchema,
  scoringStatusSchema,
  studyLifecycleSchema
} from "./domain.js";
import { presentationPreferenceSchema } from "./flow.js";

export const publicAttachmentRefSchema = z.object({
  id: z.string().uuid(),
  mediaKind: z.literal("question_screenshot"),
  state: z.enum(["staged", "ready", "deleting", "cleanup_pending"]),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable()
}).strict();

export const publicResourceSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  url: z.string().url(),
  sourceLabel: z.string().min(1),
  citationId: z.string().min(1),
  availability: z.enum(["available", "unavailable"]),
  recommendationBasis: z.string().min(1)
}).strict();

export const publicEvidenceSummarySchema = z.object({
  id: z.string().uuid(),
  objectiveId: z.string().uuid(),
  requiredFacet: z.string().min(1),
  result: evidenceResultSchema,
  scoringStatus: scoringStatusSchema,
  independent: z.boolean(),
  contextFamily: z.string().min(1),
  recordedAt: z.string().datetime({ offset: true })
}).strict();

export const publicObjectiveStateSchema = z.object({
  contract: objectiveContractSchema,
  evidenceState: objectiveEvidenceStateSchema,
  retentionStage: retentionStageSchema,
  supportedFacetIds: z.array(z.string().min(1)),
  unresolvedFacetIds: z.array(z.string().min(1))
}).strict().superRefine((state, context) => {
  const scheduledOrPassed = ["review_due_1", "review_1_demonstrated", "review_due_2", "demonstrated_after_delay"].includes(state.retentionStage);
  if (scheduledOrPassed && state.evidenceState !== "demonstrated_now") {
    context.addIssue({ code: "custom", path: ["retentionStage"], message: "Delayed review requires immediate demonstration first" });
  }
  if (state.retentionStage === "review_failed" && state.evidenceState !== "needs_revisit") {
    context.addIssue({ code: "custom", path: ["evidenceState"], message: "A failed delayed review reopens the objective" });
  }
});

export const atlasLayoutPreferencesSchema = z.object({
  nodePositions: z.record(z.string().min(1), z.object({ x: z.number().finite(), y: z.number().finite() })),
  collapsedNodeIds: z.array(z.string().min(1)),
  selectedView: z.enum(["guided", "atlas", "outline"]),
  viewport: z.object({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().positive().max(4) })
}).strict();

export const publicStudySnapshotSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().nonnegative(),
  lifecycle: studyLifecycleSchema,
  episodePhase: episodePhaseSchema,
  learnerGoal: z.string().nullable(),
  confirmedQuestion: z.string().nullable(),
  objectives: z.array(publicObjectiveStateSchema),
  evidence: z.array(publicEvidenceSummarySchema),
  attachments: z.array(publicAttachmentRefSchema),
  resources: z.array(publicResourceSchema),
  layout: atlasLayoutPreferencesSchema.nullable(),
  updatedAt: z.string().datetime({ offset: true })
}).strict();

const eventBase = z.object({
  eventId: z.number().int().positive(),
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  occurredAt: z.string().datetime({ offset: true })
}).strict();

export const publicStudyEventSchema = z.discriminatedUnion("kind", [
  eventBase.extend({ kind: z.literal("study_created"), payload: z.object({}).strict() }),
  eventBase.extend({ kind: z.literal("source_revision_added"), payload: z.object({ sourceRevisionId: z.string().uuid() }).strict() }),
  eventBase.extend({ kind: z.literal("source_analysis_updated"), payload: z.object({ sourceRevisionId: z.string().uuid(), status: z.enum(["cancelled", "failed", "superseded"]) }).strict() }),
  eventBase.extend({ kind: z.literal("source_confirmed"), payload: z.object({ sourceRevisionId: z.string().uuid() }).strict() }),
  eventBase.extend({ kind: z.literal("diagnostic_updated"), payload: z.object({ diagnosticId: z.string().uuid(), status: z.enum(["awaiting_response", "routed", "skipped"]), probesUsed: z.number().int().min(0).max(3) }).strict() }),
  eventBase.extend({ kind: z.literal("instruction_plan_created"), payload: z.object({ planId: z.string().uuid(), objectiveId: z.string().uuid() }).strict() }),
  eventBase.extend({ kind: z.literal("instruction_step_updated"), payload: z.object({ planId: z.string().uuid(), stepId: z.string().uuid(), status: z.enum(["locked", "ready", "complete", "skipped", "paused"]), assistanceLevel: z.enum(["independent", "prompt_only", "strategy_hint", "worked_step", "solution_exposed"]) }).strict() }),
  eventBase.extend({ kind: z.literal("instruction_plan_paused"), payload: z.object({ planId: z.string().uuid(), reason: z.enum(["pause", "enough_for_now"]) }).strict() }),
  eventBase.extend({ kind: z.literal("assessment_started"), payload: z.object({ assessmentId: z.string().uuid(), objectiveId: z.string().uuid() }).strict() }),
  eventBase.extend({ kind: z.literal("assessment_item_evaluated"), payload: z.object({ assessmentId: z.string().uuid(), itemId: z.string().uuid(), evidenceId: z.string().uuid(), result: evidenceResultSchema, scoringStatus: scoringStatusSchema }).strict() }),
  eventBase.extend({ kind: z.literal("assessment_hint_requested"), payload: z.object({ assessmentId: z.string().uuid(), itemId: z.string().uuid(), assistanceLevel: z.enum(["prompt_only", "strategy_hint"]) }).strict() }),
  eventBase.extend({ kind: z.literal("evaluation_challenged"), payload: z.object({ assessmentId: z.string().uuid(), itemId: z.string().uuid(), evidenceId: z.string().uuid(), resolution: z.enum(["reevaluate", "replace"]) }).strict() }),
  eventBase.extend({ kind: z.literal("remediation_started"), payload: z.object({ assessmentId: z.string().uuid(), remediationId: z.string().uuid(), cycleNumber: z.number().int().min(1).max(3) }).strict() }),
  eventBase.extend({ kind: z.literal("remediation_completed"), payload: z.object({ assessmentId: z.string().uuid(), remediationId: z.string().uuid(), nextRoundNumber: z.number().int().positive() }).strict() }),
  eventBase.extend({ kind: z.literal("objective_proposed"), payload: z.object({ objective: objectiveContractSchema }).strict() }),
  eventBase.extend({ kind: z.literal("prerequisite_promoted"), payload: z.object({ objectiveId: z.string().uuid() }).strict() }),
  eventBase.extend({ kind: z.literal("evidence_recorded"), payload: z.object({ evidence: publicEvidenceSummarySchema }).strict() }),
  eventBase.extend({ kind: z.literal("objective_state_changed"), payload: z.object({ objectiveId: z.string().uuid(), state: objectiveEvidenceStateSchema }).strict() }),
  eventBase.extend({ kind: z.literal("episode_phase_changed"), payload: z.object({ phase: episodePhaseSchema }).strict() }),
  eventBase.extend({ kind: z.literal("retention_scheduled"), payload: z.object({ objectiveId: z.string().uuid(), stage: retentionStageSchema, dueAt: z.string().datetime({ offset: true }) }).strict() }),
  eventBase.extend({ kind: z.literal("confidence_judgment_recorded"), payload: z.object({ assessmentId: z.string().uuid() }).strict() }),
  eventBase.extend({ kind: z.literal("coach_exchange_added"), payload: z.object({ exchangeId: z.string().uuid(), objectiveId: z.string().uuid(), ownerEntityId: z.string().min(1), assistanceLevel: z.enum(["independent", "prompt_only", "strategy_hint", "worked_step", "solution_exposed"]), freshTaskRequired: z.boolean() }).strict() }),
  eventBase.extend({ kind: z.literal("layout_preferences_changed"), payload: z.object({}).strict() }),
  eventBase.extend({ kind: z.literal("presentation_preferences_changed"), payload: z.object({ preference: presentationPreferenceSchema }).strict() }),
  eventBase.extend({ kind: z.literal("study_lifecycle_changed"), payload: z.object({ lifecycle: studyLifecycleSchema }).strict() })
]);

export const publicFailureSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("validation_failed"), message: z.string(), field: z.string().nullable() }),
  z.object({ code: z.literal("stale_version"), message: z.string(), expectedVersion: z.number().int().nonnegative(), actualVersion: z.number().int().nonnegative() }),
  z.object({ code: z.literal("invalid_transition"), message: z.string(), dimension: z.string() }),
  z.object({ code: z.literal("not_found"), message: z.string(), resource: z.string() }),
  z.object({ code: z.literal("conflict"), message: z.string() })
]);

export type PublicAttachmentRef = z.infer<typeof publicAttachmentRefSchema>;
export type PublicResource = z.infer<typeof publicResourceSchema>;
export type PublicEvidenceSummary = z.infer<typeof publicEvidenceSummarySchema>;
export type PublicObjectiveState = z.infer<typeof publicObjectiveStateSchema>;
export type AtlasLayoutPreferences = z.infer<typeof atlasLayoutPreferencesSchema>;
export type PublicStudySnapshot = z.infer<typeof publicStudySnapshotSchema>;
export type PublicStudyEvent = z.infer<typeof publicStudyEventSchema>;
export type PublicFailure = z.infer<typeof publicFailureSchema>;
