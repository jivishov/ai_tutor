import type { InstructionRoute, InstructionStepKind, ObjectiveContract } from "@atlas/contracts";
import { hasScientificQuantityContext, requiredInstructionStepOrder, requiresScientificQuantityContext } from "./instruction-policy.js";
import type { DifferentExampleProposal, InstructionEpisodeProposal, SourceSolutionProposal } from "./private-contracts.js";

export type InstructionPreflightResult = { valid: boolean; issues: string[] };

export function preflightInstructionEpisode(input: { proposal: InstructionEpisodeProposal; objective: ObjectiveContract; sourceQuestion: string; expectedRoute: InstructionRoute; diagnosticWasSkipped?: boolean }): InstructionPreflightResult {
  const issues: string[] = [];
  const { steps } = input.proposal;
  if (steps[0]?.kind !== "orientation") issues.push("orientation_must_be_first");
  if (steps.at(-1)?.kind !== "transfer_destination") issues.push("source_transfer_must_be_last");
  const independent = steps.findIndex((step) => step.kind === "independent_practice");
  const transfer = steps.findIndex((step) => step.kind === "transfer_destination");
  if (independent < 0 || independent > transfer) issues.push("independent_practice_before_transfer_required");
  const guided = steps.findIndex((step) => step.kind === "guided_completion");
  const faded = steps.findIndex((step) => step.kind === "faded_practice");
  if (guided >= 0 && faded >= 0 && faded < guided) issues.push("support_fading_order_invalid");
  if (steps.filter((step) => step.task?.sourceQuestion).length !== 1) issues.push("exactly_one_source_transfer_required");
  const finalStep = steps.at(-1);
  if (!finalStep?.task || !finalStep.privateSecret) issues.push("source_transfer_task_required");
  if (steps.slice(0, -1).some((step) => step.task?.sourceQuestion)) issues.push("source_transfer_must_be_final_task");
  const routeOrder = requiredInstructionStepOrder(input.expectedRoute);
  if (!isOrderedSubsequence(steps.map((step) => step.kind), routeOrder)) issues.push(`construct_order_invalid:${input.expectedRoute}`);
  if (input.expectedRoute === "advanced_transfer" && steps[1]?.kind !== "independent_practice") issues.push("advanced_transfer_must_begin_fresh");
  for (const [index, step] of steps.entries()) {
    if (step.task?.sourceQuestion && step.task.prompt !== input.sourceQuestion) issues.push(`source_question_changed:${index + 1}`);
    if (!step.task?.sourceQuestion && step.task && normalizedOverlap(step.task.prompt, input.sourceQuestion) >= 0.8) issues.push(`fresh_task_duplicates_source:${index + 1}`);
    for (const block of step.content) {
      if (block.kind === "representation" && (!block.textAlternative.trim() || block.textAlternative === block.description)) issues.push(`representation_text_alternative_invalid:${index + 1}`);
    }
  }
  const serialized = JSON.stringify(input.proposal).toLowerCase();
  if (/mastered|demonstrated_now|needs_revisit|learner is (good|bad|weak|strong)/.test(serialized)) issues.push("authoritative_learner_state_forbidden");
  if (/source_solution|answer key/.test(serialized)) issues.push("source_solution_leakage");
  if (input.expectedRoute === "spatial_structural" && !steps.some((step) => step.content.some((block) => block.kind === "representation"))) issues.push("accessible_representation_required");
  if (input.diagnosticWasSkipped) {
    const beginnerOpening = steps[1];
    if (beginnerOpening?.kind !== "concept_model" || beginnerOpening.task !== null) issues.push("skipped_diagnostic_requires_explanation_first");
    if (!beginnerOpening?.content.some((block) => block.kind === "analogy")) issues.push("skipped_diagnostic_requires_analogy");
    if (!beginnerOpening?.content.some((block) => block.kind === "diagram")) issues.push("skipped_diagnostic_requires_diagram");
  }
  if (requiresScientificQuantityContext(input.objective) && !hasScientificQuantityContext(input.proposal)) issues.push("scientific_quantity_context_missing");
  if (input.expectedRoute === "data_inquiry" && !(/range/.test(serialized) && /control/.test(serialized) && /unit/.test(serialized) && /limitation|boundary|confound/.test(serialized))) issues.push("inquiry_boundaries_missing");
  return { valid: issues.length === 0, issues };
}

export function preflightDifferentExample(input: { proposal: DifferentExampleProposal; sourceQuestion: string; priorTitles: string[]; priorContent: unknown[] }): InstructionPreflightResult {
  const issues: string[] = [];
  if (input.priorTitles.some((title) => title.toLowerCase() === input.proposal.title.toLowerCase())) issues.push("duplicate_example_title");
  const text = JSON.stringify(input.proposal.content);
  if (normalizedOverlap(text, input.sourceQuestion) >= 0.8) issues.push("example_duplicates_source");
  if (input.priorContent.some((content) => normalizedOverlap(text, JSON.stringify(content)) >= 0.8)) issues.push("example_duplicates_prior_version");
  if (input.proposal.content.some((block) => block.kind === "representation" && !block.textAlternative.trim())) issues.push("representation_text_alternative_missing");
  if (/mastered|demonstrated_now|needs_revisit/i.test(JSON.stringify(input.proposal))) issues.push("authoritative_learner_state_forbidden");
  return { valid: issues.length === 0, issues };
}

export function preflightSourceSolution(input: { proposal: SourceSolutionProposal; explicitlyRequested: boolean }): InstructionPreflightResult {
  const issues: string[] = [];
  if (!input.explicitlyRequested) issues.push("explicit_request_required");
  if (input.proposal.boundaryChecks.length === 0) issues.push("boundary_check_required");
  if (!input.proposal.unitsCheck.trim()) issues.push("units_check_required");
  if (/mastered|demonstrated_now|needs_revisit/i.test(JSON.stringify(input.proposal))) issues.push("authoritative_learner_state_forbidden");
  return { valid: issues.length === 0, issues };
}

function normalizedOverlap(left: string, right: string): number {
  const a = tokens(left);
  const b = tokens(right);
  if (!a.size || !b.size) return 0;
  const intersection = [...a].filter((token) => b.has(token)).length;
  return intersection / (a.size + b.size - intersection);
}

function tokens(value: string): Set<string> {
  return new Set(value.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((token) => token.length > 2));
}

function isOrderedSubsequence(actual: InstructionStepKind[], required: InstructionStepKind[]): boolean {
  let cursor = 0;
  for (const kind of actual) if (kind === required[cursor]) cursor += 1;
  return cursor === required.length;
}
