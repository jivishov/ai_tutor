import {
  publicStudySnapshotSchema,
  type ObjectiveContract,
  type PublicStudyEvent,
  type PublicStudySnapshot
} from "@atlas/contracts";
import { publicStudyEventSchema } from "@atlas/contracts";
import type { PrivateDomainEventRecord, PrivateStudyAggregate } from "./private-types.js";

export function toPublicStudySnapshot(privateStudy: PrivateStudyAggregate): PublicStudySnapshot {
  return publicStudySnapshotSchema.parse({
    id: privateStudy.id,
    version: privateStudy.version,
    lifecycle: privateStudy.lifecycle,
    episodePhase: privateStudy.episodePhase,
    learnerGoal: privateStudy.learnerGoal,
    confirmedQuestion: privateStudy.confirmedQuestion,
    objectives: privateStudy.objectives.map((objective) => ({
      contract: toPublicObjectiveContract(objective.contract),
      evidenceState: objective.evidenceState,
      retentionStage: objective.retentionStage,
      supportedFacetIds: [...objective.supportedFacetIds],
      unresolvedFacetIds: [...objective.unresolvedFacetIds]
    })),
    evidence: privateStudy.evidence.map((evidence) => ({
      id: evidence.id,
      objectiveId: evidence.objectiveId,
      requiredFacet: evidence.requiredFacet,
      result: evidence.result,
      scoringStatus: evidence.scoringStatus,
      independent: evidence.assistanceLevel === "independent" && !evidence.solutionPreviouslyExposed,
      contextFamily: evidence.contextFamily,
      recordedAt: evidence.recordedAt
    })),
    attachments: privateStudy.attachments.map((attachment) => ({
      id: attachment.id,
      mediaKind: attachment.mediaKind,
      state: attachment.state,
      width: attachment.width,
      height: attachment.height
    })),
    resources: privateStudy.resources.map((resource) => ({
      id: resource.id,
      title: resource.title,
      url: resource.url,
      sourceLabel: resource.sourceLabel,
      citationId: resource.citationId,
      availability: resource.availability,
      recommendationBasis: resource.recommendationBasis
    })),
    layout: privateStudy.layout === null ? null : {
      nodePositions: { ...privateStudy.layout.nodePositions },
      collapsedNodeIds: [...privateStudy.layout.collapsedNodeIds],
      selectedView: privateStudy.layout.selectedView,
      viewport: { ...privateStudy.layout.viewport }
    },
    updatedAt: privateStudy.updatedAt
  });
}

export function toPublicStudyEvent(privateEvent: PrivateDomainEventRecord): PublicStudyEvent {
  const event = privateEvent.publicEvent;
  const base = { eventId: event.eventId, studyId: event.studyId, studyVersion: event.studyVersion, occurredAt: event.occurredAt };
  switch (event.kind) {
    case "study_created":
    case "layout_preferences_changed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: {} });
    case "source_revision_added":
    case "source_confirmed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { sourceRevisionId: event.payload.sourceRevisionId } });
    case "source_analysis_updated":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { sourceRevisionId: event.payload.sourceRevisionId, status: event.payload.status } });
    case "diagnostic_updated":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { diagnosticId: event.payload.diagnosticId, status: event.payload.status, probesUsed: event.payload.probesUsed } });
    case "instruction_plan_created":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { planId: event.payload.planId, objectiveId: event.payload.objectiveId } });
    case "instruction_step_updated":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { planId: event.payload.planId, stepId: event.payload.stepId, status: event.payload.status, assistanceLevel: event.payload.assistanceLevel } });
    case "instruction_plan_paused":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { planId: event.payload.planId, reason: event.payload.reason } });
    case "assessment_started":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId, objectiveId: event.payload.objectiveId } });
    case "assessment_item_evaluated":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId, itemId: event.payload.itemId, evidenceId: event.payload.evidenceId, result: event.payload.result, scoringStatus: event.payload.scoringStatus } });
    case "assessment_hint_requested":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId, itemId: event.payload.itemId, assistanceLevel: event.payload.assistanceLevel } });
    case "evaluation_challenged":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId, itemId: event.payload.itemId, evidenceId: event.payload.evidenceId, resolution: event.payload.resolution } });
    case "remediation_started":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId, remediationId: event.payload.remediationId, cycleNumber: event.payload.cycleNumber } });
    case "remediation_completed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId, remediationId: event.payload.remediationId, nextRoundNumber: event.payload.nextRoundNumber } });
    case "objective_proposed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { objective: toPublicObjectiveContract(event.payload.objective) } });
    case "prerequisite_promoted":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { objectiveId: event.payload.objectiveId } });
    case "evidence_recorded":
      return publicStudyEventSchema.parse({
        ...base,
        kind: event.kind,
        payload: {
          evidence: {
            id: event.payload.evidence.id,
            objectiveId: event.payload.evidence.objectiveId,
            requiredFacet: event.payload.evidence.requiredFacet,
            result: event.payload.evidence.result,
            scoringStatus: event.payload.evidence.scoringStatus,
            independent: event.payload.evidence.independent,
            contextFamily: event.payload.evidence.contextFamily,
            recordedAt: event.payload.evidence.recordedAt
          }
        }
      });
    case "objective_state_changed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { objectiveId: event.payload.objectiveId, state: event.payload.state } });
    case "episode_phase_changed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { phase: event.payload.phase } });
    case "retention_scheduled":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { objectiveId: event.payload.objectiveId, stage: event.payload.stage, dueAt: event.payload.dueAt } });
    case "confidence_judgment_recorded":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { assessmentId: event.payload.assessmentId } });
    case "coach_exchange_added":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { exchangeId: event.payload.exchangeId, objectiveId: event.payload.objectiveId, ownerEntityId: event.payload.ownerEntityId, assistanceLevel: event.payload.assistanceLevel, freshTaskRequired: event.payload.freshTaskRequired } });
    case "presentation_preferences_changed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { preference: event.payload.preference } });
    case "study_lifecycle_changed":
      return publicStudyEventSchema.parse({ ...base, kind: event.kind, payload: { lifecycle: event.payload.lifecycle } });
  }
}

function toPublicObjectiveContract(contract: ObjectiveContract): ObjectiveContract {
  return {
    id: contract.id,
    studentFriendlyGoal: contract.studentFriendlyGoal,
    discipline: contract.discipline,
    courseLevel: contract.courseLevel,
    knowledgeType: contract.knowledgeType,
    sourceQuestionAlignment: contract.sourceQuestionAlignment,
    role: contract.role,
    requiredStatus: contract.requiredStatus,
    prerequisites: [...contract.prerequisites],
    requiredEvidenceFacets: contract.requiredEvidenceFacets.map((facet) => ({ ...facet })),
    acceptableTaskModels: [...contract.acceptableTaskModels],
    constructRelevantScoringCriteria: contract.constructRelevantScoringCriteria.map((criterion) => ({ ...criterion, facetIds: [...criterion.facetIds] })),
    boundaryCases: [...contract.boundaryCases],
    commonErrorHypotheses: [...contract.commonErrorHypotheses],
    confidenceBasis: contract.confidenceBasis,
    learnerConfirmedAt: contract.learnerConfirmedAt
  };
}
