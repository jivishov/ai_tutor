import { z } from "zod";
import {
  cropRegionSchema,
  diagnosticProbeSchema,
  intakeAnalysisSchema,
  instructionFeedbackSchema,
  objectiveContractSchema,
  providerOperationKindSchema,
  simulationSpecSchema,
  type ProviderOperationKind
} from "@atlas/contracts";
import {
  criterionEvaluationProposalSchema,
  privateAssessmentCriterionSchema,
  privateAssessmentItemBatchSchema
} from "../assessment/private-contracts.js";
import { getOperationCapability } from "@atlas/model-catalog";
import {
  differentExampleProposalSchema,
  instructionEpisodeProposalSchema,
  remediationProposalSchema,
  sourceSolutionProposalSchema
} from "../instruction/private-contracts.js";
import { coachProviderOutputSchema, privateCoachContextSchema } from "../coach/private-contracts.js";
import {
  resourceSearchOperationInputSchema,
  resourceSearchProviderOutputSchema,
  resourceSynthesisOperationInputSchema,
  resourceSynthesisProviderOutputSchema
} from "../resources/private-contracts.js";
import { toProviderResourceSearchRequest } from "../resources/query-builder.js";
import { simulationGenerationOperationInputSchema } from "../interactive/private-contracts.js";
import { instructionGenerationPolicy } from "../instruction/instruction-policy.js";

const nullableText = z.string().max(20_000).nullable();
const intakeOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  sourceRevisionId: z.string().uuid(),
  sourceKind: z.enum(["text", "screenshot"]),
  text: nullableText,
  sourceAttempt: nullableText,
  crop: cropRegionSchema.nullable(),
  attachmentId: z.string().uuid().nullable(),
  fixtureVariant: z.enum(["clean_image", "rotated_image", "cropped_image", "multiple_questions", "ambiguous", "flawed", "unsupported"]).optional()
}).strict();

const objectiveProposalInputSchema = z.object({
  studyId: z.string().uuid(),
  sourceRevisionId: z.string().uuid(),
  confirmedQuestion: z.string().min(1).max(20_000),
  learnerGoal: z.string().min(1).max(4_000),
  draftObjective: objectiveContractSchema
}).strict();

const diagnosticProbeInputSchema = z.object({
  studyId: z.string().uuid(),
  objective: objectiveContractSchema,
  priorResponses: z.array(z.string().max(20_000)).max(3),
  proposedProbeId: z.string().uuid(),
  sequence: z.number().int().min(1).max(3)
}).strict();

const instructionEpisodeInputSchema = z.object({
  studyId: z.string().uuid(),
  objective: objectiveContractSchema,
  route: z.enum(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural", "advanced_transfer"]),
  sourceQuestion: z.string().min(1).max(20_000),
  diagnosticSummary: z.string().min(1).max(4_000),
  diagnosticWasSkipped: z.boolean()
}).strict();

const guidedPracticeInputSchema = z.object({
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  taskId: z.string().uuid(),
  prompt: z.string().min(1).max(8_000),
  response: z.string().max(20_000),
  assistanceLevel: z.string().min(1).max(80),
  attemptCount: z.number().int().nonnegative(),
  solutionExposed: z.boolean()
}).strict();

const providerRecordFieldNames = new Set(["inputsSi", "expectedOutputsSi", "fixedInputsSi", "setVariablesSi"]);

export const differentExampleOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  planId: z.string().uuid(),
  objective: objectiveContractSchema,
  parentStepId: z.string().uuid(),
  parentTitle: z.string().min(1).max(160),
  parentContent: z.array(z.unknown()).min(1).max(12),
  priorExampleTitles: z.array(z.string().min(1).max(160)).max(12),
  sourceQuestion: z.string().min(1).max(20_000)
}).strict();

export const sourceSolutionOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  planId: z.string().uuid(),
  objective: objectiveContractSchema,
  taskId: z.string().uuid(),
  sourceQuestion: z.string().min(1).max(20_000),
  explicitlyRequested: z.literal(true)
}).strict();

export const remediationGenerationOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  assessmentId: z.string().uuid(),
  objective: objectiveContractSchema,
  unresolvedFacetIds: z.array(z.string().min(1)).min(1),
  priorContextFamilies: z.array(z.string().min(1)).max(80),
  sourceQuestion: z.string().min(1).max(20_000)
}).strict();

export const assessmentItemGenerationOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  objective: objectiveContractSchema,
  sourceQuestion: z.string().min(1).max(20_000),
  unresolvedFacetIds: z.array(z.string().min(1)).min(1),
  itemFacetSchedule: z.array(z.string().min(1)).min(1),
  roundNumber: z.number().int().positive(),
  requiredItemCount: z.number().int().min(3).max(10),
  priorItems: z.array(z.object({ contextFamily: z.string().min(1), prompt: z.string().min(1).max(8_000) }).strict()).max(80)
}).strict();

export const criterionEvaluationOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  itemId: z.string().uuid(),
  revisionNumber: z.number().int().positive(),
  prompt: z.string().min(1).max(8_000),
  response: z.string().max(20_000),
  criteria: z.array(privateAssessmentCriterionSchema).min(1).max(20)
}).strict();

export type ProviderCommitBehavior =
  | "replace_current_source_analysis"
  | "replace_objective_proposal"
  | "append_diagnostic_probe"
  | "append_instruction_episode"
  | "append_guided_feedback"
  | "append_different_example"
  | "append_source_solution"
  | "append_assessment_pool"
  | "append_criterion_judgment"
  | "append_remediation"
  | "append_coach_exchange"
  | "stage_resource_candidates"
  | "replace_resource_collection"
  | "append_validated_simulation";

export type ProviderOperationDefinition = Readonly<{
  kind: ProviderOperationKind;
  promptVersion: string;
  schemaVersion: string;
  prompt: string;
  schemaName: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  jsonSchema: Record<string, unknown>;
  outputEnvelopeKey: string | null;
  decodeProviderOutput: (value: unknown) => unknown;
  capabilityRequirements: Readonly<{ inputs: readonly ("text" | "image" | "file")[]; structuredOutput: true }>;
  allowedTools: readonly "web_search"[];
  reasoningEffort: "configured";
  proPolicy: "model_confirmation_policy";
  privacyClassification: "learner_private" | "learner_private_with_attachment";
  commitBehavior: ProviderCommitBehavior;
  buildRequest: (validatedInput: unknown) => unknown;
}>;

const operationDefinitions: Readonly<Record<ProviderOperationKind, ProviderOperationDefinition>> = Object.freeze({
  intake_analysis: define("intake_analysis", intakeOperationInputSchema, intakeAnalysisSchema, "learner_private_with_attachment", "replace_current_source_analysis"),
  objective_proposal: define("objective_proposal", objectiveProposalInputSchema, objectiveContractSchema, "learner_private", "replace_objective_proposal"),
  diagnostic_probe: define("diagnostic_probe", diagnosticProbeInputSchema, diagnosticProbeSchema, "learner_private", "append_diagnostic_probe"),
  instruction_episode: define("instruction_episode", instructionEpisodeInputSchema, instructionEpisodeProposalSchema, "learner_private", "append_instruction_episode", {
    buildRequest: (input) => {
      const parsed = instructionEpisodeInputSchema.parse(input);
      return { ...parsed, generationPolicy: instructionGenerationPolicy({ route: parsed.route, objective: parsed.objective }) };
    }
  }),
  guided_practice: define("guided_practice", guidedPracticeInputSchema, instructionFeedbackSchema, "learner_private", "append_guided_feedback"),
  different_example: define("different_example", differentExampleOperationInputSchema, differentExampleProposalSchema, "learner_private", "append_different_example"),
  source_solution: define("source_solution", sourceSolutionOperationInputSchema, sourceSolutionProposalSchema, "learner_private", "append_source_solution"),
  assessment_item_generation: define("assessment_item_generation", assessmentItemGenerationOperationInputSchema, privateAssessmentItemBatchSchema, "learner_private", "append_assessment_pool"),
  criterion_evaluation: define("criterion_evaluation", criterionEvaluationOperationInputSchema, criterionEvaluationProposalSchema, "learner_private", "append_criterion_judgment"),
  remediation_generation: define("remediation_generation", remediationGenerationOperationInputSchema, remediationProposalSchema, "learner_private", "append_remediation"),
  contextual_coaching: define("contextual_coaching", privateCoachContextSchema, coachProviderOutputSchema, "learner_private", "append_coach_exchange"),
  resource_search: define("resource_search", resourceSearchOperationInputSchema, resourceSearchProviderOutputSchema, "learner_private", "stage_resource_candidates", {
    buildRequest: toProviderResourceSearchRequest
  }),
  resource_synthesis: define("resource_synthesis", resourceSynthesisOperationInputSchema, resourceSynthesisProviderOutputSchema, "learner_private", "replace_resource_collection", {
    buildRequest: (input) => {
      const parsed = resourceSynthesisOperationInputSchema.parse(input);
      return { objective: parsed.objective, candidates: parsed.candidates };
    }
  }),
  simulation_spec_generation: define("simulation_spec_generation", simulationGenerationOperationInputSchema, simulationSpecSchema, "learner_private", "append_validated_simulation", {
    outputEnvelopeKey: "spec",
    adaptDynamicRecords: true
  })
});

export { type ProviderOperationKind };

export function getOperationDefinition(kind: string): ProviderOperationDefinition {
  const parsed = providerOperationKindSchema.safeParse(kind);
  if (!parsed.success) throw new UnsupportedProviderOperationError(kind);
  return operationDefinitions[parsed.data];
}

export function listOperationDefinitions(): Readonly<Record<ProviderOperationKind, ProviderOperationDefinition>> {
  return operationDefinitions;
}

function define(
  kind: ProviderOperationKind,
  inputSchema: z.ZodType,
  outputSchema: z.ZodType,
  privacyClassification: ProviderOperationDefinition["privacyClassification"],
  commitBehavior: ProviderCommitBehavior,
  options: Readonly<{
    buildRequest?: (validatedInput: never) => unknown;
    outputEnvelopeKey?: string;
    adaptDynamicRecords?: boolean;
  }> = {}
): ProviderOperationDefinition {
  const capability = getOperationCapability(kind);
  const outputEnvelopeKey = options.outputEnvelopeKey ?? null;
  return Object.freeze({
    kind,
    promptVersion: capability.promptVersion,
    schemaVersion: capability.schemaVersion,
    prompt: capability.prompt,
    schemaName: capability.schemaVersion.replace(/[^a-zA-Z0-9_-]/g, "_"),
    inputSchema,
    outputSchema,
    jsonSchema: toOpenAIStructuredOutputSchema(outputSchema, outputEnvelopeKey, options.adaptDynamicRecords ?? false),
    outputEnvelopeKey,
    decodeProviderOutput: options.adaptDynamicRecords ? decodeProviderRecordLists : (value) => value,
    capabilityRequirements: Object.freeze({ inputs: capability.inputs, structuredOutput: true as const }),
    allowedTools: capability.allowedTools,
    reasoningEffort: capability.reasoningEffort,
    proPolicy: capability.proPolicy,
    privacyClassification,
    commitBehavior,
    buildRequest: (validatedInput: unknown) => options.buildRequest?.(validatedInput as never) ?? validatedInput
  });
}

function toOpenAIStructuredOutputSchema(outputSchema: z.ZodType, outputEnvelopeKey: string | null, adaptDynamicRecords: boolean): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(outputSchema, {
    target: "draft-7",
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      const definition = zodSchema._zod.def;
      if (definition.type === "union" && "discriminator" in definition && Array.isArray(jsonSchema.oneOf)) {
        if (jsonSchema.anyOf !== undefined) throw new Error("A discriminated provider-output union cannot define both oneOf and anyOf.");
        jsonSchema.anyOf = jsonSchema.oneOf;
        delete jsonSchema.oneOf;
      }
    }
  }) as Record<string, unknown>;
  if (!outputEnvelopeKey) return jsonSchema;

  // Structured Outputs requires an object root and every object property to be
  // required. Adapt the provider shape without weakening the runtime contract.
  if (adaptDynamicRecords) {
    replaceProviderRecordSchemas(jsonSchema);
    replaceProviderTupleSchemas(jsonSchema);
  }
  requireEveryObjectProperty(jsonSchema);
  const { $schema, ...payloadSchema } = jsonSchema;
  return {
    ...($schema ? { $schema } : {}),
    type: "object",
    properties: { [outputEnvelopeKey]: payloadSchema },
    required: [outputEnvelopeKey],
    additionalProperties: false
  };
}

function replaceProviderRecordSchemas(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    value.forEach(replaceProviderRecordSchemas);
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.properties === "object" && record.properties !== null && !Array.isArray(record.properties)) {
    const properties = record.properties as Record<string, unknown>;
    for (const fieldName of providerRecordFieldNames) {
      if (!Object.prototype.hasOwnProperty.call(properties, fieldName)) continue;
      properties[fieldName] = {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[a-z][a-z0-9_]{0,47}$" },
            valueSi: { type: "number" }
          },
          required: ["id", "valueSi"],
          additionalProperties: false
        },
        maxItems: 20
      };
    }
  }
  Object.values(record).forEach(replaceProviderRecordSchemas);
}

function replaceProviderTupleSchemas(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    value.forEach(replaceProviderTupleSchemas);
    return;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "array" && Array.isArray(record.items) && record.items.length > 0) {
    const [first, ...rest] = record.items;
    if (rest.some((item) => JSON.stringify(item) !== JSON.stringify(first))) throw new Error("Provider tuple adaptation requires homogeneous tuple items.");
    record.items = first;
    record.minItems = rest.length + 1;
    record.maxItems = rest.length + 1;
  }
  Object.values(record).forEach(replaceProviderTupleSchemas);
}

function decodeProviderRecordLists(value: unknown, fieldName?: string): unknown {
  if (fieldName && providerRecordFieldNames.has(fieldName)) {
    if (!Array.isArray(value)) throw new Error(`Expected ${fieldName} to be a provider record list.`);
    const decoded: Record<string, number> = {};
    for (const entry of value) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new Error(`Invalid ${fieldName} entry.`);
      const candidate = entry as Record<string, unknown>;
      if (typeof candidate.id !== "string" || typeof candidate.valueSi !== "number" || Object.prototype.hasOwnProperty.call(decoded, candidate.id)) {
        throw new Error(`Invalid or duplicate ${fieldName} entry.`);
      }
      decoded[candidate.id] = candidate.valueSi;
    }
    return decoded;
  }
  if (Array.isArray(value)) return value.map((item) => decodeProviderRecordLists(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeProviderRecordLists(item, key)]));
}

function requireEveryObjectProperty(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    value.forEach(requireEveryObjectProperty);
    return;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "object" && typeof record.properties === "object" && record.properties !== null && !Array.isArray(record.properties)) {
    record.required = Object.keys(record.properties);
  }
  Object.values(record).forEach(requireEveryObjectProperty);
}

export class UnsupportedProviderOperationError extends Error {
  constructor(kind: string) {
    super(`No provider contract is registered for ${kind}`);
    this.name = "UnsupportedProviderOperationError";
  }
}
