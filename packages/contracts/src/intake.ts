import { z } from "zod";
import { disciplineSchema, objectiveContractSchema } from "./domain.js";
import { publicAttachmentRefSchema } from "./public.js";

export const sourceKindSchema = z.enum(["text", "screenshot"]);

export const cropRegionSchema = z.object({
  top: z.number().int().min(0).max(45),
  right: z.number().int().min(0).max(45),
  bottom: z.number().int().min(0).max(45),
  left: z.number().int().min(0).max(45)
}).strict().superRefine((crop, context) => {
  if (crop.top + crop.bottom >= 90) context.addIssue({ code: "custom", path: ["bottom"], message: "Vertical crop must leave part of the image visible" });
  if (crop.left + crop.right >= 90) context.addIssue({ code: "custom", path: ["right"], message: "Horizontal crop must leave part of the image visible" });
});

export const questionCandidateSchema = z.object({
  id: z.string().uuid(),
  label: z.string().min(1).max(80),
  question: z.string().min(1).max(20_000),
  targetCapability: z.string().startsWith("Learner can ")
}).strict();

export const sourceAttemptAssessmentSchema = z.object({
  independentlyScorable: z.boolean(),
  routingSignal: z.enum(["advanced", "developing", "uncertain"]).nullable(),
  rationale: z.string().min(1)
}).strict();

export const intakeAnalysisSchema = z.object({
  schemaVersion: z.literal("intake-analysis.v1"),
  sourceRevisionId: z.string().uuid(),
  supported: z.boolean(),
  unsupportedReason: z.string().min(1).nullable(),
  transcription: z.string().min(1).max(20_000),
  questionCandidates: z.array(questionCandidateSchema).min(1).max(5),
  discipline: disciplineSchema,
  estimatedCourseLevel: z.string().min(1).max(120),
  ambiguity: z.object({
    requiresClarification: z.boolean(),
    reason: z.string().min(1).nullable(),
    prompt: z.string().min(1).nullable(),
    options: z.array(z.string().min(1).max(120)).max(5)
  }).strict(),
  missingInformation: z.array(z.string().min(1)).max(5),
  requiredRepresentations: z.array(z.enum(["symbolic", "numeric", "verbal", "diagram", "graph", "table", "spatial_model"])).min(1).max(4),
  targetCapability: z.string().startsWith("Learner can "),
  prerequisiteCandidates: z.array(z.string().startsWith("Learner can ")).max(2),
  adjacentOptional: z.array(z.string().startsWith("Learner can ")).max(1),
  provisionalErrorHypotheses: z.array(z.string().min(1)).max(3),
  sourceAttemptAssessment: sourceAttemptAssessmentSchema
}).strict().superRefine((analysis, context) => {
  if (analysis.supported && analysis.unsupportedReason !== null) context.addIssue({ code: "custom", path: ["unsupportedReason"], message: "Supported input cannot have an unsupported reason" });
  if (!analysis.supported && analysis.unsupportedReason === null) context.addIssue({ code: "custom", path: ["unsupportedReason"], message: "Unsupported input requires a reason" });
  if (analysis.ambiguity.requiresClarification && (!analysis.ambiguity.prompt || analysis.ambiguity.options.length < 2)) context.addIssue({ code: "custom", path: ["ambiguity"], message: "Required clarification needs a prompt and at least two options" });
});

export const publicSourceRevisionSchema = z.object({
  id: z.string().uuid(),
  revisionNumber: z.number().int().positive(),
  sourceKind: sourceKindSchema,
  sourceText: z.string().nullable(),
  sourceAttempt: z.string().nullable(),
  crop: cropRegionSchema.nullable(),
  attachment: publicAttachmentRefSchema.nullable(),
  analysisStatus: z.enum(["pending", "ready", "unsupported", "cancelled", "superseded", "failed"]),
  analysis: intakeAnalysisSchema.nullable(),
  analysisError: z.object({ code: z.string().min(1), message: z.string().min(1) }).strict().nullable(),
  selectedQuestion: z.string().nullable(),
  learnerGoal: z.string().nullable(),
  confirmedAt: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true })
}).strict();

export const diagnosticProbeSchema = z.object({
  id: z.string().uuid(),
  sequence: z.number().int().min(1).max(3),
  prompt: z.string().min(1),
  response: z.string().nullable(),
  responseKind: z.enum(["response", "not_sure", "skip"]).nullable()
}).strict();

export const diagnosticStateSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["awaiting_response", "routed", "skipped"]),
  route: z.enum(["transfer_challenge", "target_instruction", "prerequisite_check", "uncertain"]).nullable(),
  certainty: z.enum(["high", "moderate", "low"]),
  probesUsed: z.number().int().min(0).max(3),
  maximumProbes: z.literal(3),
  currentProbe: diagnosticProbeSchema.nullable(),
  contentOrigin: z.enum(["openai", "fixture", "local_template"]),
  whyThisPath: z.string().min(1),
  evidenceRemaining: z.array(z.string().min(1)).min(1),
  learnerStatusClaim: z.null()
}).strict();

export const confirmedIntakeSchema = z.object({
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  sourceRevision: publicSourceRevisionSchema,
  objectives: z.array(objectiveContractSchema).min(1).max(4),
  diagnostic: diagnosticStateSchema
}).strict().superRefine((value, context) => {
  if (value.objectives.filter((objective) => objective.role === "target").length !== 1) context.addIssue({ code: "custom", path: ["objectives"], message: "Confirmed intake requires exactly one target" });
});

export const submitSourceRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  sourceKind: sourceKindSchema,
  text: z.string().trim().min(1).max(20_000).nullable(),
  attachmentRef: z.string().uuid().nullable(),
  sourceAttempt: z.string().trim().max(10_000).nullable(),
  crop: cropRegionSchema.nullable(),
  proConfirmationNonce: z.string().uuid().optional()
}).strict().superRefine((value, context) => {
  if (value.sourceKind === "text" && (!value.text || value.attachmentRef)) context.addIssue({ code: "custom", path: ["text"], message: "Text intake requires text and no attachment" });
  if (value.sourceKind === "screenshot" && (!value.attachmentRef || value.text)) context.addIssue({ code: "custom", path: ["attachmentRef"], message: "Screenshot intake requires one attachment and no text" });
});

export const confirmSourceRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  sourceRevisionId: z.string().uuid(),
  confirmedTranscription: z.string().trim().min(1).max(20_000),
  confirmedQuestion: z.string().trim().min(1).max(20_000),
  learnerGoal: z.string().trim().min(1).max(2_000),
  selectedCandidateId: z.string().uuid().nullable(),
  courseContext: z.string().trim().min(1).max(120).nullable(),
  proConfirmationNonce: z.string().uuid().optional()
}).strict();

export const diagnosticResponseRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  kind: z.enum(["response", "not_sure", "skip"]),
  response: z.string().trim().max(10_000).nullable(),
  proConfirmationNonce: z.string().uuid().optional()
}).strict().superRefine((value, context) => {
  if (value.kind === "response" && !value.response) context.addIssue({ code: "custom", path: ["response"], message: "A diagnostic response is required" });
  if (value.kind !== "response" && value.response) context.addIssue({ code: "custom", path: ["response"], message: "Skip and Not sure do not include a response" });
});

export const generateDiagnosticProbeRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  proConfirmationNonce: z.string().uuid().optional()
}).strict();

export type CropRegion = z.infer<typeof cropRegionSchema>;
export type IntakeAnalysis = z.infer<typeof intakeAnalysisSchema>;
export type PublicSourceRevision = z.infer<typeof publicSourceRevisionSchema>;
export type DiagnosticState = z.infer<typeof diagnosticStateSchema>;
export type ConfirmedIntake = z.infer<typeof confirmedIntakeSchema>;
export type SubmitSourceRequest = z.infer<typeof submitSourceRequestSchema>;
export type ConfirmSourceRequest = z.infer<typeof confirmSourceRequestSchema>;
export type DiagnosticResponseRequest = z.infer<typeof diagnosticResponseRequestSchema>;
export type GenerateDiagnosticProbeRequest = z.infer<typeof generateDiagnosticProbeRequestSchema>;
