import type { ObjectiveContract } from "@atlas/contracts";
import type { PrivateAssessmentItemCandidate } from "./private-contracts.js";

export type ItemPreflightIssueCode =
  | "objective_misalignment"
  | "ambiguity"
  | "invalid_key"
  | "duplicate_context"
  | "answer_leakage"
  | "unit_error"
  | "range_error"
  | "boundary_error"
  | "unsupported_assumption"
  | "inaccessible_format"
  | "solution_overlap"
  | "authoritative_state";

export type ItemPreflightResult = {
  valid: boolean;
  issues: Array<{ code: ItemPreflightIssueCode; message: string }>;
};

export function preflightAssessmentItem(input: {
  candidate: PrivateAssessmentItemCandidate;
  objective: ObjectiveContract;
  priorItems: readonly Pick<PrivateAssessmentItemCandidate, "contextFamily" | "prompt">[];
  sourceQuestion: string;
}): ItemPreflightResult {
  const { candidate, objective } = input;
  const issues: ItemPreflightResult["issues"] = [];
  const objectiveFacetIds = new Set(objective.requiredEvidenceFacets.map((facet) => facet.id));

  if (candidate.objectiveId !== objective.id || candidate.facetIds.some((facetId) => !objectiveFacetIds.has(facetId)) || !objective.acceptableTaskModels.includes(candidate.taskModel)) {
    issues.push({ code: "objective_misalignment", message: "The item targets a different objective or evidence facet." });
  }

  if ((candidate.demonstratesTransfer && candidate.taskModel !== "transfer") || (candidate.taskModel === "transfer" && !candidate.demonstratesTransfer)) {
    issues.push({ code: "objective_misalignment", message: "Transfer evidence flags must agree with the construct-relevant task model." });
  }

  const reasoningText = `${candidate.prompt} ${candidate.answerKey.kind === "constructed" ? candidate.answerKey.criteria.map((criterion) => criterion.description).join(" ") : ""}`;
  const reasoningTaskModels = new Set(["constructed_response", "self_explanation", "transfer", "discrimination", "investigation"]);
  if (candidate.demandsReasoning && (!reasoningTaskModels.has(candidate.taskModel) || !/\b(explain|justify|reason|because|design|predict|compare|identify|track|show|check|why|mechanism|relationship|invariant|evidence)\b/i.test(reasoningText))) {
    issues.push({ code: "objective_misalignment", message: "The item claims reasoning evidence without an observable reasoning product." });
  }

  const prompt = normalize(candidate.prompt);
  if (prompt.length < 12 || /\{[^}]*\}|\b(ambiguous|maybe enough|as appropriate|something relevant)\b/i.test(candidate.prompt)) {
    issues.push({ code: "ambiguity", message: "The item has an unresolved placeholder or an underspecified instruction." });
  }

  if (candidate.responseFormat === "single_select") {
    if (candidate.answerKey.kind !== "single_select" || candidate.options.filter((option) => option.id === (candidate.answerKey.kind === "single_select" ? candidate.answerKey.correctOptionId : "")).length !== 1 || new Set(candidate.options.map((option) => option.id)).size !== candidate.options.length) {
      issues.push({ code: "invalid_key", message: "The closed-response key does not identify exactly one offered option." });
    }
  } else if (candidate.responseFormat === "numeric") {
    if (candidate.answerKey.kind !== "numeric" || !Number.isFinite(candidate.answerKey.expectedValue) || candidate.answerKey.tolerance < 0) {
      issues.push({ code: "invalid_key", message: "The numeric key is missing a finite target or valid tolerance." });
    }
    if (candidate.answerKey.kind === "numeric" && candidate.answerKey.expectedUnit === null && /\b(unit|units|meters?|seconds?|grams?|moles?)\b/i.test(candidate.prompt)) {
      issues.push({ code: "unit_error", message: "The task asks for units but its private key has no expected unit." });
    }
    if (candidate.answerKey.kind === "numeric" && ["physics", "chemistry", "biology"].includes(objective.discipline) && candidate.answerKey.expectedUnit === null && !/dimensionless|proportion|ratio|probability/i.test(candidate.prompt)) {
      issues.push({ code: "unit_error", message: "A scientific numeric task requires an expected unit or an explicit dimensionless quantity." });
    }
  } else if (candidate.answerKey.kind !== "constructed" || candidate.answerKey.criteria.length === 0) {
    issues.push({ code: "invalid_key", message: "The constructed response has no analytic criteria." });
  }

  if (input.priorItems.some((item) => item.contextFamily === candidate.contextFamily)) {
    issues.push({ code: "duplicate_context", message: "The context family repeats an earlier assessment item." });
  }

  const solution = normalize(candidate.solutionText);
  const correctOptionId = candidate.answerKey.kind === "single_select" ? candidate.answerKey.correctOptionId : null;
  const correctOption = correctOptionId ? candidate.options.find((option) => option.id === correctOptionId)?.label ?? "" : "";
  if ((solution.length >= 12 && prompt.includes(solution)) || (correctOption && normalize(candidate.hint).includes(normalize(correctOption)))) {
    issues.push({ code: "answer_leakage", message: "The prompt or hint exposes the private solution." });
  }

  if (candidate.unsupportedAssumptions.length > 0) {
    issues.push({ code: "unsupported_assumption", message: "The item relies on an assumption not established in its wording." });
  }
  if (candidate.assumptions.some((assumption) => !candidate.prompt.toLowerCase().includes(assumption.toLowerCase()) && !/standard|constant|complete|ideal|ignore|assume/i.test(candidate.prompt))) {
    issues.push({ code: "unsupported_assumption", message: "A private assumption is not made observable in the item wording." });
  }
  if (candidate.taskModel === "investigation" && !/range|between|from .+ to|safe|limit/i.test(candidate.prompt)) {
    issues.push({ code: "range_error", message: "An investigation task must state a usable or safe variable range." });
  }
  if (candidate.demonstratesTransfer && !/check|boundary|condition|limit|assumption|when|valid/i.test(`${candidate.prompt} ${candidate.solutionText}`)) {
    issues.push({ code: "boundary_error", message: "A transfer claim requires an observable boundary, condition, or reasonableness check." });
  }

  if (candidate.representation !== "plain text" && normalize(candidate.accessibleAlternative).length < 24) {
    issues.push({ code: "inaccessible_format", message: "The non-text representation has no sufficient text equivalent." });
  }

  const overlapSources = [input.sourceQuestion, ...input.priorItems.map((item) => item.prompt)];
  if (overlapSources.some((source) => jaccard(prompt, normalize(source)) > 0.72)) {
    issues.push({ code: "solution_overlap", message: "The surface form overlaps too closely with the source or a prior item." });
  }
  if (/mastered|demonstrated_now|needs_revisit|learner is (good|bad|weak|strong)/i.test(`${candidate.prompt} ${candidate.hint} ${candidate.accessibleAlternative}`)) {
    issues.push({ code: "authoritative_state", message: "Generated material may not set or imply authoritative learner state." });
  }

  return { valid: issues.length === 0, issues };
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function jaccard(left: string, right: string): number {
  const a = new Set(left.split(" ").filter((word) => word.length > 2));
  const b = new Set(right.split(" ").filter((word) => word.length > 2));
  if (a.size === 0 || b.size === 0) return 0;
  const intersection = [...a].filter((word) => b.has(word)).length;
  return intersection / new Set([...a, ...b]).size;
}
