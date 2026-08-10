import type { EpisodePhase, ObjectiveEvidenceState, RetentionStage, StudyLifecycle } from "@atlas/contracts";

export class DomainRuleError extends Error {
  readonly code = "invalid_transition" as const;

  constructor(readonly dimension: string, from: string, to: string) {
    super(`Invalid ${dimension} transition from ${from} to ${to}`);
    this.name = "DomainRuleError";
  }
}

const studyLifecycleTransitions: Readonly<Record<StudyLifecycle, readonly StudyLifecycle[]>> = {
  active: ["resetting"],
  resetting: ["active", "deleted"],
  deleted: []
};

const episodePhaseTransitions: Readonly<Record<EpisodePhase, readonly EpisodePhase[]>> = {
  drafting: ["diagnosing", "paused"],
  diagnosing: ["teaching", "checking", "paused"],
  teaching: ["checking", "paused"],
  checking: ["remediating", "complete", "paused"],
  remediating: ["teaching", "checking", "paused"],
  complete: ["paused"],
  paused: ["drafting", "diagnosing", "teaching", "checking", "remediating", "complete"]
};

const objectiveEvidenceTransitions: Readonly<Record<ObjectiveEvidenceState, readonly ObjectiveEvidenceState[]>> = {
  unassessed: ["learning"],
  learning: ["demonstrated_now", "needs_revisit"],
  demonstrated_now: ["needs_revisit"],
  needs_revisit: ["learning", "demonstrated_now"]
};

const retentionTransitions: Readonly<Record<RetentionStage, readonly RetentionStage[]>> = {
  not_scheduled: ["review_due_1"],
  review_due_1: ["review_1_demonstrated", "review_failed"],
  review_1_demonstrated: ["review_due_2"],
  review_due_2: ["demonstrated_after_delay", "review_failed"],
  demonstrated_after_delay: ["review_failed"],
  review_failed: ["review_due_1", "review_due_2"]
};

export function transitionStudyLifecycle(from: StudyLifecycle, to: StudyLifecycle): StudyLifecycle {
  return transition("study_lifecycle", studyLifecycleTransitions, from, to);
}

export function transitionEpisodePhase(from: EpisodePhase, to: EpisodePhase): EpisodePhase {
  return transition("episode_phase", episodePhaseTransitions, from, to);
}

export function transitionObjectiveEvidence(from: ObjectiveEvidenceState, to: ObjectiveEvidenceState): ObjectiveEvidenceState {
  return transition("objective_evidence", objectiveEvidenceTransitions, from, to);
}

export function transitionRetentionStage(from: RetentionStage, to: RetentionStage): RetentionStage {
  return transition("retention_stage", retentionTransitions, from, to);
}

function transition<T extends string>(dimension: string, transitions: Readonly<Record<T, readonly T[]>>, from: T, to: T): T {
  if (!transitions[from].includes(to)) throw new DomainRuleError(dimension, from, to);
  return to;
}
