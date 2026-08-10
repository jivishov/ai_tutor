import type {
  AtlasLayoutPreferences,
  EpisodePhase,
  ObjectiveContract,
  ObjectiveEvidenceState,
  PublicResource,
  PublicStudyEvent,
  RetentionStage,
  StudyLifecycle
} from "@atlas/contracts";

export type PrivateDomainEventRecord = {
  publicEvent: PublicStudyEvent;
  privatePayload: unknown;
  providerReasoning: string | null;
};

export type PrivateObjectiveRecord = {
  contract: ObjectiveContract;
  evidenceState: ObjectiveEvidenceState;
  retentionStage: RetentionStage;
  supportedFacetIds: string[];
  unresolvedFacetIds: string[];
  answerKey: unknown;
  privateRubric: unknown;
};

export type PrivateEvidenceRecord = {
  id: string;
  objectiveId: string;
  requiredFacet: string;
  result: "supported" | "partially_supported" | "not_yet_supported" | "needs_clarification" | "unscorable";
  scoringStatus: "valid" | "ambiguous" | "unscorable" | "disputed" | "evaluator_failed";
  assistanceLevel: "independent" | "prompt_only" | "strategy_hint" | "worked_step" | "solution_exposed";
  solutionPreviouslyExposed: boolean;
  contextFamily: string;
  recordedAt: string;
  response: string;
  evaluatorReasoning: string | null;
};

export type PrivateAttachmentRecord = {
  id: string;
  mediaKind: "question_screenshot";
  state: "staged" | "ready" | "deleting" | "cleanup_pending";
  width: number | null;
  height: number | null;
  localPath: string;
  sha256: string;
  providerFileId: string | null;
  credentialFingerprint: string | null;
};

export type PrivateStudyAggregate = {
  id: string;
  version: number;
  lifecycle: StudyLifecycle;
  episodePhase: EpisodePhase;
  learnerGoal: string | null;
  confirmedQuestion: string | null;
  objectives: PrivateObjectiveRecord[];
  evidence: PrivateEvidenceRecord[];
  attachments: PrivateAttachmentRecord[];
  resources: PublicResource[];
  layout: AtlasLayoutPreferences | null;
  updatedAt: string;
  providerReasoning: string | null;
  cleanupCredentialFingerprint: string | null;
};
