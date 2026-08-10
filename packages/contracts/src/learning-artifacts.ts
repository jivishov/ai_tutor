import { z } from "zod";
import { assistanceLevelSchema } from "./domain.js";
import { studentProductSchema } from "./flow.js";
import { instructionContentBlockSchema, instructionFeedbackSchema, instructionRouteSchema, publicInstructionTaskSchema } from "./instruction.js";
import { publicSimulationArtifactSchema } from "./simulation.js";

export const artifactProvenanceSchema = z.object({
  operationKind: z.enum(["instruction_episode", "guided_practice", "different_example", "source_solution", "remediation_generation", "simulation_spec_generation"]),
  promptVersion: z.string().min(1),
  schemaVersion: z.string().min(1),
  sourceVersion: z.number().int().nonnegative(),
  generatedAt: z.string().datetime({ offset: true })
}).strict();

const artifactIdentity = {
  id: z.string().uuid(),
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  artifactVersion: z.number().int().positive(),
  provenance: artifactProvenanceSchema
} as const;

export const instructionEpisodeArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("instruction_episode"),
  route: instructionRouteSchema,
  title: z.string().min(1).max(160),
  routeBasis: z.string().min(1).max(500),
  stepCount: z.number().int().min(2).max(12),
  purposePreview: z.array(z.object({ sequence: z.number().int().positive(), title: z.string().min(1), purpose: z.string().min(1) }).strict()).min(2).max(12)
}).strict();

export const predictionArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("prediction"),
  taskId: z.string().uuid(),
  prompt: z.string().min(1).max(8_000),
  response: z.string().min(1).max(20_000),
  nonEvidentiary: z.literal(true)
}).strict();

export const studentProductArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("student_product"),
  taskId: z.string().uuid(),
  product: studentProductSchema,
  response: z.string().min(1).max(20_000),
  submittedExplicitly: z.literal(true),
  assistanceLevel: assistanceLevelSchema
}).strict();

export const generatedFeedbackArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("generated_feedback"),
  taskId: z.string().uuid(),
  feedback: instructionFeedbackSchema
}).strict();

export const differentExampleArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("different_example"),
  parentStepId: z.string().uuid(),
  title: z.string().min(1).max(160),
  purpose: z.string().min(1).max(500),
  content: z.array(instructionContentBlockSchema).min(1),
  generatedAt: z.string().datetime({ offset: true })
}).strict();

export const sourceHelpArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("source_help"),
  taskId: z.string().uuid(),
  explicitlyRequested: z.literal(true),
  contaminated: z.literal(true),
  solutionAvailable: z.literal(true),
  requiresFreshTaskBeforeDecisiveEvidence: z.literal(true)
}).strict();

export const remediationArtifactSchema = z.object({
  ...artifactIdentity,
  kind: z.literal("remediation"),
  targetFacetIds: z.array(z.string().min(1)).min(1),
  prompt: z.string().min(1).max(8_000),
  task: publicInstructionTaskSchema,
  whyThisTask: z.string().min(1).max(500)
}).strict();

export const publicLearningArtifactSchema = z.discriminatedUnion("kind", [
  instructionEpisodeArtifactSchema,
  predictionArtifactSchema,
  studentProductArtifactSchema,
  generatedFeedbackArtifactSchema,
  differentExampleArtifactSchema,
  sourceHelpArtifactSchema,
  remediationArtifactSchema,
  publicSimulationArtifactSchema
]);

export type ArtifactProvenance = z.infer<typeof artifactProvenanceSchema>;
export type PublicLearningArtifact = z.infer<typeof publicLearningArtifactSchema>;
