import { z } from "zod";

export const studyLifecycleSchema = z.enum(["active", "resetting", "deleted"]);
export const episodePhaseSchema = z.enum(["drafting", "diagnosing", "teaching", "checking", "remediating", "complete", "paused"]);
export const objectiveEvidenceStateSchema = z.enum(["unassessed", "learning", "demonstrated_now", "needs_revisit"]);
export const retentionStageSchema = z.enum([
  "not_scheduled",
  "review_due_1",
  "review_1_demonstrated",
  "review_due_2",
  "demonstrated_after_delay",
  "review_failed"
]);
export const jobStatusSchema = z.enum([
  "queued",
  "leased",
  "dispatching",
  "succeeded",
  "failed",
  "cancel_requested",
  "cancelled",
  "blocked_auth",
  "unknown_provider_outcome",
  "superseded"
]);
export const resourceAvailabilitySchema = z.enum(["not_requested", "pending", "available", "unavailable", "failed"]);
export const interactiveAvailabilitySchema = z.enum(["not_requested", "validating", "available", "fallback", "failed"]);
export const objectiveRoleSchema = z.enum(["target", "prerequisite_candidate", "adjacent_optional"]);
export const objectiveRequiredStatusSchema = z.enum(["required", "candidate", "optional"]);
export const disciplineSchema = z.enum(["mathematics", "physics", "chemistry", "biology"]);
export const knowledgeTypeSchema = z.enum(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural"]);
export const taskModelSchema = z.enum([
  "closed_response",
  "constructed_response",
  "worked_completion",
  "self_explanation",
  "transfer",
  "discrimination",
  "investigation"
]);
export const assistanceLevelSchema = z.enum(["independent", "prompt_only", "strategy_hint", "worked_step", "solution_exposed"]);
export const evidenceResultSchema = z.enum(["supported", "partially_supported", "not_yet_supported", "needs_clarification", "unscorable"]);
export const scoringStatusSchema = z.enum(["valid", "ambiguous", "unscorable", "disputed", "evaluator_failed"]);
export const scoringMethodSchema = z.enum(["deterministic", "rubric_constrained_model", "human_review"]);

export const evidenceFacetSchema = z.object({
  id: z.string().min(1),
  claim: z.string().min(1),
  minimumIndependentTasks: z.number().int().min(2).max(8).default(2),
  requiresTransfer: z.boolean().default(false),
  requiresReasoning: z.boolean().default(false)
});

export const scoringCriterionSchema = z.object({
  id: z.string().min(1),
  learnerFacingDescription: z.string().min(1),
  facetIds: z.array(z.string().min(1)).min(1)
});

export const objectiveContractSchema = z.object({
  id: z.string().uuid(),
  studentFriendlyGoal: z.string().startsWith("Learner can "),
  discipline: disciplineSchema,
  courseLevel: z.string().min(1),
  knowledgeType: knowledgeTypeSchema,
  sourceQuestionAlignment: z.string().min(1),
  role: objectiveRoleSchema,
  requiredStatus: objectiveRequiredStatusSchema,
  prerequisites: z.array(z.string().uuid()),
  requiredEvidenceFacets: z.array(evidenceFacetSchema).min(1),
  acceptableTaskModels: z.array(taskModelSchema).min(1),
  constructRelevantScoringCriteria: z.array(scoringCriterionSchema).min(1),
  boundaryCases: z.array(z.string().min(1)),
  commonErrorHypotheses: z.array(z.string().min(1)),
  confidenceBasis: z.string().min(1),
  learnerConfirmedAt: z.string().datetime({ offset: true }).nullable()
}).superRefine((objective, context) => {
  const expected = objective.role === "target" ? "required" : objective.role === "adjacent_optional" ? "optional" : undefined;
  if (expected && objective.requiredStatus !== expected) {
    context.addIssue({ code: "custom", path: ["requiredStatus"], message: `${objective.role} objectives must be ${expected}` });
  }
  if (objective.role === "prerequisite_candidate" && !["candidate", "required"].includes(objective.requiredStatus)) {
    context.addIssue({ code: "custom", path: ["requiredStatus"], message: "Prerequisite candidates must remain candidate until promoted by evidence" });
  }
});

export const rubricEvidenceSchema = z.object({
  criterionId: z.string().min(1),
  judgment: evidenceResultSchema,
  learnerFacingFeedback: z.string().min(1)
});

export const criterionJudgmentProposalSchema = z.object({
  criterionId: z.string().min(1),
  judgment: evidenceResultSchema,
  learnerFacingFeedback: z.string().min(1),
  evaluatorVersion: z.string().min(1)
}).strict();

export const evidenceRevisionSchema = z.object({
  revision: z.number().int().positive(),
  response: z.string(),
  recordedAt: z.string().datetime({ offset: true })
});

export const evidenceRecordSchema = z.object({
  objectiveId: z.string().uuid(),
  requiredFacet: z.string().min(1),
  taskModel: taskModelSchema,
  contextFamily: z.string().min(1),
  attemptId: z.string().uuid(),
  timestamp: z.string().datetime({ offset: true }),
  response: z.string(),
  assistanceLevel: assistanceLevelSchema,
  solutionPreviouslyExposed: z.boolean(),
  scoringMethod: scoringMethodSchema,
  rubricEvidence: z.array(rubricEvidenceSchema),
  result: evidenceResultSchema,
  scoringStatus: scoringStatusSchema,
  evaluatorProvenance: z.object({ source: z.enum(["deterministic", "model_criterion_judgment", "human_challenge"]), version: z.string().min(1) }),
  revisionHistory: z.array(evidenceRevisionSchema),
  demonstratesTransfer: z.boolean(),
  demonstratesReasoning: z.boolean(),
  contradictsClaim: z.boolean(),
  contradictionResolvedAt: z.string().datetime({ offset: true }).nullable()
});

export const blockingEvidenceRecordSchema = z.object({
  prerequisiteObjectiveId: z.string().uuid(),
  targetObjectiveId: z.string().uuid(),
  attemptId: z.string().uuid(),
  contextFamily: z.string().min(1),
  observedGap: z.boolean(),
  blocksTarget: z.boolean(),
  assistanceLevel: assistanceLevelSchema,
  scoringStatus: scoringStatusSchema,
  observationKind: z.enum(["independent_source_attempt", "discriminating_probe", "provisional_error_hypothesis"]).default("provisional_error_hypothesis"),
  unambiguous: z.boolean().default(false),
  recordedAt: z.string().datetime({ offset: true })
});

export const assessmentBlueprintSchema = z.object({
  objectiveId: z.string().uuid(),
  unresolvedFacetIds: z.array(z.string().min(1)).min(1),
  minimumItems: z.number().int().min(3).max(6),
  maximumItems: z.number().int().min(3).max(8),
  complexEvidenceRationale: z.string().min(1).nullable(),
  stopWhenSufficient: z.literal(true)
}).superRefine((blueprint, context) => {
  if (blueprint.minimumItems > blueprint.maximumItems) context.addIssue({ code: "custom", path: ["minimumItems"], message: "Minimum items cannot exceed maximum items" });
  if (blueprint.maximumItems > 6 && blueprint.complexEvidenceRationale === null) context.addIssue({ code: "custom", path: ["complexEvidenceRationale"], message: "Seven or eight items require a complex evidence rationale" });
});

export type StudyLifecycle = z.infer<typeof studyLifecycleSchema>;
export type EpisodePhase = z.infer<typeof episodePhaseSchema>;
export type ObjectiveEvidenceState = z.infer<typeof objectiveEvidenceStateSchema>;
export type RetentionStage = z.infer<typeof retentionStageSchema>;
export type JobStatus = z.infer<typeof jobStatusSchema>;
export type ResourceAvailability = z.infer<typeof resourceAvailabilitySchema>;
export type InteractiveAvailability = z.infer<typeof interactiveAvailabilitySchema>;
export type ObjectiveRole = z.infer<typeof objectiveRoleSchema>;
export type ObjectiveRequiredStatus = z.infer<typeof objectiveRequiredStatusSchema>;
export type TaskModel = z.infer<typeof taskModelSchema>;
export type AssistanceLevel = z.infer<typeof assistanceLevelSchema>;
export type EvidenceResult = z.infer<typeof evidenceResultSchema>;
export type ScoringStatus = z.infer<typeof scoringStatusSchema>;
export type ScoringMethod = z.infer<typeof scoringMethodSchema>;
export type ObjectiveContract = z.infer<typeof objectiveContractSchema>;
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
export type BlockingEvidenceRecord = z.infer<typeof blockingEvidenceRecordSchema>;
export type AssessmentBlueprint = z.infer<typeof assessmentBlueprintSchema>;
export type CriterionJudgmentProposal = z.infer<typeof criterionJudgmentProposalSchema>;
