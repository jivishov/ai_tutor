import { z } from "zod";
import { disciplineSchema } from "@atlas/contracts";

export const resourceSearchOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  discipline: disciplineSchema,
  courseLevel: z.string().min(1).max(120),
  normalizedTopic: z.string().min(1).max(180),
  confirmedObjective: z.string().startsWith("Learner can ").max(500)
}).strict();

export const resourceCandidateKindSchema = z.enum(["article", "video", "reference"]);

export const resourceSearchCandidateSchema = z.object({
  title: z.string().min(1).max(300),
  url: z.string().url().max(2_048),
  sourceLabel: z.string().min(1).max(160),
  kind: resourceCandidateKindSchema,
  description: z.string().min(1).max(600)
}).strict();

export const consultedWebSourceSchema = z.object({
  url: z.string().url().max(2_048),
  title: z.string().min(1).max(300).nullable()
}).strict();

export const resourceSearchProviderOutputSchema = z.object({
  candidates: z.array(resourceSearchCandidateSchema).max(6),
  consultedSources: z.array(consultedWebSourceSchema).max(24)
}).strict();

export const resourceSynthesisCandidateSchema = z.object({
  citationId: z.string().regex(/^cite_[0-9a-f]{32}$/),
  title: z.string().min(1).max(300),
  sourceLabel: z.string().min(1).max(160),
  kind: resourceCandidateKindSchema,
  description: z.string().min(1).max(600)
}).strict();

export const resourceSynthesisOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  objective: z.string().startsWith("Learner can ").max(500),
  candidates: z.array(resourceSynthesisCandidateSchema).min(1).max(6)
}).strict();

export const resourceSynthesisProviderOutputSchema = z.object({
  recommendationCitationId: z.string().regex(/^cite_[0-9a-f]{32}$/).nullable(),
  alternativeCitationIds: z.array(z.string().regex(/^cite_[0-9a-f]{32}$/)).max(2)
}).strict().superRefine((value, context) => {
  const selected = [value.recommendationCitationId, ...value.alternativeCitationIds].filter((id): id is string => id !== null);
  if (new Set(selected).size !== selected.length) {
    context.addIssue({ code: "custom", path: ["alternativeCitationIds"], message: "Selected citation IDs must be unique." });
  }
});

export type ResourceSearchOperationInput = z.infer<typeof resourceSearchOperationInputSchema>;
export type ResourceSearchProviderOutput = z.infer<typeof resourceSearchProviderOutputSchema>;
export type ResourceSynthesisOperationInput = z.infer<typeof resourceSynthesisOperationInputSchema>;
export type ResourceSynthesisProviderOutput = z.infer<typeof resourceSynthesisProviderOutputSchema>;
