import { z } from "zod";
import { assistanceLevelSchema, taskModelSchema } from "./domain.js";
import { publicSimulationActivitySchema } from "./simulation.js";

export const instructionRouteSchema = z.enum(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural", "advanced_transfer"]);
export const instructionStepKindSchema = z.enum([
  "orientation", "concept_model", "worked_example", "prediction", "contrasting_cases", "guided_completion", "faded_practice",
  "independent_practice", "self_explanation", "error_hypothesis_check", "investigation", "claim_evidence_reasoning", "annotated_representation", "transfer_destination"
]);
export const instructionStepStatusSchema = z.enum(["locked", "ready", "pending", "complete", "skipped", "paused", "failed", "stale"]);

const instructionParagraphBlockSchema = z.object({ kind: z.literal("paragraph"), text: z.string().min(1) }).strict();
const instructionMathBlockSchema = z.object({ kind: z.literal("math"), expression: z.string().min(1), spokenLabel: z.string().min(1) }).strict();
const instructionListBlockSchema = z.object({ kind: z.literal("list"), items: z.array(z.string().min(1)).min(1).max(8) }).strict();
const instructionRepresentationBlockSchema = z.object({ kind: z.literal("representation"), title: z.string().min(1), description: z.string().min(1), textAlternative: z.string().min(1) }).strict();
const instructionAnalogyBlockSchema = z.object({
  kind: z.literal("analogy"),
  title: z.string().min(1).max(160),
  familiarSituation: z.string().min(1).max(1_000),
  conceptConnection: z.string().min(1).max(1_000),
  boundary: z.string().min(1).max(500)
}).strict();

export const instructionDiagramVisualSchema = z.object({
  subject: z.enum(["object", "fruit", "particle", "atom", "molecule", "cell", "organism", "plant", "animal", "liquid", "gas", "wave", "ray", "vector", "motion_object", "circuit", "charge", "magnet", "planet", "terrain", "number", "fraction", "angle", "shape_2d", "solid_3d", "graph", "table", "generic"]),
  container: z.enum(["none", "group", "vessel", "field", "axis", "cycle"]),
  feature: z.enum(["none", "count", "mass", "time", "temperature", "distance", "area", "volume", "percentage", "ratio", "force", "speed", "acceleration", "energy", "power", "charge", "current", "voltage", "resistance", "concentration", "pressure", "density", "frequency", "wavelength", "probability", "angle"]),
  relationToNext: z.enum(["none", "plus", "arrow", "equals", "transforms", "compares"]),
  quantity: z.number().int().min(1).max(9).nullable()
}).strict();

const instructionDiagramItemFields = {
  label: z.string().min(1).max(120),
  detail: z.string().min(1).max(240)
} as const;

export const instructionDiagramItemSchema = z.object({
  ...instructionDiagramItemFields,
  visual: instructionDiagramVisualSchema.optional()
}).strict();

export const generatedInstructionDiagramItemSchema = z.object({
  ...instructionDiagramItemFields,
  visual: instructionDiagramVisualSchema
}).strict();

const instructionDiagramBlockFields = {
  kind: z.literal("diagram"),
  title: z.string().min(1).max(160),
  caption: z.string().min(1).max(500),
  textAlternative: z.string().min(1).max(1_000)
} as const;

export const instructionDiagramBlockSchema = z.object({
  ...instructionDiagramBlockFields,
  items: z.array(instructionDiagramItemSchema).min(2).max(6)
}).strict();

export const generatedInstructionDiagramBlockSchema = z.object({
  ...instructionDiagramBlockFields,
  items: z.array(generatedInstructionDiagramItemSchema).min(2).max(6)
}).strict();

export const instructionContentBlockSchema = z.discriminatedUnion("kind", [
  instructionParagraphBlockSchema,
  instructionMathBlockSchema,
  instructionListBlockSchema,
  instructionRepresentationBlockSchema,
  instructionAnalogyBlockSchema,
  instructionDiagramBlockSchema
]);

export const generatedInstructionContentBlockSchema = z.discriminatedUnion("kind", [
  instructionParagraphBlockSchema,
  instructionMathBlockSchema,
  instructionListBlockSchema,
  instructionRepresentationBlockSchema,
  instructionAnalogyBlockSchema,
  generatedInstructionDiagramBlockSchema
]);

export const publicInstructionTaskSchema = z.object({
  prompt: z.string().min(1),
  inputMode: z.enum(["plain_text", "math_text"]),
  taskModel: taskModelSchema,
  sourceQuestion: z.boolean(),
  solutionAvailable: z.boolean(),
  solutionRevealed: z.boolean()
}).strict();

export const publicDifferentExampleSchema = z.object({
  artifactId: z.string().uuid(),
  artifactVersion: z.number().int().positive(),
  title: z.string().min(1).max(160),
  content: z.array(instructionContentBlockSchema).min(1),
  purpose: z.string().min(1).max(500),
  generatedAt: z.string().datetime({ offset: true })
}).strict();

export const publicInstructionStepSchema = z.object({
  id: z.string().uuid(),
  sequence: z.number().int().positive(),
  kind: instructionStepKindSchema,
  title: z.string().min(1),
  purpose: z.string().min(1),
  whyNext: z.string().min(1),
  status: instructionStepStatusSchema,
  content: z.array(instructionContentBlockSchema),
  task: publicInstructionTaskSchema.nullable(),
  assistanceLevel: assistanceLevelSchema,
  availableSupport: z.array(z.enum(["neutral_clarification", "strategy_cue", "worked_step", "solution_reveal"])),
  attemptCount: z.number().int().nonnegative(),
  eligibleForIndependentEvidence: z.boolean(),
  lastFeedback: z.string().nullable(),
  differentExamples: z.array(publicDifferentExampleSchema).max(12),
  simulation: publicSimulationActivitySchema.nullable().optional()
}).strict().superRefine((step, context) => {
  const concealed = step.status === "locked" || step.status === "skipped";
  if (concealed && (step.content.length > 0 || step.task !== null || step.availableSupport.length > 0 || step.lastFeedback !== null)) {
    context.addIssue({ code: "custom", path: ["status"], message: "Locked and skipped steps may expose orientation metadata only" });
  }
  if (!concealed && step.content.length === 0) {
    context.addIssue({ code: "custom", path: ["content"], message: "Visible instruction steps require content" });
  }
});

export const publicInstructionPlanSchema = z.object({
  id: z.string().uuid(),
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  objectiveId: z.string().uuid(),
  route: instructionRouteSchema,
  routeBasis: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(["active", "paused", "enough_for_now", "complete", "superseded"]),
  currentStepId: z.string().uuid().nullable(),
  steps: z.array(publicInstructionStepSchema).min(1).max(12),
  selectedView: z.enum(["guided", "outline"]),
  sourceSolutionBoundary: z.object({ attempted: z.boolean(), explicitlyRequested: z.boolean(), subsequentWorkIndependent: z.boolean() }).strict(),
  learnerStatusClaim: z.null(),
  updatedAt: z.string().datetime({ offset: true })
}).strict().superRefine((plan, context) => {
  if (plan.status === "active" && !plan.currentStepId) context.addIssue({ code: "custom", path: ["currentStepId"], message: "An active plan requires a current step" });
  if (plan.currentStepId && !plan.steps.some((step) => step.id === plan.currentStepId)) context.addIssue({ code: "custom", path: ["currentStepId"], message: "Current step must belong to the plan" });
});

export const instructionActionRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("continue"), commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), proConfirmationNonce: z.string().uuid().optional() }).strict(),
  z.object({ kind: z.literal("response"), commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), response: z.string().trim().min(1).max(20_000), proConfirmationNonce: z.string().uuid().optional() }).strict()
]);

export const instructionFeedbackSchema = z.object({
  preserved: z.string().min(1),
  exactMismatch: z.string().nullable(),
  smallestUsefulCue: z.string().min(1),
  revisionInvitation: z.string().min(1),
  practiceResult: z.enum(["ready_to_continue", "revise", "unscorable"]),
  eligibleForIndependentEvidence: z.boolean(),
  learnerStatusClaim: z.null()
}).strict();

export const instructionActionResponseSchema = z.object({
  plan: publicInstructionPlanSchema,
  feedback: instructionFeedbackSchema.nullable()
}).strict();

export type InstructionRoute = z.infer<typeof instructionRouteSchema>;
export type InstructionStepKind = z.infer<typeof instructionStepKindSchema>;
export type InstructionContentBlock = z.infer<typeof instructionContentBlockSchema>;
export type PublicInstructionTask = z.infer<typeof publicInstructionTaskSchema>;
export type PublicInstructionStep = z.infer<typeof publicInstructionStepSchema>;
export type PublicInstructionPlan = z.infer<typeof publicInstructionPlanSchema>;
export type InstructionActionRequest = z.infer<typeof instructionActionRequestSchema>;
export type InstructionFeedback = z.infer<typeof instructionFeedbackSchema>;
export type InstructionActionResponse = z.infer<typeof instructionActionResponseSchema>;
