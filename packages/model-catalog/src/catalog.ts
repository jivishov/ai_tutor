import type { ModelInput, ProviderOperationKind, PublicModelCatalog, ReasoningEffort, ReasoningMode } from "@atlas/contracts";
import { publicModelCatalogSchema } from "@atlas/contracts";

const modelId = {
  sol: "gpt-5.6-sol",
  terra: "gpt-5.6-terra",
  luna: "gpt-5.6-luna"
} as const;

type ModelId = (typeof modelId)[keyof typeof modelId];

type ModelCapability = {
  id: ModelId;
  displayName: string;
  supportedInputs: readonly ModelInput[];
  supportedEfforts: readonly ReasoningEffort[];
  supportedModes: readonly ReasoningMode[];
  supportsStructuredOutput: boolean;
  supportsWebSearch: boolean;
  requiresConfirmationByMode: Readonly<Record<ReasoningMode, boolean>>;
  providerFamily: "openai";
};

const allEfforts = ["none", "low", "medium", "high", "xhigh", "max"] as const;
const allModes = ["standard", "pro"] as const;

export const openAIContractSnapshot = Object.freeze({
  verifiedAt: "2026-07-16",
  responses: { store: false, structuredOutputType: "json_schema", structuredOutputStrict: true },
  webSearch: { toolType: "web_search", toolChoice: "required", sourceInclude: "web_search_call.action.sources" },
  inputs: {
    image: { uploadPurpose: "vision", contentType: "input_image", mustPrecedeText: true },
    document: { uploadPurpose: "user_data", contentType: "input_file", mustPrecedeText: true }
  },
  safetyIdentifierMaximumLength: 64,
  fileDeletionPath: "/v1/files/{file_id}"
} as const);

const capabilities: Readonly<Record<ModelId, ModelCapability>> = {
  [modelId.sol]: model(modelId.sol, "GPT 5.6 Sol"),
  [modelId.terra]: model(modelId.terra, "GPT 5.6 Terra"),
  [modelId.luna]: model(modelId.luna, "GPT 5.6 Luna")
};

function model(id: ModelId, displayName: string): ModelCapability {
  return {
    id,
    displayName,
    supportedInputs: ["text", "image", "file"],
    supportedEfforts: allEfforts,
    supportedModes: allModes,
    supportsStructuredOutput: true,
    supportsWebSearch: true,
    requiresConfirmationByMode: { standard: false, pro: true },
    providerFamily: "openai"
  };
}

export const catalogRevision = "2026-07-21.1";

export type ProviderTool = "web_search";

export type OperationCapability = Readonly<{
  kind: ProviderOperationKind;
  displayName: string;
  promptVersion: string;
  schemaVersion: string;
  prompt: string;
  inputs: readonly ModelInput[];
  structuredOutput: true;
  allowedTools: readonly ProviderTool[];
  reasoningEffort: "configured";
  proPolicy: "model_confirmation_policy";
}>;

const operationCatalog: Readonly<Record<ProviderOperationKind, OperationCapability>> = Object.freeze({
  intake_analysis: operation("intake_analysis", "Question analysis", "intake-analysis.prompt.v1", "intake-analysis.v1", ["text", "image"],
    "Analyze one learner-provided mathematics or science question. Transcribe faithfully, state uncertainty explicitly, propose one bounded target capability, and never claim mastery or expose hidden reasoning."),
  objective_proposal: operation("objective_proposal", "Objective proposal", "objective-proposal.prompt.v2", "objective-contract.v1", ["text"],
    "Propose exactly one observable bounded target capability aligned to the confirmed question. Preserve source ownership, use construct-relevant criteria, keep prerequisites minimal, and do not infer learner status."),
  diagnostic_probe: operation("diagnostic_probe", "Diagnostic probe", "diagnostic-probe.prompt.v3", "diagnostic-probe.v1", ["text"],
    "Ask one short, concrete question that a young learner can answer in plain language and that distinguishes the next instructional route. Anchor it to the visible goal, wording, quantities, or units. Prefer questions such as what the problem asks for, which given fact seems useful, or what the learner would try first. Avoid abstract meta-language such as relationship, principle, representation, governing, observable feature, or limiting case. It is routing information only and must not label the learner or assert learning status."),
  instruction_episode: operation("instruction_episode", "Instruction episode", "instruction-episode.prompt.v6", "instruction-episode.v2", ["text"],
    "Build a short, friendly, construct-specific instructional episode for a young learner. Treat generationPolicy as a strict private generation contract: include generationPolicy.requiredStepOrder as an ordered subsequence, and finish with exactly one transfer_destination whose task prompt equals sourceQuestion verbatim with no appended guidance. Every reading-only step must set both task and privateSecret to null. Every task step must provide both task and privateSecret, and every generated task must set solutionRevealed to false. The final transfer task must use taskModel transfer, sourceQuestion true, solutionAvailable true, and solutionRevealed false; no earlier task may be source-marked. When diagnosticWasSkipped is true, assume no usable starting knowledge: immediately after orientation add a reading-only concept_model that begins with one familiar, age-appropriate analogy and one simple diagram block before symbols, procedures, or questions. The analogy must map faithfully to the target and state its limit; the diagram must use two to six short labeled items and a complete text alternative. For every diagram item, choose its visual subject, container, measured feature, quantity, and relationToNext from the confirmed sourceQuestion, objective discipline and knowledge type, student-friendly goal, and the item's meaning. Treat these fields as a compositional STEM drawing brief: depict the actual kind of object, system, quantity, and relationship described by the lesson across mathematics, physics, chemistry, biology, earth science, and related STEM topics. Never choose a concrete subject merely as decoration or force an analogy from another topic; use object or generic only when the content does not support a faithful shape. Prefer concrete cases such as mixed groups of same-kind objects with different weights for weighted isotope abundance only when that is the actual teaching analogy. Use short sentences, plain words, one idea at a time, and explain what each visual part means. For dimensional science, preserve units and direction where relevant. For dimensionless quantities, explicitly describe the applicable ratio, fraction, percentage, abundance, or no-unit interpretation. Include private construct criteria only on task steps, but never include a source solution, future learner state, authoritative evidence state, or hidden reasoning."),
  guided_practice: operation("guided_practice", "Guided feedback", "guided-practice.prompt.v2", "instruction-feedback.v1", ["text"],
    "Evaluate only the explicitly submitted practice response. Preserve what is correct, identify the exact mismatch, and give the smallest useful cue. Do not reveal a complete answer, hidden reasoning, or learner status."),
  different_example: operation("different_example", "Different example", "different-example.prompt.v2", "different-example.v1", ["text"],
    "Generate a new analogous example for the same construct with a distinct surface context. Preserve units, assumptions, boundary conditions, accessibility, and the source-solution boundary. Never overwrite or duplicate the parent example. If the example includes a diagram, choose every item's visual subject, container, measured feature, quantity, and relationToNext from the new example's actual objects, system, quantities, and relationships. The visual brief must remain faithful across all STEM topics; do not reuse imagery from the parent example when the surface context has changed."),
  source_solution: operation("source_solution", "Source solution", "source-solution.prompt.v1", "source-solution.v1", ["text"],
    "Only after an explicit learner request, generate a complete source solution with stated assumptions, units, range checks, and boundary checks. Do not claim the response is independent evidence."),
  assessment_item_generation: operation("assessment_item_generation", "Assessment items", "assessment-item-generation.prompt.v1", "assessment-item-batch.v1", ["text"],
    "Generate exactly the requested number of sequential construct-relevant assessment items. Include server-private keys, analytic criteria, solutions, hints, assumptions, accessible text equivalents, and truthful transfer and reasoning flags. Vary surface context, never copy the source solution, expose no answers in prompts or hints, and set no learner or objective state."),
  criterion_evaluation: operation("criterion_evaluation", "Criterion evaluation", "criterion-evaluation.prompt.v1", "criterion-evaluation.v1", ["text"],
    "Judge only the supplied server-private analytic criteria. Return criterion-level support, preserve valid work, identify the exact mismatch, give the smallest useful cue, and invite revision. Do not set objective state, claim mastery, reveal a complete answer, or include hidden reasoning."),
  remediation_generation: operation("remediation_generation", "Remediation", "remediation-generation.prompt.v1", "remediation.v1", ["text"],
    "Generate one focused remediation task for the unresolved construct facets. Use a fresh surface context, include private criteria and a server-private solution, and avoid learner-status claims or authoritative evidence-state changes."),
  contextual_coaching: operation("contextual_coaching", "Contextual coaching", "contextual-coaching.prompt.v1", "coach-exchange.v1", ["text"],
    "Answer only the learner's focused question about the supplied currently visible node. Use only the allowlisted visible context, classify assistance and exposure conservatively, never reveal future or withheld content, never write evidence or learner status, and recommend a fresh task whenever a current task answer or worked step is exposed."),
  resource_search: operation("resource_search", "Grounded resource search", "resource-search.prompt.v1", "resource-search.v1", ["text"],
    "Use web search to find at most six HTTPS learning resources for the supplied normalized discipline, course level, topic, and confirmed objective. Return only sources actually consulted by web search. Do not infer review, captions, availability, embeddability, engagement, efficacy, learner status, or evidence.", ["web_search"]),
  resource_synthesis: operation("resource_synthesis", "Resource synthesis", "resource-synthesis.prompt.v1", "resource-synthesis.v1", ["text"],
    "Select zero or one primary recommendation and at most two alternatives using only the supplied server-issued citation IDs and sanitized source metadata. Never invent a citation, claim review, captions, availability, engagement, efficacy, learning, evidence, or learner status. Zero results is a valid complete outcome."),
  simulation_spec_generation: operation("simulation_spec_generation", "Scientific interactive specification", "simulation-spec-generation.prompt.v2", "simulation.v2", ["text"],
    "Return only one strict JSON object whose spec field contains a simulation.v2 declarative specification for the supplied visible objective and current task. Include every field required by the response schema. Encode each inputsSi, expectedOutputsSi, fixedInputsSi, and setVariablesSi map as the required list of id and valueSi pairs. Use only constant, variable, add, subtract, multiply, divide, power, min, and max expression nodes; fixed SI dimension vectors; positive linear display-unit scales; normalized rational power constants; bounded safe ranges, rows, graph points, and evaluations; exact known cases, invariants, and limiting cases; deterministic seed; semantic alternative; and the prediction, measurement, analysis, explanation, and transfer sequence. Never emit code, imports, paths, HTML, CSS, shaders, iframe content, a generated scene graph, telemetry-as-evidence, learner status, or efficacy claims. Restricted spatial 3D may select only an allowlisted scene family and requires a construct-relevant spatial rationale.")
});

function operation(kind: ProviderOperationKind, displayName: string, promptVersion: string, schemaVersion: string, inputs: readonly ModelInput[], prompt: string, allowedTools: readonly ProviderTool[] = []): OperationCapability {
  return Object.freeze({ kind, displayName, promptVersion, schemaVersion, prompt, inputs: Object.freeze([...inputs]), structuredOutput: true, allowedTools: Object.freeze([...allowedTools]), reasoningEffort: "configured", proPolicy: "model_confirmation_policy" });
}

export function getOperationCapability(kind: ProviderOperationKind): OperationCapability {
  return operationCatalog[kind];
}

export function listOperationCapabilities(): Readonly<Record<ProviderOperationKind, OperationCapability>> {
  return operationCatalog;
}

export const defaultModelConfiguration = Object.freeze({
  model: modelId.luna,
  effort: "xhigh" as const,
  mode: "standard" as const
});

export const defaultRuntimeConfiguration = Object.freeze({
  provider: "fixture" as const,
  ...defaultModelConfiguration,
  catalogRevision
});

export function getModelCapability(id: string): ModelCapability | undefined {
  return capabilities[id as ModelId];
}

export function supportsConfiguration(modelName: string, effort: ReasoningEffort, mode: ReasoningMode): boolean {
  const capability = getModelCapability(modelName);
  return Boolean(capability?.supportedEfforts.includes(effort) && capability.supportedModes.includes(mode));
}

export function supportsOperationConfiguration(kind: ProviderOperationKind, modelName: string): boolean {
  const capability = getModelCapability(modelName);
  if (!capability) return false;
  const operationCapability = getOperationCapability(kind);
  return !operationCapability.allowedTools.includes("web_search") || capability.supportsWebSearch;
}

export function requiresExplicitConfirmation(modelName: string, mode: ReasoningMode): boolean {
  return getModelCapability(modelName)?.requiresConfirmationByMode[mode] ?? false;
}

export function toPublicModelCatalog(): PublicModelCatalog {
  return publicModelCatalogSchema.parse({
    revision: catalogRevision,
    defaultConfiguration: defaultModelConfiguration,
    models: Object.values(capabilities).map((capability) => ({
      id: capability.id,
      displayName: capability.displayName,
      supportedInputs: [...capability.supportedInputs],
      supportedEfforts: [...capability.supportedEfforts],
      supportedModes: [...capability.supportedModes],
      supportsStructuredOutput: capability.supportsStructuredOutput,
      supportsWebSearch: capability.supportsWebSearch,
      requiresConfirmationByMode: { ...capability.requiresConfirmationByMode }
    }))
  });
}
