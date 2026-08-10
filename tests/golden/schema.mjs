import { z } from "zod";
import { evidenceRecordSchema, objectiveContractSchema } from "../../packages/contracts/dist/index.js";

const evidenceStatusSchema = z.enum(["unassessed", "learning", "demonstrated_now", "needs_revisit"]);
const criterionJudgmentSchema = z.enum(["supported", "partially_supported", "not_yet_supported", "needs_clarification", "unscorable"]);
const scienceKindSchema = z.enum(["units_and_signs", "spatial_rationale", "inquiry_and_cer", "failure_boundary", "construct_boundary"]);

export const goldenCaseSchema = z.object({
  schemaVersion: z.literal("golden-case.v1"),
  id: z.string().regex(/^(MATH|PHYS|CHEM|BIOL)-\d{2}$/),
  discipline: z.enum(["mathematics", "physics", "chemistry", "biology"]),
  title: z.string().min(1).max(200),
  coverageTags: z.array(z.string().min(1)).min(1),
  source: z.object({
    kind: z.enum(["text", "screenshot"]),
    content: z.string().min(1).max(20_000),
    courseLevel: z.string().min(1).max(120),
    ambiguity: z.object({
      state: z.enum(["clear", "ambiguous", "multiple", "flawed"]),
      expectedAction: z.enum(["proceed_after_confirmation", "request_learner_confirmation"])
    }).strict()
  }).strict(),
  systemTargetObjective: z.string().startsWith("Learner can "),
  objective: objectiveContractSchema,
  instructionExpectations: z.array(z.string().min(1)).min(2),
  scienceExpectations: z.array(z.object({
    id: z.string().min(1),
    kind: scienceKindSchema,
    statement: z.string().min(1),
    expectedResult: z.literal("pass")
  }).strict()).min(1),
  labeledResponse: z.string().min(1),
  labeledResponseCriteria: z.array(z.object({
    id: z.string().min(1),
    description: z.string().min(1),
    systemJudgment: criterionJudgmentSchema
  }).strict()).min(1),
  evidenceSequence: z.array(evidenceRecordSchema),
  expected: z.object({
    evidenceStatus: evidenceStatusSchema,
    retentionStage: z.enum(["not_scheduled", "review_1_demonstrated", "demonstrated_after_delay"]),
    requestsClarification: z.boolean(),
    spatialDecision: z.enum(["required", "not_justified", "not_applicable"]),
    optionalFailureBlocksTarget: z.literal(false)
  }).strict(),
  reviewMetadata: z.object({ status: z.literal("pending"), reviewerRecordId: z.null() }).strict()
}).strict().superRefine((goldenCase, context) => {
  if (goldenCase.objective.studentFriendlyGoal !== goldenCase.systemTargetObjective) {
    context.addIssue({ code: "custom", path: ["systemTargetObjective"], message: "The reviewed system target must match the executed objective" });
  }
  const shouldClarify = goldenCase.source.ambiguity.state !== "clear";
  if (goldenCase.expected.requestsClarification !== shouldClarify) {
    context.addIssue({ code: "custom", path: ["expected", "requestsClarification"], message: "Ambiguous, multiple, and flawed inputs require confirmation" });
  }
  if (goldenCase.coverageTags.includes("delayed_review_1") && goldenCase.expected.retentionStage !== "review_1_demonstrated") {
    context.addIssue({ code: "custom", path: ["expected", "retentionStage"], message: "First delayed review must end at review_1_demonstrated" });
  }
  if (goldenCase.coverageTags.includes("delayed_review_2") && goldenCase.expected.retentionStage !== "demonstrated_after_delay") {
    context.addIssue({ code: "custom", path: ["expected", "retentionStage"], message: "Second delayed review must end at demonstrated_after_delay" });
  }
});

export const goldenReviewRecordSchema = z.object({
  schemaVersion: z.literal("golden-review.v1"),
  caseId: z.string().regex(/^(MATH|PHYS|CHEM|BIOL)-\d{2}$/),
  status: z.enum(["approved", "rejected"]),
  approvalBasis: z.enum(["human_reviewer", "explicit_user_approval"]),
  reviewer: z.object({
    name: z.string().trim().min(2),
    role: z.enum(["teacher", "subject_matter_expert", "learner_reviewer", "explicit_user_approver"]),
    organization: z.string().trim().min(1).nullable(),
    reviewedAt: z.string().datetime({ offset: true })
  }).strict(),
  humanTargetObjective: z.string().startsWith("Learner can "),
  targetJudgment: z.enum(["match", "mismatch", "needs_clarification"]),
  criterionJudgments: z.array(z.object({ criterionId: z.string().min(1), judgment: criterionJudgmentSchema }).strict()).min(1),
  scienceJudgments: z.array(z.object({
    expectationId: z.string().min(1),
    judgment: z.enum(["accurate", "inaccurate", "needs_revision"]),
    notes: z.string().trim().min(10)
  }).strict()).min(1),
  expectedEvidenceStatus: evidenceStatusSchema,
  notes: z.string().trim().min(10)
}).strict().superRefine((review, context) => {
  if (review.approvalBasis === "explicit_user_approval" && review.reviewer.role !== "explicit_user_approver") {
    context.addIssue({ code: "custom", path: ["reviewer", "role"], message: "Explicit user approval requires an explicit-user-approver record" });
  }
});

export const goldenReviewBundleSchema = z.object({
  schemaVersion: z.literal("golden-review-bundle.v1"),
  reviews: z.array(goldenReviewRecordSchema)
}).strict();
