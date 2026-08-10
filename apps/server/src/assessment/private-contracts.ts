import { z } from "zod";
import {
  assessmentResponseFormatSchema,
  evidenceResultSchema,
  publicAssessmentOptionSchema,
  taskModelSchema
} from "@atlas/contracts";

export const privateAssessmentCriterionSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  facetIds: z.array(z.string().min(1)).min(1),
  expectedTerms: z.array(z.string().min(1)).min(1),
  minimumLength: z.number().int().min(1).max(20_000)
}).strict();

export const privateAnswerKeySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("single_select"), correctOptionId: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal("numeric"),
    expectedValue: z.number().finite(),
    tolerance: z.number().finite().nonnegative(),
    expectedUnit: z.string().min(1).nullable(),
    compatibleUnits: z.array(z.string().min(1))
  }).strict(),
  z.object({ kind: z.literal("constructed"), criteria: z.array(privateAssessmentCriterionSchema).min(1) }).strict()
]);

export const privateAssessmentItemCandidateSchema = z.object({
  objectiveId: z.string().uuid(),
  facetIds: z.array(z.string().min(1)).min(1),
  taskModel: taskModelSchema,
  contextFamily: z.string().min(1),
  prompt: z.string().min(1).max(8_000),
  responseFormat: assessmentResponseFormatSchema,
  options: z.array(publicAssessmentOptionSchema).max(8),
  inputLabel: z.string().min(1).max(160),
  inputHelp: z.string().min(1).max(500).nullable(),
  representation: z.string().min(1).max(120),
  accessibleAlternative: z.string().min(1).max(2_000),
  hint: z.string().min(1).max(1_000),
  answerKey: privateAnswerKeySchema,
  solutionText: z.string().min(1),
  assumptions: z.array(z.string().min(1)),
  unsupportedAssumptions: z.array(z.string().min(1)),
  demonstratesTransfer: z.boolean(),
  demandsReasoning: z.boolean()
}).strict();

export const privateAssessmentItemBatchSchema = z.object({
  items: z.array(privateAssessmentItemCandidateSchema).min(3).max(10)
}).strict();

export const criterionEvaluationProposalSchema = z.object({
  judgments: z.array(z.object({
    criterionId: z.string().min(1),
    judgment: evidenceResultSchema,
    learnerFacingFeedback: z.string().min(1).max(1_000)
  }).strict()).min(1),
  preserved: z.string().min(1).max(1_000),
  exactMismatch: z.string().min(1).max(1_000).nullable(),
  smallestUsefulCue: z.string().min(1).max(1_000),
  revisionInvitation: z.string().min(1).max(1_000)
}).strict();

export type PrivateAssessmentCriterion = z.infer<typeof privateAssessmentCriterionSchema>;
export type PrivateAnswerKey = z.infer<typeof privateAnswerKeySchema>;
export type PrivateAssessmentItemCandidate = z.infer<typeof privateAssessmentItemCandidateSchema>;
export type PrivateAssessmentItemBatch = z.infer<typeof privateAssessmentItemBatchSchema>;
export type CriterionEvaluationProposal = z.infer<typeof criterionEvaluationProposalSchema>;
