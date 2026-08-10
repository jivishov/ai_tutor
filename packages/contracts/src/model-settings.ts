import { z } from "zod";

export const reasoningEffortSchema = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);
export const reasoningModeSchema = z.enum(["standard", "pro"]);
export const modelInputSchema = z.enum(["text", "image", "file"]);
export const providerModeSchema = z.enum(["fixture", "openai"]);

export const effectiveModelConfigurationSchema = z.object({
  provider: providerModeSchema,
  model: z.string().min(1),
  effort: reasoningEffortSchema,
  mode: reasoningModeSchema,
  catalogRevision: z.string().min(1)
}).strict();

export const updateModelConfigurationSchema = effectiveModelConfigurationSchema.omit({ catalogRevision: true });

export const publicModelCapabilitySchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  supportedInputs: z.array(modelInputSchema).min(1),
  supportedEfforts: z.array(reasoningEffortSchema).min(1),
  supportedModes: z.array(reasoningModeSchema).min(1),
  supportsStructuredOutput: z.boolean(),
  supportsWebSearch: z.boolean(),
  requiresConfirmationByMode: z.object({ standard: z.boolean(), pro: z.boolean() })
});

export const publicModelCatalogSchema = z.object({
  revision: z.string().min(1),
  defaultConfiguration: z.object({
    model: z.string().min(1),
    effort: reasoningEffortSchema,
    mode: reasoningModeSchema
  }),
  models: z.array(publicModelCapabilitySchema).min(1)
});

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("adaptive-learning-atlas"),
  catalogRevision: z.string().min(1)
});

export const readinessReasonSchema = z.enum([
  "data_root_conflict",
  "data_root_adoption_required",
  "invalid_archive",
  "migration_or_database_access",
  "attachment_root_access",
  "interrupted_cleanup"
]);

export const readinessResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), reasons: z.tuple([]) }).strict(),
  z.object({ status: z.literal("not_ready"), reasons: z.array(readinessReasonSchema).min(1) }).strict()
]);

export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export type ReasoningMode = z.infer<typeof reasoningModeSchema>;
export type ModelInput = z.infer<typeof modelInputSchema>;
export type ProviderMode = z.infer<typeof providerModeSchema>;
export type EffectiveModelConfiguration = z.infer<typeof effectiveModelConfigurationSchema>;
export type UpdateModelConfiguration = z.infer<typeof updateModelConfigurationSchema>;
export type PublicModelCapability = z.infer<typeof publicModelCapabilitySchema>;
export type PublicModelCatalog = z.infer<typeof publicModelCatalogSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type ReadinessReason = z.infer<typeof readinessReasonSchema>;
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;
