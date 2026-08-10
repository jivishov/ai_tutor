import type Database from "better-sqlite3";
import {
  confirmSourceRequestSchema,
  generateDiagnosticProbeRequestSchema,
  diagnosticResponseRequestSchema,
  diagnosticStateSchema,
  intakeAnalysisSchema,
  objectiveContractSchema,
  publicSourceRevisionSchema,
  studyCommandSchema,
  submitSourceRequestSchema,
  type ConfirmedIntake,
  type DiagnosticResponseRequest,
  type DiagnosticState,
  type GenerateDiagnosticProbeRequest,
  type IntakeAnalysis,
  type ObjectiveContract,
  type PublicSourceRevision,
  type SubmitSourceRequest
} from "@atlas/contracts";
import { IdempotentCommandBoundary } from "../commands/idempotent-command-boundary.js";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";
import { semanticOperationKey } from "../jobs/operation-key.js";
import { SqliteStudyTransactionBoundary } from "../persistence/sqlite-study-repository.js";
import type { IntakeAnalyzer } from "./fixture-provider.js";
import { UnknownProviderOutcomeError } from "../provider/provider-errors.js";
import { ProviderAuthorizationRequiredError, ProviderOperationCoordinator } from "../provider/operation-coordinator.js";

export class IntakeService {
  private readonly commands: IdempotentCommandBoundary;
  private readonly studies: SqliteStudyTransactionBoundary;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly analyzer: IntakeAnalyzer,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly coordinator?: ProviderOperationCoordinator
  ) {
    this.commands = new IdempotentCommandBoundary(sqlite);
    this.studies = new SqliteStudyTransactionBoundary(sqlite);
  }

  createStudy(): { studyId: string; studyVersion: 0 } {
    const studyId = this.ids.next();
    this.studies.createStudy(studyId, this.clock.now().toISOString());
    return { studyId, studyVersion: 0 };
  }

  async submitSource(studyId: string, input: SubmitSourceRequest, signal = new AbortController().signal): Promise<{ studyId: string; studyVersion: number; sourceRevision: PublicSourceRevision }> {
    const request = submitSourceRequestSchema.parse(input);
    if (request.sourceKind === "screenshot") this.assertAttachment(studyId, request.attachmentRef);
    const providerSnapshot = this.analyzer.snapshot();
    const command = studyCommandSchema.parse({ commandId: request.commandId, studyId, expectedStudyVersion: request.expectedStudyVersion, kind: "submit_source", payload: { sourceKind: request.sourceKind, text: request.text, attachmentRef: request.attachmentRef, sourceAttempt: request.sourceAttempt, crop: request.crop } });
    let operationKey = "";
    const applied = this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const sourceRevisionId = this.ids.next();
      const revisionNumber = Number((context.sqlite.prepare("SELECT COALESCE(MAX(revision_number), 0) AS revision FROM source_revisions WHERE study_id = ?").get(studyId) as { revision: number }).revision) + 1;
      context.sqlite.prepare("UPDATE source_revisions SET analysis_status = 'superseded', superseded_at = ? WHERE study_id = ? AND superseded_at IS NULL").run(now, studyId);
      context.sqlite.prepare("UPDATE objectives SET superseded_at = ? WHERE study_id = ? AND superseded_at IS NULL").run(now, studyId);
      context.sqlite.prepare("UPDATE diagnostic_sessions SET status = 'superseded', updated_at = ? WHERE study_id = ? AND status IN ('awaiting_response', 'routed', 'skipped')").run(now, studyId);
      context.sqlite.prepare("UPDATE instruction_plans SET status = 'superseded', superseded_at = ?, updated_at = ? WHERE study_id = ? AND superseded_at IS NULL").run(now, now, studyId);
      context.sqlite.prepare("DELETE FROM atlas_layout_preferences WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("DELETE FROM presentation_preference_commands WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("DELETE FROM presentation_preferences WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("DELETE FROM flow_layout_commands WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("DELETE FROM flow_layout_preferences WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("DELETE FROM atlas_overview_layout_commands WHERE study_id = ?").run(studyId);
      context.sqlite.prepare("DELETE FROM atlas_overview_layout_preferences WHERE study_id = ?").run(studyId);
      context.sqlite.prepare(
        "INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, attachment_id, source_attempt, crop_json, analysis_status, question_candidates_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '[]', ?)"
      ).run(sourceRevisionId, studyId, revisionNumber, request.sourceKind, request.text, request.attachmentRef, request.sourceAttempt, request.crop ? JSON.stringify(request.crop) : null, now);
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'drafting', learner_goal = NULL, confirmed_question = NULL, updated_at = ? WHERE id = ?").run(now, studyId);
      operationKey = semanticOperationKey({ studyId, revision: context.nextVersion, operationKind: providerSnapshot.operationKind, modelConfigurationRevision: `${providerSnapshot.effectiveConfig.catalogRevision}:${providerSnapshot.effectiveConfig.provider}:${providerSnapshot.effectiveConfig.model}:${providerSnapshot.effectiveConfig.effort}:${providerSnapshot.effectiveConfig.mode}`, inputIdentity: sourceRevisionId });
      return {
        event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "source_revision_added", payload: { sourceRevisionId }, occurredAt: now },
      };
    });
    const sourceRevisionId = applied.event.kind === "source_revision_added" ? applied.event.payload.sourceRevisionId : neverEvent();
    if (!operationKey) operationKey = semanticOperationKey({ studyId, revision: applied.event.studyVersion, operationKind: providerSnapshot.operationKind, modelConfigurationRevision: `${providerSnapshot.effectiveConfig.catalogRevision}:${providerSnapshot.effectiveConfig.provider}:${providerSnapshot.effectiveConfig.model}:${providerSnapshot.effectiveConfig.effort}:${providerSnapshot.effectiveConfig.mode}`, inputIdentity: sourceRevisionId });
    if (applied.duplicate && this.requireSourceRevision(sourceRevisionId).analysisStatus !== "pending") return { studyId, studyVersion: applied.event.studyVersion, sourceRevision: this.requireSourceRevision(sourceRevisionId) };
    let jobId: string | null = null;
    try {
      const execution = await this.analyzer.analyze({ studyId, attachmentId: request.attachmentRef, sourceRevisionId, sourceKind: request.sourceKind, text: request.text, sourceAttempt: request.sourceAttempt, crop: request.crop, operationKey, sourceVersion: applied.event.studyVersion }, signal, providerSnapshot, request.proConfirmationNonce);
      const analysis = "analysis" in execution ? execution.analysis : execution;
      jobId = "analysis" in execution ? execution.jobId : null;
      const status = analysis.supported ? "ready" : "unsupported";
      const updated = this.sqlite.prepare(
        "UPDATE source_revisions SET transcription = ?, question_candidates_json = ?, analysis_status = ?, analysis_json = ? WHERE id = ? AND analysis_status = 'pending' AND confirmed_at IS NULL AND id = (SELECT id FROM source_revisions WHERE study_id = ? ORDER BY revision_number DESC LIMIT 1)"
      ).run(analysis.transcription, JSON.stringify(analysis.questionCandidates), status, JSON.stringify(analysis), sourceRevisionId, studyId);
      if (updated.changes !== 1) {
        if (jobId) this.coordinator?.markSuperseded(jobId);
        this.sqlite.prepare("UPDATE source_revisions SET analysis_status = 'superseded', superseded_at = COALESCE(superseded_at, ?) WHERE id = ? AND confirmed_at IS NULL").run(this.clock.now().toISOString(), sourceRevisionId);
      } else if (jobId) this.coordinator?.markSucceeded(jobId);
    } catch (error) {
      if (error instanceof ProviderAuthorizationRequiredError) throw error;
      if (error instanceof DOMException && error.name === "AbortError") {
        this.sqlite.prepare("UPDATE source_revisions SET analysis_status = 'cancelled' WHERE id = ? AND analysis_status = 'pending'").run(sourceRevisionId);
      } else if (error instanceof UnknownProviderOutcomeError) {
        throw error;
      } else {
        this.sqlite.prepare("UPDATE source_revisions SET analysis_status = 'failed' WHERE id = ? AND analysis_status = 'pending'").run(sourceRevisionId);
      }
    }
    return { studyId, studyVersion: applied.event.studyVersion, sourceRevision: this.requireSourceRevision(sourceRevisionId) };
  }

  cancelAnalysis(studyId: string, sourceRevisionId: string, commandId: string, expectedStudyVersion: number): { studyVersion: number; sourceRevision: PublicSourceRevision } {
    const providerJob = this.sqlite.prepare("SELECT id FROM jobs WHERE study_id = ? AND source_entity_ids_json LIKE ? ORDER BY created_at DESC LIMIT 1")
      .get(studyId, `%${sourceRevisionId}%`) as { id: string } | undefined;
    const command = studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "cancel_analysis", payload: { sourceRevisionId } });
    const applied = this.commands.execute(command, (context) => {
      const source = context.sqlite.prepare("SELECT analysis_status FROM source_revisions WHERE id = ? AND study_id = ?").get(sourceRevisionId, studyId) as { analysis_status: string } | undefined;
      if (!source) throw new IntakeNotFoundError("source_revision");
      if (source.analysis_status === "pending") context.sqlite.prepare("UPDATE source_revisions SET analysis_status = 'cancelled' WHERE id = ?").run(sourceRevisionId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "source_analysis_updated", payload: { sourceRevisionId, status: "cancelled" }, occurredAt: this.clock.now().toISOString() } };
    });
    if (providerJob) this.coordinator?.cancel(providerJob.id);
    return { studyVersion: applied.event.studyVersion, sourceRevision: this.requireSourceRevision(sourceRevisionId) };
  }

  async confirmSource(studyId: string, rawInput: unknown, signal = new AbortController().signal): Promise<ConfirmedIntake> {
    const input = confirmSourceRequestSchema.parse(rawInput);
    const duplicateVersion = this.commandVersion(input.commandId);
    if (duplicateVersion !== null) return this.confirmedState(studyId, input.sourceRevisionId, duplicateVersion);
    const proposal = this.getAnalysisRow(studyId, input.sourceRevisionId);
    if (!proposal || proposal.analysis_status !== "ready" || !proposal.analysis_json) throw new IntakeConflictError("Analyze a supported current question before confirming it.");
    const analysis = intakeAnalysisSchema.parse(JSON.parse(proposal.analysis_json));
    if (analysis.questionCandidates.length > 1 && !input.selectedCandidateId) throw new IntakeValidationError("selectedCandidateId", "Choose one question before continuing.");
    if (input.selectedCandidateId && !analysis.questionCandidates.some((candidate) => candidate.id === input.selectedCandidateId)) throw new IntakeValidationError("selectedCandidateId", "Choose a question from the current analysis.");
    if (analysis.ambiguity.requiresClarification && !input.courseContext) throw new IntakeValidationError("courseContext", "Select the context that matches your course.");

    const draftObjectives = buildObjectives(analysis, input.selectedCandidateId, input.confirmedQuestion, input.courseContext, this.clock.now().toISOString(), this.ids);
    const draftTarget = draftObjectives[0]!;
    const snapshot = this.analyzer.snapshot();
    if (!this.coordinator) throw new IntakeConflictError("The provider operation coordinator is unavailable.");
    const execution = await this.coordinator.execute<ObjectiveContract>({
      studyId,
      sourceVersion: input.expectedStudyVersion,
      operationKey: `objective:${input.sourceRevisionId}:${input.commandId}:${snapshot.effectiveConfig.catalogRevision}`,
      operationKind: "objective_proposal",
      input: { studyId, sourceRevisionId: input.sourceRevisionId, confirmedQuestion: input.confirmedQuestion, learnerGoal: input.learnerGoal, draftObjective: draftTarget },
      effectiveConfig: snapshot.effectiveConfig,
      credentialFingerprint: snapshot.credentialFingerprint ?? null,
      confirmationNonce: input.proConfirmationNonce ?? null
    }, signal);
    const proposed = objectiveContractSchema.parse(execution.output);
    const target = objectiveContractSchema.parse({ ...proposed, id: draftTarget.id, role: "target", requiredStatus: "required", prerequisites: draftTarget.prerequisites, learnerConfirmedAt: draftTarget.learnerConfirmedAt, sourceQuestionAlignment: input.confirmedQuestion });
    const objectives = [target, ...draftObjectives.slice(1)];
    const command = studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind: "confirm_source", payload: { sourceRevisionId: input.sourceRevisionId, confirmedTranscription: input.confirmedTranscription, confirmedQuestion: input.confirmedQuestion, learnerGoal: input.learnerGoal, selectedCandidateId: input.selectedCandidateId, courseContext: input.courseContext } });
    const applied = this.coordinator.commit(execution.jobId, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const current = context.sqlite.prepare("SELECT id FROM source_revisions WHERE study_id = ? ORDER BY revision_number DESC LIMIT 1").get(studyId) as { id: string } | undefined;
      if (current?.id !== input.sourceRevisionId) throw new IntakeConflictError("A newer source revision must be confirmed instead.");
      context.sqlite.prepare("UPDATE source_revisions SET transcription = ?, selected_question = ?, learner_goal = ?, course_context = ?, confirmed_at = ? WHERE id = ? AND confirmed_at IS NULL")
        .run(input.confirmedTranscription, input.confirmedQuestion, input.learnerGoal, input.courseContext, now, input.sourceRevisionId);
      context.sqlite.prepare("UPDATE studies SET learner_goal = ?, confirmed_question = ?, episode_phase = 'diagnosing' WHERE id = ?").run(input.learnerGoal, input.confirmedQuestion, studyId);

      for (const objective of objectives) {
        context.sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'unassessed', 'not_scheduled', ?, ?)")
          .run(objective.id, studyId, input.sourceRevisionId, JSON.stringify(objective), objective.role, objective.requiredStatus, now, now);
      }
      createDiagnostic(context.sqlite, studyId, input.sourceRevisionId, objectives[0]!, analysis, this.ids, now);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "source_confirmed", payload: { sourceRevisionId: input.sourceRevisionId }, occurredAt: now } };
    }));
    return this.confirmedState(studyId, input.sourceRevisionId, applied.event.studyVersion);
  }

  async answerDiagnostic(studyId: string, diagnosticId: string, rawInput: DiagnosticResponseRequest, signal = new AbortController().signal): Promise<{ studyVersion: number; diagnostic: DiagnosticState }> {
    const input = diagnosticResponseRequestSchema.parse(rawInput);
    const duplicateVersion = this.commandVersion(input.commandId);
    if (duplicateVersion !== null) return { studyVersion: duplicateVersion, diagnostic: this.getDiagnostic(diagnosticId) };
    const sessionBefore = this.sqlite.prepare("SELECT * FROM diagnostic_sessions WHERE id = ? AND study_id = ?").get(diagnosticId, studyId) as DiagnosticRow & { target_objective_id: string } | undefined;
    if (!sessionBefore) throw new IntakeNotFoundError("diagnostic");
    const probeBefore = this.sqlite.prepare("SELECT * FROM diagnostic_probes WHERE diagnostic_id = ? AND answered_at IS NULL ORDER BY sequence DESC LIMIT 1").get(diagnosticId) as ProbeRow | undefined;
    if (!probeBefore) throw new IntakeConflictError("No diagnostic probe is awaiting a response.");
    const lowInformation = input.kind === "response" && (input.response?.trim().length ?? 0) < 18;
    const needsProbe = lowInformation && sessionBefore.probe_count < sessionBefore.maximum_probes;
    let generatedProbe: { id: string; sequence: number; prompt: string } | null = null;
    let jobId: string | null = null;
    if (needsProbe) {
      if (!this.coordinator) throw new IntakeConflictError("The provider operation coordinator is unavailable.");
      const snapshot = this.analyzer.snapshot();
      const objectiveRow = this.sqlite.prepare("SELECT contract_json FROM objectives WHERE id = ? AND superseded_at IS NULL").get(sessionBefore.target_objective_id) as { contract_json: string } | undefined;
      if (!objectiveRow) throw new IntakeNotFoundError("objective");
      const priorResponses = (this.sqlite.prepare("SELECT response FROM diagnostic_probes WHERE diagnostic_id = ? AND response IS NOT NULL ORDER BY sequence").all(diagnosticId) as Array<{ response: string }>).map((row) => row.response);
      if (input.response) priorResponses.push(input.response);
      const proposedProbeId = this.ids.next();
      const sequence = sessionBefore.probe_count + 1;
      const execution = await this.coordinator.execute<{ id: string; sequence: number; prompt: string; response: null; responseKind: null }>({ studyId, sourceVersion: input.expectedStudyVersion, operationKey: `diagnostic:${diagnosticId}:${input.commandId}:${snapshot.effectiveConfig.catalogRevision}`, operationKind: "diagnostic_probe", input: { studyId, objective: objectiveContractSchema.parse(JSON.parse(objectiveRow.contract_json)), priorResponses, proposedProbeId, sequence }, effectiveConfig: snapshot.effectiveConfig, credentialFingerprint: snapshot.credentialFingerprint ?? null, confirmationNonce: input.proConfirmationNonce ?? null }, signal);
      generatedProbe = { id: execution.output.id, sequence: execution.output.sequence, prompt: execution.output.prompt };
      jobId = execution.jobId;
    }
    const command = studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind: "answer_diagnostic_probe", payload: { diagnosticId, responseKind: input.kind, response: input.response } });
    const apply = () => this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const session = context.sqlite.prepare("SELECT * FROM diagnostic_sessions WHERE id = ? AND study_id = ?").get(diagnosticId, studyId) as DiagnosticRow | undefined;
      if (!session) throw new IntakeNotFoundError("diagnostic");
      if (session.status !== "awaiting_response") throw new IntakeConflictError("This diagnostic has already routed the learning path.");
      const probe = context.sqlite.prepare("SELECT * FROM diagnostic_probes WHERE diagnostic_id = ? AND answered_at IS NULL ORDER BY sequence DESC LIMIT 1").get(diagnosticId) as ProbeRow | undefined;
      if (!probe) throw new IntakeConflictError("No diagnostic probe is awaiting a response.");
      context.sqlite.prepare("UPDATE diagnostic_probes SET response = ?, response_kind = ?, answered_at = ? WHERE id = ?").run(input.response, input.kind, now, probe.id);

      if (lowInformation && session.probe_count < session.maximum_probes) {
        if (!generatedProbe) throw new IntakeConflictError("The next diagnostic probe was not generated.");
        context.sqlite.prepare("INSERT INTO diagnostic_probes (id, diagnostic_id, sequence, prompt, created_at) VALUES (?, ?, ?, ?, ?)")
          .run(generatedProbe.id, diagnosticId, generatedProbe.sequence, generatedProbe.prompt, now);
        context.sqlite.prepare("UPDATE diagnostic_sessions SET probe_count = ?, certainty = 'low', why_this_path = ?, updated_at = ? WHERE id = ?")
          .run(generatedProbe.sequence, "The last response did not yet distinguish between the two most useful starting points, so one provider-generated narrower probe is shown.", now, diagnosticId);
      } else {
        const route = input.kind === "skip" ? "uncertain" : input.kind === "response" && /\[advanced\]|compare|boundary|therefore/i.test(input.response ?? "") ? "transfer_challenge" : "target_instruction";
        const status = input.kind === "skip" ? "skipped" : "routed";
        const certainty = input.kind === "response" && !lowInformation ? "moderate" : "low";
        const why = input.kind === "skip"
          ? "You skipped the diagnostic. The route stays provisional and no failure is recorded."
          : input.kind === "not_sure"
            ? "Not sure is useful routing information. The next step will begin with the confirmed target and keep support easy to adjust."
            : route === "transfer_challenge"
              ? "The response includes a method and a boundary or comparison, so the next cycle can begin with a fresh transfer challenge instead of repeating instruction."
              : "The response is sufficient to choose a starting representation, but it is not being used as a learning-status claim.";
        context.sqlite.prepare("UPDATE diagnostic_sessions SET status = ?, route = ?, certainty = ?, why_this_path = ?, updated_at = ? WHERE id = ?").run(status, route, certainty, why, now, diagnosticId);
      }
      const state = this.getDiagnostic(diagnosticId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "diagnostic_updated", payload: { diagnosticId, status: state.status, probesUsed: state.probesUsed }, occurredAt: now } };
    });
    const applied = jobId && this.coordinator ? this.coordinator.commit(jobId, input.expectedStudyVersion, apply) : apply();
    return { studyVersion: applied.event.studyVersion, diagnostic: this.getDiagnostic(diagnosticId) };
  }

  async generateDiagnosticProbe(studyId: string, diagnosticId: string, rawInput: GenerateDiagnosticProbeRequest, signal = new AbortController().signal): Promise<{ studyVersion: number; diagnostic: DiagnosticState }> {
    const input = generateDiagnosticProbeRequestSchema.parse(rawInput);
    const duplicateVersion = this.commandVersion(input.commandId);
    if (duplicateVersion !== null) return { studyVersion: duplicateVersion, diagnostic: this.getDiagnostic(diagnosticId) };

    const session = this.sqlite.prepare("SELECT * FROM diagnostic_sessions WHERE id = ? AND study_id = ?").get(diagnosticId, studyId) as DiagnosticRow & { target_objective_id: string } | undefined;
    if (!session) throw new IntakeNotFoundError("diagnostic");
    if (session.status !== "awaiting_response") throw new IntakeConflictError("This diagnostic has already routed the learning path.");
    const probe = this.sqlite.prepare("SELECT * FROM diagnostic_probes WHERE diagnostic_id = ? AND answered_at IS NULL ORDER BY sequence DESC LIMIT 1").get(diagnosticId) as ProbeRow | undefined;
    if (!probe) throw new IntakeConflictError("No diagnostic probe is awaiting a response.");

    const currentOrigin = this.diagnosticContentOrigin(diagnosticId);
    if (currentOrigin !== "local_template") return { studyVersion: this.studyVersion(studyId), diagnostic: this.getDiagnostic(diagnosticId) };
    if (probe.sequence !== 1 || probe.prompt !== initialDiagnosticProbePrompt) {
      throw new IntakeConflictError("Only the unanswered initial local diagnostic probe can be replaced.");
    }
    if (!this.coordinator) throw new IntakeConflictError("The provider operation coordinator is unavailable.");
    const objectiveRow = this.sqlite.prepare("SELECT contract_json FROM objectives WHERE id = ? AND superseded_at IS NULL").get(session.target_objective_id) as { contract_json: string } | undefined;
    if (!objectiveRow) throw new IntakeNotFoundError("objective");
    const snapshot = this.analyzer.snapshot();
    const operationKey = `diagnostic:${diagnosticId}:probe:${probe.sequence}:${snapshot.effectiveConfig.catalogRevision}`;
    const execution = await this.coordinator.execute<{ id: string; sequence: number; prompt: string; response: null; responseKind: null }>({
      studyId,
      sourceVersion: input.expectedStudyVersion,
      operationKey,
      operationKind: "diagnostic_probe",
      input: {
        studyId,
        objective: objectiveContractSchema.parse(JSON.parse(objectiveRow.contract_json)),
        priorResponses: [],
        proposedProbeId: probe.id,
        sequence: probe.sequence
      },
      effectiveConfig: snapshot.effectiveConfig,
      credentialFingerprint: snapshot.credentialFingerprint ?? null,
      confirmationNonce: input.proConfirmationNonce ?? null
    }, signal);
    const generated = execution.output;
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "generate_diagnostic_probe",
      payload: { diagnosticId, probeId: probe.id }
    });
    const applied = this.coordinator.commit(execution.jobId, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const currentSession = context.sqlite.prepare("SELECT status FROM diagnostic_sessions WHERE id = ? AND study_id = ?").get(diagnosticId, studyId) as { status: string } | undefined;
      if (!currentSession) throw new IntakeNotFoundError("diagnostic");
      if (currentSession.status !== "awaiting_response") throw new IntakeConflictError("This diagnostic has already routed the learning path.");
      const currentProbe = context.sqlite.prepare("SELECT sequence, prompt, answered_at FROM diagnostic_probes WHERE id = ? AND diagnostic_id = ?").get(probe.id, diagnosticId) as { sequence: number; prompt: string; answered_at: string | null } | undefined;
      if (!currentProbe || currentProbe.answered_at || currentProbe.sequence !== 1 || currentProbe.prompt !== initialDiagnosticProbePrompt) {
        throw new IntakeConflictError("The initial diagnostic probe is no longer replaceable.");
      }
      const now = this.clock.now().toISOString();
      context.sqlite.prepare("UPDATE diagnostic_probes SET prompt = ? WHERE id = ?").run(generated.prompt, probe.id);
      context.sqlite.prepare("UPDATE diagnostic_sessions SET why_this_path = ?, updated_at = ? WHERE id = ?")
        .run("The configured provider generated one subject-specific probe to identify the most useful starting point.", now, diagnosticId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "diagnostic_updated", payload: { diagnosticId, status: "awaiting_response", probesUsed: session.probe_count }, occurredAt: now } };
    }));
    return { studyVersion: applied.event.studyVersion, diagnostic: this.getDiagnostic(diagnosticId) };
  }

  requireSourceRevision(sourceRevisionId: string): PublicSourceRevision {
    const row = this.getSourceRow(sourceRevisionId);
    if (!row) throw new IntakeNotFoundError("source_revision");
    const analysis = row.analysis_json ? intakeAnalysisSchema.parse({ ...JSON.parse(row.analysis_json), transcription: row.transcription ?? JSON.parse(row.analysis_json).transcription }) : null;
    const job = this.sqlite.prepare("SELECT status, public_error_json FROM jobs WHERE source_entity_ids_json LIKE ? ORDER BY created_at DESC LIMIT 1").get(`%${sourceRevisionId}%`) as { status: string; public_error_json: string | null } | undefined;
    const analysisError = job?.public_error_json
      ? JSON.parse(job.public_error_json)
      : ["unknown_provider_outcome", "unknown_outcome"].includes(job?.status ?? "")
        ? { code: "unknown_provider_outcome", message: "The provider outcome could not be confirmed. Retry the analysis." }
        : null;
    return publicSourceRevisionSchema.parse({
      id: row.id,
      revisionNumber: row.revision_number,
      sourceKind: row.source_kind,
      sourceText: row.source_text,
      sourceAttempt: row.source_attempt,
      crop: row.crop_json ? JSON.parse(row.crop_json) : null,
      attachment: row.attachment_id && row.media_kind ? { id: row.attachment_id, mediaKind: row.media_kind, state: row.attachment_state, width: row.width, height: row.height } : null,
      analysisStatus: row.analysis_status,
      analysis,
      analysisError,
      selectedQuestion: row.selected_question,
      learnerGoal: row.learner_goal,
      confirmedAt: row.confirmed_at,
      createdAt: row.created_at
    });
  }

  getDiagnostic(diagnosticId: string): DiagnosticState {
    const session = this.sqlite.prepare("SELECT * FROM diagnostic_sessions WHERE id = ?").get(diagnosticId) as DiagnosticRow | undefined;
    if (!session) throw new IntakeNotFoundError("diagnostic");
    const probe = this.sqlite.prepare("SELECT * FROM diagnostic_probes WHERE diagnostic_id = ? AND answered_at IS NULL ORDER BY sequence DESC LIMIT 1").get(diagnosticId) as ProbeRow | undefined;
    return diagnosticStateSchema.parse({
      id: session.id,
      status: session.status,
      route: session.route,
      certainty: session.certainty,
      probesUsed: session.probe_count,
      maximumProbes: session.maximum_probes,
      currentProbe: probe ? { id: probe.id, sequence: probe.sequence, prompt: probe.prompt, response: probe.response, responseKind: probe.response_kind } : null,
      contentOrigin: this.diagnosticContentOrigin(diagnosticId),
      whyThisPath: session.why_this_path,
      evidenceRemaining: JSON.parse(session.evidence_remaining_json),
      learnerStatusClaim: null
    });
  }

  private confirmedState(studyId: string, sourceRevisionId: string, version: number): ConfirmedIntake {
    const objectives = (this.sqlite.prepare("SELECT contract_json FROM objectives WHERE study_id = ? AND source_revision_id = ? AND superseded_at IS NULL ORDER BY CASE role WHEN 'target' THEN 0 WHEN 'prerequisite_candidate' THEN 1 ELSE 2 END, created_at").all(studyId, sourceRevisionId) as Array<{ contract_json: string }>).map((row) => objectiveContractSchema.parse(JSON.parse(row.contract_json)));
    const diagnostic = this.sqlite.prepare("SELECT id FROM diagnostic_sessions WHERE source_revision_id = ?").get(sourceRevisionId) as { id: string } | undefined;
    if (!diagnostic) throw new IntakeConflictError("The diagnostic route was not created.");
    return { studyId, studyVersion: version, sourceRevision: this.requireSourceRevision(sourceRevisionId), objectives, diagnostic: this.getDiagnostic(diagnostic.id) };
  }

  private assertAttachment(studyId: string, attachmentId: string | null): void {
    const row = attachmentId ? this.sqlite.prepare("SELECT id FROM attachments WHERE id = ? AND study_id = ? AND deleted_at IS NULL").get(attachmentId, studyId) : null;
    if (!row) throw new IntakeValidationError("attachmentRef", "Stage one question screenshot before analysis.");
  }

  private getAnalysisRow(studyId: string, sourceRevisionId: string): AnalysisRow | undefined {
    return this.sqlite.prepare("SELECT analysis_status, analysis_json FROM source_revisions WHERE id = ? AND study_id = ?").get(sourceRevisionId, studyId) as AnalysisRow | undefined;
  }

  private getSourceRow(sourceRevisionId: string): SourceRow | undefined {
    return this.sqlite.prepare("SELECT sr.*, a.media_kind, a.state AS attachment_state, a.width, a.height FROM source_revisions sr LEFT JOIN attachments a ON a.id = sr.attachment_id WHERE sr.id = ?").get(sourceRevisionId) as SourceRow | undefined;
  }

  private commandVersion(commandId: string): number | null {
    const row = this.sqlite.prepare("SELECT study_version FROM domain_events WHERE command_id = ?").get(commandId) as { study_version: number } | undefined;
    return row?.study_version ?? null;
  }

  private studyVersion(studyId: string): number {
    const row = this.sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId) as { version: number } | undefined;
    if (!row) throw new IntakeNotFoundError("study");
    return row.version;
  }

  private diagnosticContentOrigin(diagnosticId: string): DiagnosticState["contentOrigin"] {
    const row = this.sqlite.prepare(
      "SELECT j.effective_config_json FROM jobs j WHERE j.operation_kind = 'diagnostic_probe' AND j.operation_key LIKE ? AND j.status = 'succeeded' ORDER BY j.finished_at DESC, j.created_at DESC LIMIT 1"
    ).get(`diagnostic:${diagnosticId}:%`) as { effective_config_json: string } | undefined;
    if (!row) return "local_template";
    const provider = (JSON.parse(row.effective_config_json) as { provider?: unknown }).provider;
    return provider === "openai" ? "openai" : "fixture";
  }
}

export class IntakeValidationError extends Error {
  readonly code = "validation_failed" as const;
  constructor(readonly field: string, message: string) { super(message); this.name = "IntakeValidationError"; }
}
export class IntakeConflictError extends Error { readonly code = "conflict" as const; constructor(message: string) { super(message); this.name = "IntakeConflictError"; } }
export class IntakeNotFoundError extends Error { readonly code = "not_found" as const; constructor(readonly resource: string) { super(`${resource} was not found`); this.name = "IntakeNotFoundError"; } }

function buildObjectives(analysis: IntakeAnalysis, selectedCandidateId: string | null, confirmedQuestion: string, courseContext: string | null, confirmedAt: string, ids: IdGenerator): ObjectiveContract[] {
  const prerequisiteIds = analysis.prerequisiteCandidates.map(() => ids.next());
  const targetId = ids.next();
  const courseLevel = courseContext ?? analysis.estimatedCourseLevel;
  const knowledgeType = analysis.discipline === "biology" ? "conceptual_causal" : analysis.requiredRepresentations.includes("diagram") ? "spatial_structural" : "quantitative_procedural";
  const base = (id: string, goal: string, role: ObjectiveContract["role"], requiredStatus: ObjectiveContract["requiredStatus"], prerequisites: string[]): ObjectiveContract => objectiveContractSchema.parse({
    id,
    studentFriendlyGoal: goal,
    discipline: analysis.discipline,
    courseLevel,
    knowledgeType,
    sourceQuestionAlignment: confirmedQuestion,
    role,
    requiredStatus,
    prerequisites,
    requiredEvidenceFacets: [{ id: `${id}:method`, claim: goal, minimumIndependentTasks: 2, requiresTransfer: role === "target", requiresReasoning: true }],
    acceptableTaskModels: role === "target"
      ? ["closed_response", "constructed_response", "self_explanation", "transfer", "discrimination"]
      : ["constructed_response", "worked_completion"],
    constructRelevantScoringCriteria: [{ id: `${id}:criterion`, learnerFacingDescription: "The response uses a valid relationship and explains why it applies.", facetIds: [`${id}:method`] }],
    boundaryCases: analysis.missingInformation,
    commonErrorHypotheses: analysis.provisionalErrorHypotheses,
    confidenceBasis: "Proposed from the current source revision and accepted with the learner-confirmed question; evidence status remains unassessed.",
    learnerConfirmedAt: confirmedAt
  });
  const selectedTarget = analysis.questionCandidates.find((candidate) => candidate.id === selectedCandidateId)?.targetCapability ?? analysis.targetCapability;
  const target = base(targetId, selectedTarget, "target", "required", prerequisiteIds);
  const prerequisites = analysis.prerequisiteCandidates.map((goal, index) => base(prerequisiteIds[index]!, goal, "prerequisite_candidate", "candidate", []));
  const adjacent = analysis.adjacentOptional.map((goal) => base(ids.next(), goal, "adjacent_optional", "optional", []));
  return [target, ...prerequisites, ...adjacent].slice(0, 4);
}

function createDiagnostic(sqlite: Database.Database, studyId: string, sourceRevisionId: string, target: ObjectiveContract, analysis: IntakeAnalysis, ids: IdGenerator, now: string): void {
  const id = ids.next();
  const advanced = analysis.sourceAttemptAssessment.independentlyScorable && analysis.sourceAttemptAssessment.routingSignal === "advanced";
  const scorable = analysis.sourceAttemptAssessment.independentlyScorable;
  const status = scorable ? "routed" : "awaiting_response";
  const route = advanced ? "transfer_challenge" : scorable ? "target_instruction" : null;
  const certainty = advanced ? "high" : scorable ? "moderate" : "low";
  const why = advanced
    ? "The source attempt already shows an independent method with checks, so the next step can be a fresh transfer challenge. This is routing evidence, not a learning-status claim."
    : scorable
      ? "The source attempt is independently scorable and identifies a useful starting representation without claiming the target is demonstrated."
      : "The source attempt does not yet distinguish the most useful starting point, so one short probe is more economical than a broad pre-test.";
  const remaining = ["Independent evidence on at least two fresh tasks", "Reasoning tied to the confirmed target", "Transfer to a different surface context"];
  sqlite.prepare("INSERT INTO diagnostic_sessions (id, study_id, source_revision_id, target_objective_id, status, route, certainty, probe_count, maximum_probes, why_this_path, evidence_remaining_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 3, ?, ?, ?, ?)")
    .run(id, studyId, sourceRevisionId, target.id, status, route, certainty, scorable ? 0 : 1, why, JSON.stringify(remaining), now, now);
  if (!scorable) sqlite.prepare("INSERT INTO diagnostic_probes (id, diagnostic_id, sequence, prompt, created_at) VALUES (?, ?, 1, ?, ?)").run(ids.next(), id, probePrompt(1), now);
}

function probePrompt(sequence: number): string {
  if (sequence === 1) return initialDiagnosticProbePrompt;
  if (sequence === 2) return "Which number or fact from the question looks most useful?";
  return "What would you try first?";
}

const initialDiagnosticProbePrompt = "What is the question asking you to find?";

function neverEvent(): never { throw new IntakeConflictError("Unexpected command event."); }

type AnalysisRow = { analysis_status: string; analysis_json: string | null };
type SourceRow = {
  id: string; revision_number: number; source_kind: string; source_text: string | null; source_attempt: string | null; crop_json: string | null;
  attachment_id: string | null; media_kind: string | null; attachment_state: string | null; width: number | null; height: number | null;
  analysis_status: string; analysis_json: string | null; transcription: string | null; selected_question: string | null; learner_goal: string | null;
  confirmed_at: string | null; created_at: string;
};
type DiagnosticRow = { id: string; status: string; route: string | null; certainty: string; probe_count: number; maximum_probes: number; why_this_path: string; evidence_remaining_json: string };
type ProbeRow = { id: string; sequence: number; prompt: string; response: string | null; response_kind: string | null };
