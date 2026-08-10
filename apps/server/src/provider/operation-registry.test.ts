import { describe, expect, it } from "vitest";
import { zodTextFormat } from "openai/helpers/zod";
import { listOperationDefinitions } from "./operation-registry.js";

describe("provider operation registry", () => {
  it("versions every required prompt and strict structured-output schema", () => {
    const definitions = listOperationDefinitions();
    expect(Object.keys(definitions)).toEqual(["intake_analysis", "objective_proposal", "diagnostic_probe", "instruction_episode", "guided_practice", "different_example", "source_solution", "assessment_item_generation", "criterion_evaluation", "remediation_generation", "contextual_coaching", "resource_search", "resource_synthesis", "simulation_spec_generation"]);
    for (const definition of Object.values(definitions)) {
      expect(definition.kind).toBeTruthy();
      expect(definition.promptVersion).toMatch(/\.v\d+$/);
      expect(definition.schemaVersion).toMatch(/\.v[12]$/);
      expect(definition.prompt.length).toBeGreaterThan(40);
      expect(definition.jsonSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(definition.capabilityRequirements).toMatchObject({ structuredOutput: true });
      expect(definition.capabilityRequirements.inputs.length).toBeGreaterThan(0);
      expect(definition.reasoningEffort).toBe("configured");
      expect(definition.proPolicy).toBe("model_confirmation_policy");
      expect(definition.privacyClassification).toMatch(/^learner_private/);
      expect(definition.commitBehavior).toBeTruthy();
      expect(() => definition.inputSchema.parse({ unexpected: true })).toThrow();
      expect(schemaKeywordPaths(definition.jsonSchema, "oneOf")).toEqual([]);
      if (definition.kind !== "simulation_spec_generation") {
        expect(definition.jsonSchema).toEqual(zodTextFormat(definition.outputSchema, definition.schemaName).schema);
      }
    }
    expect(schemaKeywordPaths(definitions.instruction_episode.jsonSchema, "anyOf")).toContain("$.properties.steps.items.properties.content.items.anyOf");
    expect(definitions.resource_search.allowedTools).toEqual(["web_search"]);
    expect(definitions.resource_synthesis.allowedTools).toEqual([]);
    expect(definitions.simulation_spec_generation.allowedTools).toEqual([]);
    expect(definitions.simulation_spec_generation.outputEnvelopeKey).toBe("spec");
    expect(definitions.simulation_spec_generation.jsonSchema).toMatchObject({
      required: ["spec"],
      properties: { spec: { anyOf: expect.any(Array) } }
    });
    expect(objectRequiredGaps(definitions.simulation_spec_generation.jsonSchema)).toEqual([]);
    expect(schemaKeywordPaths(definitions.simulation_spec_generation.jsonSchema, "propertyNames")).toEqual([]);
    expect(nonFalseAdditionalProperties(definitions.simulation_spec_generation.jsonSchema)).toEqual([]);
    expect(arrayTuplePaths(definitions.simulation_spec_generation.jsonSchema)).toEqual([]);
  });

  it("keeps resource-search provider input restricted to normalized public objective fields", () => {
    const definition = listOperationDefinitions().resource_search;
    const input = definition.inputSchema.parse({
      studyId: "10000000-0000-4000-8000-000000000001",
      objectiveId: "20000000-0000-4000-8000-000000000002",
      discipline: "biology",
      courseLevel: "introductory college",
      normalizedTopic: "compare causal models",
      confirmedObjective: "Learner can compare causal models."
    });
    expect(definition.buildRequest(input)).toEqual({
      discipline: "biology",
      courseLevel: "introductory college",
      normalizedTopic: "compare causal models",
      confirmedObjective: "Learner can compare causal models."
    });
  });

  it("decodes provider-safe simulation record lists before runtime validation", () => {
    const definition = listOperationDefinitions().simulation_spec_generation;
    expect(definition.decodeProviderOutput({
      knownCases: [{ inputsSi: [{ id: "mass", valueSi: 12 }], expectedOutputsSi: [{ id: "height", valueSi: 100 }] }],
      invariants: [{ fixedInputsSi: [{ id: "mass", valueSi: 14 }] }],
      limitingCases: [{ inputsSi: [{ id: "mass", valueSi: 12 }] }],
      steps: [{ setVariablesSi: [{ id: "mass", valueSi: 14 }] }]
    })).toEqual({
      knownCases: [{ inputsSi: { mass: 12 }, expectedOutputsSi: { height: 100 } }],
      invariants: [{ fixedInputsSi: { mass: 14 } }],
      limitingCases: [{ inputsSi: { mass: 12 } }],
      steps: [{ setVariablesSi: { mass: 14 } }]
    });
    expect(() => definition.decodeProviderOutput({ inputsSi: [{ id: "mass", valueSi: 12 }, { id: "mass", valueSi: 14 }] })).toThrow();
  });

  it("supplies instruction generation with the same route and transfer policy enforced by preflight", () => {
    const definition = listOperationDefinitions().instruction_episode;
    const objective = {
      id: "30000000-0000-4000-8000-000000000003",
      studentFriendlyGoal: "Learner can interpret a relative atomic abundance.",
      discipline: "chemistry",
      courseLevel: "introductory",
      knowledgeType: "quantitative_procedural",
      sourceQuestionAlignment: "Determine the relative abundance.",
      role: "target",
      requiredStatus: "required",
      prerequisites: [],
      requiredEvidenceFacets: [{ id: "facet", claim: "Interpret the relative abundance.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
      acceptableTaskModels: ["constructed_response", "transfer"],
      constructRelevantScoringCriteria: [{ id: "criterion", learnerFacingDescription: "Show and interpret the relationship.", facetIds: ["facet"] }],
      boundaryCases: [],
      commonErrorHypotheses: [],
      confidenceBasis: "Learner confirmed.",
      learnerConfirmedAt: "2026-07-18T00:00:00.000Z"
    };
    const input = definition.inputSchema.parse({
      studyId: "10000000-0000-4000-8000-000000000001",
      objective,
      route: "quantitative_procedural",
      sourceQuestion: "Determine the relative abundance.",
      diagnosticSummary: "The confirmed route requires quantitative instruction."
    });
    expect(definition.buildRequest(input)).toMatchObject({
      objective,
      route: "quantitative_procedural",
      generationPolicy: {
        requiredStepOrder: ["orientation", "concept_model", "worked_example", "guided_completion", "faded_practice", "independent_practice", "self_explanation", "transfer_destination"],
        sourceTransfer: { position: "final", taskPrompt: "exact_source_question", taskModel: "transfer", solutionAvailable: true, solutionRevealed: false, earlierSourceTasksAllowed: false },
        scientificQuantityHandling: "preserve_dimensions_or_state_dimensionless"
      }
    });
  });
});

function schemaKeywordPaths(value: unknown, keyword: string, path = "$", found: string[] = []): string[] {
  if (typeof value !== "object" || value === null) return found;
  if (Array.isArray(value)) {
    value.forEach((item, index) => schemaKeywordPaths(item, keyword, `${path}[${index}]`, found));
    return found;
  }
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, keyword)) found.push(`${path}.${keyword}`);
  for (const [key, item] of Object.entries(record)) schemaKeywordPaths(item, keyword, `${path}.${key}`, found);
  return found;
}

function objectRequiredGaps(value: unknown, path = "$", found: string[] = []): string[] {
  if (typeof value !== "object" || value === null) return found;
  if (Array.isArray(value)) {
    value.forEach((item, index) => objectRequiredGaps(item, `${path}[${index}]`, found));
    return found;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "object" && typeof record.properties === "object" && record.properties !== null && !Array.isArray(record.properties)) {
    const keys = Object.keys(record.properties);
    const required = Array.isArray(record.required) ? record.required : [];
    for (const key of keys) if (!required.includes(key)) found.push(`${path}.properties.${key}`);
  }
  for (const [key, item] of Object.entries(record)) objectRequiredGaps(item, `${path}.${key}`, found);
  return found;
}

function nonFalseAdditionalProperties(value: unknown, path = "$", found: string[] = []): string[] {
  if (typeof value !== "object" || value === null) return found;
  if (Array.isArray(value)) {
    value.forEach((item, index) => nonFalseAdditionalProperties(item, `${path}[${index}]`, found));
    return found;
  }
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, "additionalProperties") && record.additionalProperties !== false) {
    found.push(`${path}.additionalProperties`);
  }
  for (const [key, item] of Object.entries(record)) nonFalseAdditionalProperties(item, `${path}.${key}`, found);
  return found;
}

function arrayTuplePaths(value: unknown, path = "$", found: string[] = []): string[] {
  if (typeof value !== "object" || value === null) return found;
  if (Array.isArray(value)) {
    value.forEach((item, index) => arrayTuplePaths(item, `${path}[${index}]`, found));
    return found;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "array" && Array.isArray(record.items)) found.push(`${path}.items`);
  for (const [key, item] of Object.entries(record)) arrayTuplePaths(item, `${path}.${key}`, found);
  return found;
}
