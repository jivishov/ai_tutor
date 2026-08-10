import { z } from "zod";
import {
  generatedInstructionContentBlockSchema,
  instructionFeedbackSchema,
  instructionStepKindSchema,
  publicInstructionTaskSchema
} from "@atlas/contracts";

export const privateInstructionSecretSchema = z.object({
  expectedTerms: z.array(z.string().min(1).max(120)).max(16),
  minimumLength: z.number().int().min(1).max(20_000),
  constructCriteria: z.array(z.string().min(1).max(500)).min(1).max(12)
}).strict();

const privateInstructionStepBaseSchema = z.object({
  kind: instructionStepKindSchema,
  title: z.string().min(1).max(160),
  purpose: z.string().min(1).max(500),
  whyNext: z.string().min(1).max(500),
  content: z.array(generatedInstructionContentBlockSchema).min(1).max(12)
}).strict();

const generatedInstructionTaskSchema = publicInstructionTaskSchema.extend({
  solutionRevealed: z.literal(false)
}).strict();

export const privateInstructionStepProposalSchema = z.union([
  privateInstructionStepBaseSchema.extend({
    task: z.null(),
    privateSecret: z.null()
  }).strict(),
  privateInstructionStepBaseSchema.extend({
    task: generatedInstructionTaskSchema,
    privateSecret: privateInstructionSecretSchema
  }).strict()
]);

export const instructionEpisodeProposalSchema = z.object({
  schemaVersion: z.literal("instruction-episode.v2"),
  title: z.string().min(1).max(160),
  routeBasis: z.string().min(1).max(500),
  steps: z.array(privateInstructionStepProposalSchema).min(2).max(12)
}).strict();

export const differentExampleProposalSchema = z.object({
  schemaVersion: z.literal("different-example.v1"),
  title: z.string().min(1).max(160),
  purpose: z.string().min(1).max(500),
  content: z.array(generatedInstructionContentBlockSchema).min(1).max(12),
  privateSecret: privateInstructionSecretSchema
}).strict();

export const sourceSolutionProposalSchema = z.object({
  schemaVersion: z.literal("source-solution.v1"),
  solution: z.string().min(1).max(20_000),
  assumptions: z.array(z.string().min(1).max(500)).max(12),
  boundaryChecks: z.array(z.string().min(1).max(500)).min(1).max(12),
  unitsCheck: z.string().min(1).max(500)
}).strict();

export const remediationProposalSchema = z.object({
  schemaVersion: z.literal("remediation.v1"),
  title: z.string().min(1).max(160),
  whyThisTask: z.string().min(1).max(500),
  task: publicInstructionTaskSchema,
  privateSecret: privateInstructionSecretSchema,
  sourceSolution: z.string().min(1).max(20_000)
}).strict();

export const guidedFeedbackProposalSchema = instructionFeedbackSchema;

export type InstructionEpisodeProposal = z.infer<typeof instructionEpisodeProposalSchema>;
export type DifferentExampleProposal = z.infer<typeof differentExampleProposalSchema>;
export type SourceSolutionProposal = z.infer<typeof sourceSolutionProposalSchema>;
export type RemediationProposal = z.infer<typeof remediationProposalSchema>;
