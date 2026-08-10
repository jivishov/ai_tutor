import { z } from "zod";
import {
  assistanceLevelSchema,
  evidenceResultSchema,
  objectiveEvidenceStateSchema,
  scoringStatusSchema,
  taskModelSchema
} from "./domain.js";

export const assessmentResponseFormatSchema = z.enum(["single_select", "numeric", "math_text", "plain_text"]);
export const assessmentItemStatusSchema = z.enum(["ready", "needs_revision", "complete", "suspended", "replaced"]);
export const assessmentSessionStatusSchema = z.enum([
  "active",
  "remediating",
  "demonstrated_now",
  "review_failed",
  "paused",
  "enough_for_now",
  "human_help",
  "prerequisite_reset"
]);

export const confidenceChoiceSchema = z.enum(["not_confident", "slightly_confident", "fairly_confident", "very_confident"]);
export const delayedRetrievalStageSchema = z.enum(["awaiting_confidence", "awaiting_response", "fresh_transfer", "complete"]);
export const publicConfidenceJudgmentSchema = z.object({
  id: z.string().uuid(),
  artifactVersion: z.number().int().positive(),
  choice: confidenceChoiceSchema,
  recordedAt: z.string().datetime({ offset: true }),
  evidenceEligible: z.literal(false)
}).strict();

export const publicAssessmentOptionSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(500)
}).strict();

export const publicAssessmentItemSchema = z.object({
  id: z.string().uuid(),
  sequence: z.number().int().positive(),
  roundNumber: z.number().int().positive(),
  objectiveId: z.string().uuid().nullable(),
  facetIds: z.array(z.string().min(1)),
  taskModel: taskModelSchema,
  contextFamily: z.string().min(1),
  prompt: z.string().min(1).max(8_000),
  responseFormat: assessmentResponseFormatSchema,
  options: z.array(publicAssessmentOptionSchema).max(8),
  inputLabel: z.string().min(1).max(160),
  inputHelp: z.string().min(1).max(500).nullable(),
  representation: z.string().min(1).max(120),
  accessibleAlternative: z.string().min(1).max(2_000),
  status: assessmentItemStatusSchema,
  assistanceLevel: assistanceLevelSchema,
  hintAvailable: z.boolean(),
  revealedHint: z.string().min(1).max(1_000).nullable(),
  attemptCount: z.number().int().nonnegative(),
  eligibleForIndependentEvidence: z.boolean()
}).strict().superRefine((item, context) => {
  if (item.responseFormat === "single_select" && item.options.length < 2) {
    context.addIssue({ code: "custom", path: ["options"], message: "Single-select items require at least two options" });
  }
  if (item.responseFormat !== "single_select" && item.options.length !== 0) {
    context.addIssue({ code: "custom", path: ["options"], message: "Only single-select items may expose options" });
  }
});

export const publicCriterionEvidenceSchema = z.object({
  criterionId: z.string().min(1),
  description: z.string().min(1),
  judgment: evidenceResultSchema,
  learnerFacingFeedback: z.string().min(1)
}).strict();

export const publicAssessmentFeedbackSchema = z.object({
  evidenceId: z.string().uuid(),
  itemId: z.string().uuid(),
  result: evidenceResultSchema,
  scoringStatus: scoringStatusSchema,
  preserved: z.string().min(1),
  exactMismatch: z.string().min(1).nullable(),
  smallestUsefulCue: z.string().min(1),
  revisionInvitation: z.string().min(1),
  criterionEvidence: z.array(publicCriterionEvidenceSchema),
  decisiveEvidenceEligible: z.boolean(),
  eligibilityExplanation: z.string().min(1),
  challengeAvailable: z.boolean(),
  recordedAt: z.string().datetime({ offset: true })
}).strict();

export const publicEvidenceProvenanceSchema = z.object({
  evidenceId: z.string().uuid(),
  itemId: z.string().uuid(),
  facetIds: z.array(z.string().min(1)).min(1),
  taskModel: taskModelSchema,
  contextFamily: z.string().min(1),
  assistanceLevel: assistanceLevelSchema,
  result: evidenceResultSchema,
  scoringStatus: scoringStatusSchema,
  sourceLabel: z.string().min(1),
  revisionCount: z.number().int().nonnegative(),
  recordedAt: z.string().datetime({ offset: true })
}).strict();

export const publicRemediationPlanSchema = z.object({
  id: z.string().uuid(),
  cycleNumber: z.number().int().min(1).max(3),
  unresolvedFacetIds: z.array(z.string().min(1)).min(1),
  representation: z.string().min(1),
  changedFrom: z.string().min(1),
  rationale: z.string().min(1),
  instruction: z.string().min(1),
  freshTaskPrompt: z.string().min(1),
  responseLabel: z.string().min(1),
  status: z.enum(["ready", "complete", "stopped"]),
  feedback: z.string().min(1).nullable(),
  alternativesRequired: z.boolean()
}).strict();

export const publicAssessmentDecisionSchema = z.object({
  evidenceState: objectiveEvidenceStateSchema,
  statusLabel: z.enum(["Demonstrated now", "Needs revisit", "Evidence still developing"]),
  supportedFacets: z.array(z.object({ id: z.string().min(1), claim: z.string().min(1) }).strict()),
  unresolvedFacets: z.array(z.object({ id: z.string().min(1), claim: z.string().min(1), reasons: z.array(z.string().min(1)) }).strict()),
  assistanceHistory: z.array(z.string().min(1)),
  evidenceProvenance: z.array(publicEvidenceProvenanceSchema),
  delayedReviewScheduled: z.boolean(),
  explanation: z.string().min(1)
}).strict();

export const publicAssessmentSessionSchema = z.object({
  id: z.string().uuid(),
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  objectiveId: z.string().uuid().nullable(),
  instructionPlanId: z.string().uuid().nullable(),
  reviewNumber: z.union([z.literal(1), z.literal(2)]).nullable(),
  delayedRetrievalStage: delayedRetrievalStageSchema.nullable(),
  confidenceJudgment: publicConfidenceJudgmentSchema.nullable(),
  status: assessmentSessionStatusSchema,
  selectedView: z.enum(["guided", "outline"]),
  roundNumber: z.number().int().positive(),
  minimumItems: z.number().int().min(3).max(6),
  maximumItems: z.number().int().min(3).max(8),
  itemsAnsweredThisRound: z.number().int().nonnegative(),
  currentItemId: z.string().uuid().nullable(),
  items: z.array(publicAssessmentItemSchema),
  feedback: z.array(publicAssessmentFeedbackSchema),
  remediationCycleCount: z.number().int().min(0).max(3),
  remediation: publicRemediationPlanSchema.nullable(),
  decision: publicAssessmentDecisionSchema,
  learnerStatusClaim: z.literal("demonstrated_now").nullable(),
  retentionOutcome: z.enum(["review_1_demonstrated", "demonstrated_after_delay", "review_failed"]).nullable(),
  updatedAt: z.string().datetime({ offset: true })
}).strict().superRefine((session, context) => {
  const preResponse = session.delayedRetrievalStage === "awaiting_confidence" || session.delayedRetrievalStage === "awaiting_response";
  if (preResponse) {
    if (session.reviewNumber === null) context.addIssue({ code: "custom", path: ["reviewNumber"], message: "A pre-response retrieval stage requires a delayed-review window" });
    if (session.objectiveId !== null || session.instructionPlanId !== null) context.addIssue({ code: "custom", path: ["objectiveId"], message: "Target identifiers must be redacted before the delayed response" });
    if (session.items.some((item) => item.objectiveId !== null || item.facetIds.length > 0 || item.hintAvailable || item.revealedHint !== null)) context.addIssue({ code: "custom", path: ["items"], message: "Pre-response delayed items must omit target facets and cues" });
    if (session.decision.supportedFacets.length || session.decision.unresolvedFacets.length || session.decision.evidenceProvenance.length) context.addIssue({ code: "custom", path: ["decision"], message: "The evidence ledger must be redacted before the delayed response" });
  }
});

export const startAssessmentRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export const submitAssessmentResponseRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  response: z.string().min(1).max(20_000),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export const requestAssessmentHintSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  requestedLevel: z.enum(["prompt_only", "strategy_hint"])
}).strict();

export const challengeAssessmentEvaluationSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  evidenceId: z.string().uuid(),
  learnerReason: z.string().min(1).max(5_000),
  resolution: z.enum(["reevaluate", "replace"]),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export const submitRemediationResponseSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  response: z.string().min(1).max(20_000),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export const remediationChoiceSchema = z.enum(["prerequisite_reset", "alternate_representation", "pause", "enough_for_now", "human_help"]);
export const chooseRemediationPathSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  choice: remediationChoiceSchema
}).strict();

export const assessmentLifecycleRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  action: z.enum(["pause", "resume", "enough_for_now"])
}).strict();

export const submitConfidenceJudgmentRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  choice: confidenceChoiceSchema
}).strict();

export type PublicAssessmentItem = z.infer<typeof publicAssessmentItemSchema>;
export type PublicCriterionEvidence = z.infer<typeof publicCriterionEvidenceSchema>;
export type PublicAssessmentFeedback = z.infer<typeof publicAssessmentFeedbackSchema>;
export type PublicEvidenceProvenance = z.infer<typeof publicEvidenceProvenanceSchema>;
export type PublicRemediationPlan = z.infer<typeof publicRemediationPlanSchema>;
export type PublicAssessmentDecision = z.infer<typeof publicAssessmentDecisionSchema>;
export type PublicAssessmentSession = z.infer<typeof publicAssessmentSessionSchema>;
export type ConfidenceChoice = z.infer<typeof confidenceChoiceSchema>;
export type PublicConfidenceJudgment = z.infer<typeof publicConfidenceJudgmentSchema>;
export type SubmitAssessmentResponseRequest = z.infer<typeof submitAssessmentResponseRequestSchema>;
export type ChallengeAssessmentEvaluation = z.infer<typeof challengeAssessmentEvaluationSchema>;
