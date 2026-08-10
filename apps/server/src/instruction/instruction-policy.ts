import type { InstructionRoute, InstructionStepKind, ObjectiveContract } from "@atlas/contracts";
import { instructionEpisodeProposalSchema, type InstructionEpisodeProposal } from "./private-contracts.js";

export type InstructionGenerationPolicy = Readonly<{
  requiredStepOrder: readonly InstructionStepKind[];
  sourceTransfer: Readonly<{
    position: "final";
    taskPrompt: "exact_source_question";
    taskModel: "transfer";
    solutionAvailable: true;
    solutionRevealed: false;
    earlierSourceTasksAllowed: false;
  }>;
  scientificQuantityHandling: "preserve_dimensions_or_state_dimensionless" | "not_required";
}>;

export function requiredInstructionStepOrder(route: InstructionRoute): InstructionStepKind[] {
  if (route === "quantitative_procedural") return ["orientation", "concept_model", "worked_example", "guided_completion", "faded_practice", "independent_practice", "self_explanation", "transfer_destination"];
  if (route === "conceptual_causal") return ["orientation", "prediction", "concept_model", "contrasting_cases", "self_explanation", "independent_practice", "transfer_destination"];
  if (route === "data_inquiry") return ["orientation", "prediction", "investigation", "claim_evidence_reasoning", "independent_practice", "transfer_destination"];
  if (route === "spatial_structural") return ["orientation", "annotated_representation", "guided_completion", "independent_practice", "self_explanation", "transfer_destination"];
  return ["orientation", "independent_practice", "self_explanation", "transfer_destination"];
}

export function instructionGenerationPolicy(input: { route: InstructionRoute; objective: ObjectiveContract }): InstructionGenerationPolicy {
  return Object.freeze({
    requiredStepOrder: Object.freeze(requiredInstructionStepOrder(input.route)),
    sourceTransfer: Object.freeze({
      position: "final",
      taskPrompt: "exact_source_question",
      taskModel: "transfer",
      solutionAvailable: true,
      solutionRevealed: false,
      earlierSourceTasksAllowed: false
    }),
    scientificQuantityHandling: requiresScientificQuantityContext(input.objective)
      ? "preserve_dimensions_or_state_dimensionless"
      : "not_required"
  });
}

export function canonicalizeInstructionEpisode(input: { proposal: InstructionEpisodeProposal; sourceQuestion: string }): InstructionEpisodeProposal {
  const lastIndex = input.proposal.steps.length - 1;
  const finalStep = input.proposal.steps[lastIndex];
  if (finalStep?.kind !== "transfer_destination" || !finalStep.task || !finalStep.privateSecret) {
    return instructionEpisodeProposalSchema.parse(input.proposal);
  }
  return instructionEpisodeProposalSchema.parse({
    ...input.proposal,
    steps: input.proposal.steps.map((step, index) => index === lastIndex ? {
      ...step,
      task: {
        ...step.task,
        prompt: input.sourceQuestion,
        taskModel: "transfer",
        sourceQuestion: true,
        solutionAvailable: true,
        solutionRevealed: false
      }
    } : step)
  });
}

export function requiresScientificQuantityContext(objective: ObjectiveContract): boolean {
  return objective.knowledgeType === "quantitative_procedural" && ["physics", "chemistry", "biology"].includes(objective.discipline);
}

export function hasScientificQuantityContext(proposal: InstructionEpisodeProposal): boolean {
  const visiblePreTransferInstruction = proposal.steps.slice(0, -1).map((step) => ({
    title: step.title,
    purpose: step.purpose,
    whyNext: step.whyNext,
    content: step.content,
    task: step.task
  }));
  const generatedInstruction = JSON.stringify(visiblePreTransferInstruction).toLowerCase();
  const dimensionalContext = /\b(?:units?|moles?|kilograms?|kg|grams?|newtons?|joules?|watts?|lit(?:er|re)s?|celsius|kelvin|volts?|amperes?|cells?|hours?|directions?)\b|\bm\s*\/\s*s\b/.test(generatedInstruction);
  const dimensionlessContext = /\b(?:dimensionless|unitless|no\s+units?|ratios?|proportions?|probabilit(?:y|ies)|fractions?|fractional|percent(?:age|ages)?|abundances?|relative\s+quantit(?:y|ies))\b|%/.test(generatedInstruction);
  return dimensionalContext || dimensionlessContext;
}
