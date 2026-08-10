import type Database from "better-sqlite3";
import {
  evidenceRecordSchema,
  lifecycleMutationRequestSchema,
  objectiveContractSchema,
  publicCleanupStatusSchema,
  publicProviderJobSchema,
  publicStudyHistoryItemSchema,
  publicStudyRecoverySchema,
  studyCommandSchema,
  type DueReview,
  type EvidenceRecord,
  type PublicCleanupStatus,
  type PublicObjectiveState,
  type PublicStudyHistoryItem,
  type PublicStudyRecovery
} from "@atlas/contracts";
import { evaluateEvidenceSufficiency } from "@atlas/pedagogy";
import { AttachmentCleanupService, credentialFingerprint } from "../attachments/cleanup-service.js";
import { IdempotentCommandBoundary } from "../commands/idempotent-command-boundary.js";
import type { Clock } from "../infrastructure/ports.js";
import { IntakeNotFoundError } from "../intake/intake-service.js";
import { IntakeService } from "../intake/intake-service.js";
import { InstructionService } from "../instruction/instruction-service.js";
import { AssessmentService } from "../assessment/assessment-service.js";
import { PresentationService } from "../presentation/presentation-service.js";
import { checkpointAndTruncateWal } from "../db.js";
import { noPrivateDataFiles, type StudyPrivateFileStore } from "./private-data-file-store.js";
import { toPublicStatus } from "../provider/operation-coordinator.js";
import type { CoachService } from "../coach/coach-service.js";
import type { ResourceService } from "../resources/resource-service.js";
import type { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";

export class StudyLifecycleService {
  private readonly commands: IdempotentCommandBoundary;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly clock: Clock,
    private readonly cleanup: AttachmentCleanupService,
    private readonly currentApiKey: () => string | null,
    private readonly intake: IntakeService,
    private readonly instruction: InstructionService,
    private readonly assessment: AssessmentService,
    private readonly privateFiles: StudyPrivateFileStore = noPrivateDataFiles,
    private readonly presentation: PresentationService = new PresentationService(sqlite, clock),
    private readonly coaching?: Pick<CoachService, "listPublic">,
    private readonly resources?: Pick<ResourceService, "getLatest">,
    private readonly providerOperations?: Pick<ProviderOperationCoordinator, "cancelStudy">
  ) {
    this.commands = new IdempotentCommandBoundary(sqlite);
  }

  history(): PublicStudyHistoryItem[] {
    const rows = this.sqlite.prepare("SELECT id, learner_goal, confirmed_question, episode_phase, updated_at FROM studies WHERE lifecycle <> 'deleted' ORDER BY updated_at DESC").all() as Array<{
      id: string; learner_goal: string | null; confirmed_question: string | null; episode_phase: string; updated_at: string;
    }>;
    return rows.map((row) => {
      const dueReview = this.dueReview(row.id);
      const needsRevisit = Boolean(this.sqlite.prepare("SELECT 1 FROM objectives WHERE study_id = ? AND superseded_at IS NULL AND evidence_state = 'needs_revisit'").get(row.id));
      const status = needsRevisit ? "needs_revisit" : dueReview ? "review_due" : row.episode_phase === "paused" ? "paused" : row.episode_phase === "complete" ? "session_goals_demonstrated" : "active";
      const label = status === "needs_revisit" ? "Needs revisit" : status === "review_due" ? "Review due" : status === "paused" ? "Paused" : status === "session_goals_demonstrated" ? "Session goals demonstrated" : "Active";
      return publicStudyHistoryItemSchema.parse({
        id: row.id,
        title: row.confirmed_question ?? row.learner_goal ?? "New local study",
        status,
        statusLabel: label,
        episodePhase: row.episode_phase,
        dueReview,
        cleanup: this.cleanupStatus(row.id),
        updatedAt: row.updated_at
      });
    });
  }

  async resumeInterruptedCleanup(): Promise<number> {
    const deletingAttachments = this.sqlite.prepare("SELECT id FROM attachments WHERE state = 'deleting' ORDER BY created_at").all() as Array<{ id: string }>;
    for (const attachment of deletingAttachments) await this.cleanup.remove(attachment.id);
    const studies = this.sqlite.prepare("SELECT id, cleanup_target FROM studies WHERE lifecycle = 'resetting' AND cleanup_target IN ('active', 'deleted') ORDER BY updated_at").all() as Array<{ id: string; cleanup_target: "active" | "deleted" }>;
    for (const study of studies) await this.finalizeCleanup(study.id, study.cleanup_target);
    return deletingAttachments.length + studies.length;
  }

  recovery(studyId: string): PublicStudyRecovery {
    return this.buildRecovery(studyId, true);
  }

  recoveryForProjection(studyId: string): PublicStudyRecovery {
    return this.buildRecovery(studyId, false);
  }

  private buildRecovery(studyId: string, redactDelayedRetrieval: boolean): PublicStudyRecovery {
    const study = this.sqlite.prepare("SELECT * FROM studies WHERE id = ? AND lifecycle <> 'deleted'").get(studyId) as StudyRow | undefined;
    if (!study) throw new IntakeNotFoundError("study");
    const source = this.sqlite.prepare("SELECT id FROM source_revisions WHERE study_id = ? AND superseded_at IS NULL ORDER BY revision_number DESC LIMIT 1").get(studyId) as { id: string } | undefined;
    const diagnostic = source ? this.sqlite.prepare("SELECT id FROM diagnostic_sessions WHERE source_revision_id = ? AND status <> 'superseded'").get(source.id) as { id: string } | undefined : undefined;
    const plan = this.sqlite.prepare("SELECT id FROM instruction_plans WHERE study_id = ? AND superseded_at IS NULL ORDER BY updated_at DESC LIMIT 1").get(studyId) as { id: string } | undefined;
    const assessment = this.sqlite.prepare("SELECT s.id FROM assessment_sessions s JOIN instruction_plans ip ON ip.id = s.instruction_plan_id JOIN objectives o ON o.id = s.objective_id JOIN source_revisions sr ON sr.id = ip.source_revision_id WHERE s.study_id = ? AND s.status <> 'prerequisite_reset' AND ip.superseded_at IS NULL AND o.superseded_at IS NULL AND sr.superseded_at IS NULL ORDER BY s.updated_at DESC LIMIT 1").get(studyId) as { id: string } | undefined;
    const presentation = this.presentation.get(studyId);
    const jobs = this.publicJobs(studyId);
    // The assessment DTO must always preserve the uncued-retrieval redaction
    // contract. Projection-only recovery may retain server-side source context
    // so the Flow mapper can emit its withheld boundary, but it must never
    // reconstruct an unredacted public assessment session first.
    const assessmentSession = assessment ? this.assessment.getSession(assessment.id, true) : null;
    const preResponseRetrieval = redactDelayedRetrieval && (assessmentSession?.delayedRetrievalStage === "awaiting_confidence" || assessmentSession?.delayedRetrievalStage === "awaiting_response");
    const phase = assessment ? "assessment" : plan ? "instruction" : diagnostic ? (presentation ? "diagnostic" : "route_selection") : source && this.intake.requireSourceRevision(source.id).analysisStatus === "ready" ? "confirmation" : "intake";
    return publicStudyRecoverySchema.parse({
      studyId,
      studyVersion: study.version,
      phase,
      presentationPreference: presentation?.preference ?? null,
      presentationRevision: presentation?.presentationRevision ?? 0,
      sourceRevision: preResponseRetrieval ? null : source ? this.intake.requireSourceRevision(source.id) : null,
      diagnostic: preResponseRetrieval ? null : diagnostic ? this.intake.getDiagnostic(diagnostic.id) : null,
      instructionPlan: preResponseRetrieval ? null : plan ? this.instruction.getPlan(plan.id) : null,
      assessment: assessmentSession,
      coachExchanges: preResponseRetrieval ? [] : this.coaching?.listPublic(studyId) ?? [],
      resourceCollection: preResponseRetrieval ? null : this.resources?.getLatest(studyId) ?? null,
      objectives: preResponseRetrieval ? [] : this.objectiveStates(studyId),
      dueReview: preResponseRetrieval ? null : this.dueReview(studyId),
      recovery: {
        sourceRevisionCount: count(this.sqlite, "source_revisions", studyId),
        episodeCount: count(this.sqlite, "episodes", studyId),
        attemptCount: count(this.sqlite, "attempts", studyId),
        evidenceCount: count(this.sqlite, "evidence_records", studyId),
        jobStatuses: jobs.map((job) => job.status),
        jobs,
        generatedArtifactCount: count(this.sqlite, "generated_artifacts", studyId),
        layoutPreferences: null,
        unknownProviderOutcomeRequiresAction: jobs.some((job) => job.status === "unknown_outcome")
      }
    });
  }

  async removeSource(studyId: string, sourceRevisionId: string, rawInput: unknown): Promise<{ studyVersion: number; cleanup: PublicCleanupStatus }> {
    const input = lifecycleMutationRequestSchema.parse(rawInput);
    const duplicate = this.sqlite.prepare("SELECT study_version FROM domain_events WHERE command_id = ? AND study_id = ?").get(input.commandId, studyId) as { study_version: number } | undefined;
    if (duplicate) return { studyVersion: duplicate.study_version, cleanup: this.cleanupStatus(studyId) };
    const source = this.sqlite.prepare("SELECT id FROM source_revisions WHERE id = ? AND study_id = ? AND superseded_at IS NULL").get(sourceRevisionId, studyId) as { id: string } | undefined;
    if (!source) throw new IntakeNotFoundError("source_revision");
    return this.cleanupStudy(studyId, input, "active", {
      kind: "remove_source",
      payload: { sourceRevisionId },
      event: { kind: "source_analysis_updated", payload: { sourceRevisionId, status: "superseded" } }
    });
  }

  async resetStudy(studyId: string, rawInput: unknown): Promise<{ studyVersion: number; cleanup: PublicCleanupStatus }> {
    return this.resetOrDelete(studyId, rawInput, false);
  }

  async deleteStudy(studyId: string, rawInput: unknown): Promise<{ studyVersion: number; cleanup: PublicCleanupStatus }> {
    return this.resetOrDelete(studyId, rawInput, true);
  }

  private async resetOrDelete(studyId: string, rawInput: unknown, deleting: boolean): Promise<{ studyVersion: number; cleanup: PublicCleanupStatus }> {
    const input = lifecycleMutationRequestSchema.parse(rawInput);
    return this.cleanupStudy(studyId, input, deleting ? "deleted" : "active", {
      kind: deleting ? "delete_study" : "reset_study",
      payload: {},
      event: { kind: "study_lifecycle_changed", payload: { lifecycle: "resetting" } }
    });
  }

  private async cleanupStudy(
    studyId: string,
    input: { commandId: string; expectedStudyVersion: number },
    target: "active" | "deleted",
    action: {
      kind: "remove_source" | "reset_study" | "delete_study";
      payload: { sourceRevisionId: string } | Record<string, never>;
      event: { kind: "source_analysis_updated"; payload: { sourceRevisionId: string; status: "superseded" } } | { kind: "study_lifecycle_changed"; payload: { lifecycle: "resetting" } };
    }
  ): Promise<{ studyVersion: number; cleanup: PublicCleanupStatus }> {
    const remoteCleanupRequested = Boolean(this.sqlite.prepare("SELECT 1 FROM provider_handles ph JOIN attachments a ON a.id = ph.attachment_id WHERE a.study_id = ? AND ph.deleted_at IS NULL LIMIT 1").get(studyId));
    const command = studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind: action.kind, payload: action.payload });
    const applied = this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      context.sqlite.prepare("UPDATE source_revisions SET analysis_status = 'superseded', superseded_at = COALESCE(superseded_at, ?) WHERE study_id = ?").run(now, studyId);
      this.cancelStudyJobs(context.sqlite, studyId, now);
      context.sqlite.prepare("UPDATE attachments SET state = 'deleting' WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("UPDATE studies SET lifecycle = 'resetting', cleanup_target = ?, updated_at = ? WHERE id = ?").run(target, now, studyId);
      context.sqlite.prepare("DELETE FROM source_revisions WHERE study_id = ?").run(studyId);
      purgeStudyContentRows(context.sqlite, studyId, true);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, ...action.event, occurredAt: now } };
    });
    const attachments = this.sqlite.prepare("SELECT id FROM attachments WHERE study_id = ?").all(studyId) as Array<{ id: string }>;
    for (const attachment of attachments) await this.cleanup.remove(attachment.id);
    await this.finalizeCleanup(studyId, target);
    return { studyVersion: applied.event.studyVersion, cleanup: this.cleanupStatus(studyId, { remoteCleanupRequested }) };
  }

  private async finalizeCleanup(studyId: string, target: "active" | "deleted"): Promise<void> {
    await this.privateFiles.removeAll(studyId);
    const remainingAttachments = Number((this.sqlite.prepare("SELECT count(*) AS count FROM attachments WHERE study_id = ?").get(studyId) as { count: number }).count);
    if (remainingAttachments > 0) throw new Error("attachment_cleanup_incomplete");
    this.sqlite.transaction(() => {
      purgeStudyContentRows(this.sqlite, studyId);
      this.sqlite.prepare("UPDATE studies SET lifecycle = 'resetting', cleanup_target = ?, episode_phase = 'drafting', learner_goal = NULL, confirmed_question = NULL, updated_at = ? WHERE id = ?")
        .run(target, this.clock.now().toISOString(), studyId);
    }).immediate();
    checkpointAndTruncateWal(this.sqlite);
    this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE studies SET lifecycle = ?, cleanup_target = NULL, updated_at = ? WHERE id = ?")
        .run(target, this.clock.now().toISOString(), studyId);
    }).immediate();
    checkpointAndTruncateWal(this.sqlite);
  }

  private cancelStudyJobs(sqlite: Database.Database, studyId: string, now: string): void {
    if (this.providerOperations) this.providerOperations.cancelStudy(studyId);
    else sqlite.prepare("UPDATE jobs SET status = 'canceled', finished_at = COALESCE(finished_at, ?), updated_at = ? WHERE study_id = ? AND status IN ('queued', 'awaiting_confirmation', 'running', 'blocked_auth', 'leased', 'dispatching')")
      .run(now, now, studyId);
    sqlite.prepare("UPDATE outbox SET dispatched_at = COALESCE(dispatched_at, ?) WHERE study_id = ?").run(now, studyId);
  }

  private dueReview(studyId: string): DueReview | null {
    const row = this.sqlite.prepare("SELECT rs.objective_id, rs.review_number, rs.due_at FROM retention_schedule rs JOIN objectives o ON o.id = rs.objective_id WHERE rs.study_id = ? AND rs.completed_at IS NULL AND rs.stage IN ('review_due_1', 'review_due_2') AND o.superseded_at IS NULL AND rs.due_at <= ? ORDER BY rs.due_at LIMIT 1")
      .get(studyId, this.clock.now().toISOString()) as { objective_id: string; review_number: 1 | 2; due_at: string } | undefined;
    if (!row) return null;
    const overdue = new Date(row.due_at).getTime() < this.clock.now().getTime();
    return { objectiveId: row.objective_id, reviewNumber: row.review_number, dueAt: row.due_at, overdue, statusLabel: overdue ? "Review overdue" : "Review due" };
  }

  private cleanupStatus(studyId: string, options: { remoteCleanupRequested?: boolean } = {}): PublicCleanupStatus {
    const localRecords = countLocalStudyContent(this.sqlite, studyId);
    const debt = this.sqlite.prepare("SELECT credential_fingerprint FROM cleanup_debt WHERE study_id = ? AND resolved_at IS NULL").all(studyId) as Array<{ credential_fingerprint: string }>;
    let providerCleanup: PublicCleanupStatus["providerCleanup"] = options.remoteCleanupRequested ? "complete" : "not_needed";
    if (debt.length) {
      const key = this.currentApiKey();
      providerCleanup = key && debt.every((row) => row.credential_fingerprint === credentialFingerprint(key)) ? "retry_pending" : "pending_key";
    }
    return publicCleanupStatusSchema.parse({ localData: localRecords === 0 ? "removed" : "present", providerCleanup });
  }

  private objectiveStates(studyId: string): PublicObjectiveState[] {
    const rows = this.sqlite.prepare("SELECT id, contract_json, evidence_state, retention_stage FROM objectives WHERE study_id = ? AND superseded_at IS NULL ORDER BY created_at").all(studyId) as Array<{ id: string; contract_json: string; evidence_state: PublicObjectiveState["evidenceState"]; retention_stage: PublicObjectiveState["retentionStage"] }>;
    return rows.map((row) => {
      const contract = objectiveContractSchema.parse(JSON.parse(row.contract_json));
      const decision = evaluateEvidenceSufficiency(contract, loadEvidence(this.sqlite, row.id));
      return { contract, evidenceState: row.evidence_state, retentionStage: row.retention_stage, supportedFacetIds: decision.supportedFacetIds, unresolvedFacetIds: decision.unresolvedFacetIds };
    });
  }

  private publicJobs(studyId: string) {
    const rows = this.sqlite.prepare("SELECT j.*, COALESCE(NULLIF(j.operation_kind, 'legacy_operation'), (SELECT o.job_kind FROM outbox o WHERE o.operation_key = j.operation_key LIMIT 1)) AS public_operation_kind FROM jobs j WHERE j.study_id = ? ORDER BY j.created_at, j.id").all(studyId) as Array<Record<string, unknown>>;
    return rows.flatMap((row) => {
      try {
        const publicError = row.public_error_json ? JSON.parse(String(row.public_error_json)) as Record<string, unknown> : null;
        return [publicProviderJobSchema.parse({
          id: row.id,
          studyId: row.study_id,
          operationKind: row.public_operation_kind,
          status: toPublicStatus(String(row.status)),
          predecessorJobId: row.predecessor_job_id ?? null,
          possibleDuplicateCost: Boolean(row.predecessor_job_id),
          error: publicError && typeof publicError.code === "string" && typeof publicError.message === "string" ? { code: publicError.code, message: publicError.message } : null,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        })];
      } catch { return []; }
    });
  }
}

export function countLocalStudyContent(sqlite: Database.Database, studyId: string): number {
  return localContentCountQueries.reduce((total, query) => {
    const row = sqlite.prepare(query).get(studyId) as { count: number };
    return total + Number(row.count);
  }, 0);
}

function purgeStudyContentRows(sqlite: Database.Database, studyId: string, preservePrivateFiles = false): void {
  const statements = [
    "DELETE FROM prerequisite_detours WHERE study_id = ?",
    "DELETE FROM confidence_judgments WHERE study_id = ?",
    "DELETE FROM blocking_evidence_records WHERE study_id = ?",
    "DELETE FROM assessment_feedback WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
    "DELETE FROM assessment_challenges WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
    "DELETE FROM remediation_plans WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
    "DELETE FROM assessment_item_pool WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
    "DELETE FROM assessment_item_secrets WHERE item_id IN (SELECT ai.id FROM assessment_items ai JOIN assessment_sessions s ON s.id = ai.session_id WHERE s.study_id = ?)",
    "DELETE FROM assessment_items WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
    "DELETE FROM assessment_sessions WHERE study_id = ?",
    "DELETE FROM instruction_task_secrets WHERE step_id IN (SELECT s.id FROM instruction_steps s JOIN instruction_plans p ON p.id = s.plan_id WHERE p.study_id = ?)",
    "DELETE FROM instruction_steps WHERE plan_id IN (SELECT id FROM instruction_plans WHERE study_id = ?)",
    "DELETE FROM instruction_plans WHERE study_id = ?",
    "DELETE FROM diagnostic_probes WHERE diagnostic_id IN (SELECT id FROM diagnostic_sessions WHERE study_id = ?)",
    "DELETE FROM diagnostic_sessions WHERE study_id = ?",
    "DELETE FROM evidence_records WHERE study_id = ?",
    "DELETE FROM attempts WHERE study_id = ?",
    "DELETE FROM retention_schedule WHERE study_id = ?",
    "DELETE FROM coach_exposure_ledger WHERE study_id = ?",
    "DELETE FROM coach_exchanges WHERE study_id = ?",
    "DELETE FROM resources WHERE study_id = ?",
    "DELETE FROM resource_explorations WHERE study_id = ?",
    "DELETE FROM episodes WHERE study_id = ?",
    "DELETE FROM objectives WHERE study_id = ?",
    "DELETE FROM source_revisions WHERE study_id = ?",
    "DELETE FROM generated_artifacts WHERE study_id = ?",
    "DELETE FROM public_stream_events WHERE study_id = ?",
    "DELETE FROM provider_operations WHERE study_id = ?",
    "DELETE FROM outbox WHERE study_id = ?",
    "DELETE FROM jobs WHERE study_id = ?",
    "DELETE FROM atlas_layout_preferences WHERE study_id = ?",
    "DELETE FROM presentation_preference_commands WHERE study_id = ?",
    "DELETE FROM presentation_preferences WHERE study_id = ?",
    "DELETE FROM flow_layout_commands WHERE study_id = ?",
    "DELETE FROM flow_layout_preferences WHERE study_id = ?",
    "DELETE FROM atlas_overview_layout_commands WHERE study_id = ?",
    "DELETE FROM atlas_overview_layout_preferences WHERE study_id = ?",
    ...(preservePrivateFiles ? [] : ["DELETE FROM private_data_files WHERE study_id = ?"]),
    "DELETE FROM domain_events WHERE study_id = ?"
  ];
  for (const statement of statements) sqlite.prepare(statement).run(studyId);
}

const localContentCountQueries = [
  "SELECT CASE WHEN learner_goal IS NOT NULL OR confirmed_question IS NOT NULL OR cleanup_target IS NOT NULL THEN 1 ELSE 0 END AS count FROM studies WHERE id = ?",
  "SELECT count(*) AS count FROM attachments WHERE study_id = ?",
  "SELECT count(*) AS count FROM provider_handles WHERE attachment_id IN (SELECT id FROM attachments WHERE study_id = ?)",
  "SELECT count(*) AS count FROM source_revisions WHERE study_id = ?",
  "SELECT count(*) AS count FROM objectives WHERE study_id = ?",
  "SELECT count(*) AS count FROM diagnostic_sessions WHERE study_id = ?",
  "SELECT count(*) AS count FROM diagnostic_probes WHERE diagnostic_id IN (SELECT id FROM diagnostic_sessions WHERE study_id = ?)",
  "SELECT count(*) AS count FROM episodes WHERE study_id = ?",
  "SELECT count(*) AS count FROM instruction_plans WHERE study_id = ?",
  "SELECT count(*) AS count FROM instruction_steps WHERE plan_id IN (SELECT id FROM instruction_plans WHERE study_id = ?)",
  "SELECT count(*) AS count FROM instruction_task_secrets WHERE step_id IN (SELECT s.id FROM instruction_steps s JOIN instruction_plans p ON p.id = s.plan_id WHERE p.study_id = ?)",
  "SELECT count(*) AS count FROM assessment_sessions WHERE study_id = ?",
  "SELECT count(*) AS count FROM prerequisite_detours WHERE study_id = ?",
  "SELECT count(*) AS count FROM confidence_judgments WHERE study_id = ?",
  "SELECT count(*) AS count FROM blocking_evidence_records WHERE study_id = ?",
  "SELECT count(*) AS count FROM assessment_items WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
  "SELECT count(*) AS count FROM assessment_item_secrets WHERE item_id IN (SELECT ai.id FROM assessment_items ai JOIN assessment_sessions s ON s.id = ai.session_id WHERE s.study_id = ?)",
  "SELECT count(*) AS count FROM assessment_item_pool WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
  "SELECT count(*) AS count FROM assessment_feedback WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
  "SELECT count(*) AS count FROM assessment_challenges WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
  "SELECT count(*) AS count FROM remediation_plans WHERE session_id IN (SELECT id FROM assessment_sessions WHERE study_id = ?)",
  "SELECT count(*) AS count FROM attempts WHERE study_id = ?",
  "SELECT count(*) AS count FROM evidence_records WHERE study_id = ?",
  "SELECT count(*) AS count FROM domain_events WHERE study_id = ?",
  "SELECT count(*) AS count FROM outbox WHERE study_id = ?",
  "SELECT count(*) AS count FROM jobs WHERE study_id = ?",
  "SELECT count(*) AS count FROM retention_schedule WHERE study_id = ?",
  "SELECT count(*) AS count FROM coach_exchanges WHERE study_id = ?",
  "SELECT count(*) AS count FROM coach_exposure_ledger WHERE study_id = ?",
  "SELECT count(*) AS count FROM resources WHERE study_id = ?",
  "SELECT count(*) AS count FROM resource_explorations WHERE study_id = ?",
  "SELECT count(*) AS count FROM generated_artifacts WHERE study_id = ?",
  "SELECT count(*) AS count FROM public_stream_events WHERE study_id = ?",
  "SELECT count(*) AS count FROM provider_operations WHERE study_id = ?",
  "SELECT count(*) AS count FROM atlas_layout_preferences WHERE study_id = ?",
  "SELECT count(*) AS count FROM presentation_preferences WHERE study_id = ?",
  "SELECT count(*) AS count FROM presentation_preference_commands WHERE study_id = ?",
  "SELECT count(*) AS count FROM flow_layout_preferences WHERE study_id = ?",
  "SELECT count(*) AS count FROM flow_layout_commands WHERE study_id = ?",
  "SELECT count(*) AS count FROM atlas_overview_layout_preferences WHERE study_id = ?",
  "SELECT count(*) AS count FROM atlas_overview_layout_commands WHERE study_id = ?",
  "SELECT count(*) AS count FROM private_data_files WHERE study_id = ?"
] as const;

function count(sqlite: Database.Database, table: string, studyId: string): number {
  const allowed = new Set(["source_revisions", "episodes", "attempts", "evidence_records", "generated_artifacts"]);
  if (!allowed.has(table)) throw new Error("Unsupported recovery table");
  return Number((sqlite.prepare(`SELECT count(*) AS count FROM ${table} WHERE study_id = ?`).get(studyId) as { count: number }).count);
}

function loadEvidence(sqlite: Database.Database, objectiveId: string): EvidenceRecord[] {
  const rows = sqlite.prepare("SELECT er.*, a.response FROM evidence_records er JOIN attempts a ON a.id = er.attempt_id WHERE er.objective_id = ? ORDER BY er.recorded_at").all(objectiveId) as Array<Record<string, unknown>>;
  return rows.map((row) => evidenceRecordSchema.parse({
    objectiveId: row.objective_id,
    requiredFacet: row.required_facet,
    taskModel: row.task_model,
    contextFamily: row.context_family,
    attemptId: row.attempt_id,
    timestamp: row.recorded_at,
    response: row.response,
    assistanceLevel: row.assistance_level,
    solutionPreviouslyExposed: Boolean(row.solution_previously_exposed),
    scoringMethod: row.scoring_method,
    rubricEvidence: JSON.parse(String(row.rubric_evidence_json)),
    result: row.result,
    scoringStatus: row.scoring_status,
    evaluatorProvenance: JSON.parse(String(row.evaluator_provenance_json)),
    revisionHistory: JSON.parse(String(row.revision_history_json)),
    demonstratesTransfer: Boolean(row.demonstrates_transfer),
    demonstratesReasoning: Boolean(row.demonstrates_reasoning),
    contradictsClaim: Boolean(row.contradicts_claim),
    contradictionResolvedAt: row.contradiction_resolved_at
  }));
}

type StudyRow = { id: string; version: number; lifecycle: string; episode_phase: string; learner_goal: string | null; confirmed_question: string | null; updated_at: string };
