import type { AssessmentBlueprint, EvidenceRecord, ObjectiveContract } from "@atlas/contracts";
import { assessmentBlueprintSchema } from "@atlas/contracts";
import { evaluateEvidenceSufficiency, type EvidenceDecision } from "./evidence.js";

export type CheckpointDisposition = "continue" | "demonstrated_now" | "remediate";

export function buildAssessmentBlueprint(
  objective: ObjectiveContract,
  evidence: readonly EvidenceRecord[]
): AssessmentBlueprint {
  const decision = evaluateEvidenceSufficiency(objective, evidence);
  const unresolvedFacetIds = decision.unresolvedFacetIds;
  if (unresolvedFacetIds.length === 0) {
    throw new Error("An assessment blueprint requires at least one unresolved evidence facet.");
  }

  const unresolved = objective.requiredEvidenceFacets.filter((facet) => unresolvedFacetIds.includes(facet.id));
  const requiredIndependentTasks = unresolved.reduce((total, facet) => total + facet.minimumIndependentTasks, 0);
  const complex = requiredIndependentTasks > 6;
  const maximumItems = complex ? Math.min(8, Math.max(7, requiredIndependentTasks)) : Math.min(6, Math.max(3, requiredIndependentTasks + 1));

  return assessmentBlueprintSchema.parse({
    objectiveId: objective.id,
    unresolvedFacetIds,
    minimumItems: 3,
    maximumItems,
    complexEvidenceRationale: complex
      ? `${requiredIndependentTasks} independent observations are required across ${unresolved.length} unresolved facets; the extra items are reserved only for those documented facets.`
      : null,
    stopWhenSufficient: true
  });
}

export function checkpointDisposition(
  blueprint: AssessmentBlueprint,
  itemsAnsweredThisRound: number,
  decision: EvidenceDecision
): CheckpointDisposition {
  if (itemsAnsweredThisRound < blueprint.minimumItems) return "continue";
  if (decision.state === "demonstrated_now") return "demonstrated_now";
  if (itemsAnsweredThisRound < blueprint.maximumItems) return "continue";
  return "remediate";
}
