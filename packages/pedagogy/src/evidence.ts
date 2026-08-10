import type {
  BlockingEvidenceRecord,
  EvidenceRecord,
  ObjectiveContract,
  ObjectiveEvidenceState
} from "@atlas/contracts";

export type FacetDecision = {
  facetId: string;
  supported: boolean;
  independentSupportCount: number;
  distinctContextCount: number;
  transferPresent: boolean;
  reasoningPresent: boolean;
  blockers: string[];
};

export type EvidenceDecision = {
  objectiveId: string;
  state: ObjectiveEvidenceState;
  supportedFacetIds: string[];
  unresolvedFacetIds: string[];
  facets: FacetDecision[];
  reasons: string[];
};

export function evaluateEvidenceSufficiency(objective: ObjectiveContract, evidence: readonly EvidenceRecord[]): EvidenceDecision {
  const relevant = evidence.filter((record) => record.objectiveId === objective.id);
  const unresolvedContradictions = relevant.filter((record) => record.contradictsClaim && record.contradictionResolvedAt === null);

  const facets = objective.requiredEvidenceFacets.map((facet): FacetDecision => {
    const forFacet = relevant.filter((record) => record.requiredFacet === facet.id);
    const independentSupport = forFacet.filter(isDecisiveSupport);
    const contextCount = new Set(independentSupport.map((record) => record.contextFamily)).size;
    const transferPresent = !facet.requiresTransfer || independentSupport.some((record) => record.taskModel === "transfer" && record.demonstratesTransfer);
    const reasoningPresent = !facet.requiresReasoning || independentSupport.some((record) => ["constructed_response", "self_explanation", "transfer", "discrimination", "investigation"].includes(record.taskModel) && record.demonstratesReasoning);
    const blockers: string[] = [];

    if (independentSupport.length < facet.minimumIndependentTasks) blockers.push("more_independent_tasks_needed");
    if (contextCount < facet.minimumIndependentTasks) blockers.push("different_surface_features_needed");
    if (!transferPresent) blockers.push("transfer_evidence_needed");
    if (!reasoningPresent) blockers.push("reasoning_evidence_needed");
    if (unresolvedContradictions.some((record) => record.requiredFacet === facet.id)) blockers.push("unresolved_contradiction");

    return {
      facetId: facet.id,
      supported: blockers.length === 0,
      independentSupportCount: independentSupport.length,
      distinctContextCount: contextCount,
      transferPresent,
      reasoningPresent,
      blockers
    };
  });

  const confirmed = objective.learnerConfirmedAt !== null;
  const allFacetsSupported = facets.every((facet) => facet.supported);
  const demonstrated = confirmed && allFacetsSupported && unresolvedContradictions.length === 0;
  const reasons = facets.flatMap((facet) => facet.blockers.map((blocker) => `${facet.facetId}:${blocker}`));
  if (!confirmed) reasons.push("learner_confirmation_required");

  return {
    objectiveId: objective.id,
    state: demonstrated ? "demonstrated_now" : relevant.length > 0 ? "learning" : "unassessed",
    supportedFacetIds: facets.filter((facet) => facet.supported).map((facet) => facet.facetId),
    unresolvedFacetIds: facets.filter((facet) => !facet.supported).map((facet) => facet.facetId),
    facets,
    reasons
  };
}

export function promoteBlockingPrerequisite(
  objective: ObjectiveContract,
  evidence: readonly BlockingEvidenceRecord[]
): ObjectiveContract {
  if (objective.role !== "prerequisite_candidate" || objective.requiredStatus === "required") return objective;
  const corroborating = evidence.filter(
    (record) =>
      record.prerequisiteObjectiveId === objective.id &&
      record.observedGap &&
      record.blocksTarget &&
      record.assistanceLevel === "independent" &&
      record.scoringStatus === "valid"
  );
  const decisiveObservation = corroborating.some(
    (record) => record.unambiguous && ["independent_source_attempt", "discriminating_probe"].includes(record.observationKind)
  );
  if (decisiveObservation) return { ...objective, requiredStatus: "required" };
  const provisional = corroborating.filter((record) => record.observationKind === "provisional_error_hypothesis");
  const distinctAttempts = new Set(provisional.map((record) => record.attemptId)).size;
  const distinctContexts = new Set(provisional.map((record) => record.contextFamily)).size;
  if (distinctAttempts < 2 || distinctContexts < 2) return objective;
  return { ...objective, requiredStatus: "required" };
}

export function studyMayComplete(objectives: readonly ObjectiveContract[], evidence: readonly EvidenceRecord[]): boolean {
  const gated = objectives.filter(
    (objective) => objective.role === "target" || (objective.role === "prerequisite_candidate" && objective.requiredStatus === "required")
  );
  if (!gated.some((objective) => objective.role === "target")) return false;
  const byObjective = new Map(gated.map((objective) => [objective.id, evaluateEvidenceSufficiency(objective, evidence)]));
  return gated.every((objective) => byObjective.get(objective.id)?.state === "demonstrated_now");
}

function isDecisiveSupport(record: EvidenceRecord): boolean {
  return (
    record.assistanceLevel === "independent" &&
    !record.solutionPreviouslyExposed &&
    record.scoringStatus === "valid" &&
    record.result === "supported" &&
    record.revisionHistory.length === 0 &&
    !record.contradictsClaim
  );
}
