import type Database from "better-sqlite3";
import {
  assessmentBlueprintSchema,
  blockingEvidenceRecordSchema,
  assessmentLifecycleRequestSchema,
  challengeAssessmentEvaluationSchema,
  chooseRemediationPathSchema,
  evidenceRecordSchema,
  objectiveContractSchema,
  publicAssessmentSessionSchema,
  requestAssessmentHintSchema,
  remediationChoiceSchema,
  startAssessmentRequestSchema,
  startDelayedReviewRequestSchema,
  studyCommandSchema,
  submitAssessmentResponseRequestSchema,
  submitConfidenceJudgmentRequestSchema,
  submitRemediationResponseSchema,
  type ChallengeAssessmentEvaluation,
  type EvidenceRecord,
  type EvidenceResult,
  type ObjectiveContract,
  type PublicAssessmentSession,
  type PublicCriterionEvidence,
  type ScoringStatus,
  type ConfidenceChoice,
  type SubmitAssessmentResponseRequest
} from "@atlas/contracts";
import {
  buildAssessmentBlueprint,
  checkpointDisposition,
  evaluateEvidenceSufficiency,
  promoteBlockingPrerequisite,
  selectInstructionRoute,
  studyMayComplete
} from "@atlas/pedagogy";
import { IdempotentCommandBoundary } from "../commands/idempotent-command-boundary.js";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";
import { IntakeConflictError, IntakeNotFoundError } from "../intake/intake-service.js";
import { ProviderGatewayError, UnknownProviderOutcomeError } from "../provider/provider-errors.js";
import { ProviderAuthorizationRequiredError, ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import { buildLearnerSelectedRemediationFixture, buildRemediationFixture } from "./assessment-fixtures.js";
import { buildInstructionFixture } from "../instruction/instruction-fixtures.js";
import type { CriterionEvaluation, CriterionEvaluator } from "./criterion-evaluator.js";
import type { AssessmentItemGenerator, GeneratedAssessmentItem } from "./item-generator.js";
import { ConfiguredRemediationGenerator } from "./remediation-generator.js";
import { LearningArtifactStore } from "../instruction/artifact-store.js";
import type { RemediationProposal } from "../instruction/private-contracts.js";
import { preflightAssessmentItem } from "./item-preflight.js";
import {
  privateAssessmentItemCandidateSchema,
  privateAnswerKeySchema,
  type PrivateAnswerKey,
  type PrivateAssessmentCriterion
} from "./private-contracts.js";

export class AssessmentService {
  private readonly commands: IdempotentCommandBoundary;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly evaluator: CriterionEvaluator,
    private readonly itemGenerator: AssessmentItemGenerator,
    private readonly providerOperations?: ProviderOperationCoordinator,
    private readonly remediationGenerator?: ConfiguredRemediationGenerator
  ) {
    this.commands = new IdempotentCommandBoundary(sqlite);
  }

  async start(studyId: string, instructionPlanId: string, rawInput: unknown, signal: AbortSignal): Promise<PublicAssessmentSession> {
    const input = startAssessmentRequestSchema.parse(rawInput);
    const plan = this.sqlite.prepare(
      "SELECT ip.*, o.contract_json, sr.selected_question FROM instruction_plans ip JOIN objectives o ON o.id = ip.objective_id JOIN source_revisions sr ON sr.id = ip.source_revision_id WHERE ip.id = ? AND ip.study_id = ? AND ip.superseded_at IS NULL AND o.superseded_at IS NULL"
    ).get(instructionPlanId, studyId) as StartPlanRow | undefined;
    if (!plan) throw new IntakeNotFoundError("instruction_plan");
    if (plan.status !== "complete") throw new IntakeConflictError("Complete the instructional route before opening the evidence checkpoint.");
    const existing = this.sqlite.prepare("SELECT id FROM assessment_sessions WHERE instruction_plan_id = ?").get(instructionPlanId) as { id: string } | undefined;
    if (existing) return this.getSession(existing.id);

    const objective = objectiveContractSchema.parse(JSON.parse(plan.contract_json));
    const blueprint = buildAssessmentBlueprint(objective, loadEvidence(this.sqlite, objective.id));
    const sourceQuestion = plan.selected_question ?? objective.sourceQuestionAlignment;
    const generated = await this.itemGenerator.generateBatch({
      studyId,
      sourceVersion: input.expectedStudyVersion,
      objective,
      sourceQuestion,
      unresolvedFacetIds: blueprint.unresolvedFacetIds,
      roundNumber: 1,
      count: blueprint.maximumItems + 2,
      priorItems: [],
      ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {})
    }, signal);
    const assessmentId = this.ids.next();
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "start_assessment",
      payload: { instructionPlanId }
    });
    const applied = this.commitProviderResult(generated.jobId, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const episodeId = this.ids.next();
      const sequence = Number((context.sqlite.prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM episodes WHERE study_id = ?").get(studyId) as { sequence: number }).sequence) + 1;
      context.sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'checking', ?, ?)")
        .run(episodeId, studyId, objective.id, sequence, now);
      context.sqlite.prepare("INSERT INTO assessment_sessions (id, study_id, objective_id, instruction_plan_id, episode_id, blueprint_json, status, round_number, items_answered_this_round, remediation_cycle_count, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 1, 0, 0, 'guided', ?, ?)")
        .run(assessmentId, studyId, objective.id, instructionPlanId, episodeId, JSON.stringify(blueprint), now, now);
      context.sqlite.prepare("UPDATE prerequisite_detours SET prerequisite_assessment_id = ?, status = 'assessing' WHERE study_id = ? AND prerequisite_instruction_plan_id = ? AND status = 'teaching'")
        .run(assessmentId, studyId, instructionPlanId);
      storeGeneratedPool(context.sqlite, { sessionId: assessmentId, roundNumber: 1, generated: generated.items, source: generated.provenance.source, version: generated.provenance.version, ids: this.ids, now });
      insertFreshItem(context.sqlite, {
        sessionId: assessmentId,
        objective,
        sourceQuestion,
        unresolvedFacetIds: blueprint.unresolvedFacetIds,
        roundNumber: 1,
        position: 1,
        ids: this.ids,
        now
      });
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'checking', updated_at = ? WHERE id = ?").run(now, studyId);
      return {
        event: {
          eventId: 1,
          studyId,
          studyVersion: context.nextVersion,
          kind: "assessment_started",
          payload: { assessmentId, objectiveId: objective.id },
          occurredAt: now
        }
      };
    }));
    const id = applied.event.kind === "assessment_started" ? applied.event.payload.assessmentId : assessmentId;
    return this.getSession(id);
  }

  async startDelayedReview(studyId: string, assessmentId: string, rawInput: unknown, signal: AbortSignal): Promise<PublicAssessmentSession> {
    const input = startDelayedReviewRequestSchema.parse(rawInput);
    const session = this.sqlite.prepare(
      "SELECT s.*, o.contract_json, sr.selected_question FROM assessment_sessions s JOIN objectives o ON o.id = s.objective_id JOIN instruction_plans ip ON ip.id = s.instruction_plan_id JOIN source_revisions sr ON sr.id = ip.source_revision_id WHERE s.id = ? AND s.study_id = ? AND s.objective_id = ? AND o.superseded_at IS NULL"
    ).get(assessmentId, studyId, input.objectiveId) as (SessionRow & { contract_json: string; selected_question: string | null }) | undefined;
    if (!session) throw new IntakeNotFoundError("assessment");
    const scheduled = this.sqlite.prepare("SELECT stage, due_at, completed_at FROM retention_schedule WHERE objective_id = ? AND review_number = ?")
      .get(input.objectiveId, input.reviewNumber) as { stage: string; due_at: string; completed_at: string | null } | undefined;
    if (!scheduled || scheduled.completed_at || new Date(scheduled.due_at) > this.clock.now()) throw new IntakeConflictError("This delayed review is not due yet.");
    if (session.review_number === input.reviewNumber && session.status === "active") return this.getSession(assessmentId);
    if (session.status !== "demonstrated_now") throw new IntakeConflictError("Complete the current learning route before starting a delayed review.");

    const objective = objectiveContractSchema.parse(JSON.parse(session.contract_json));
    const facetIds = objective.requiredEvidenceFacets.map((facet) => facet.id);
    const independentTasks = objective.requiredEvidenceFacets.reduce((sum, facet) => sum + facet.minimumIndependentTasks, 0);
    const maximumItems = Math.min(8, Math.max(3, independentTasks));
    const blueprint = assessmentBlueprintSchema.parse({
      objectiveId: objective.id,
      unresolvedFacetIds: facetIds,
      minimumItems: 3,
      maximumItems,
      complexEvidenceRationale: maximumItems > 6 ? "The delayed retrieval check preserves the objective's documented multi-facet evidence requirement." : null,
      stopWhenSufficient: true
    });
    const nextRound = session.round_number + 1;
    const generated = await this.itemGenerator.generateBatch({
      studyId,
      sourceVersion: input.expectedStudyVersion,
      objective,
      sourceQuestion: session.selected_question ?? objective.sourceQuestionAlignment,
      unresolvedFacetIds: facetIds,
      roundNumber: nextRound,
      count: maximumItems + 2,
      priorItems: loadPriorItemSummaries(this.sqlite, assessmentId),
      ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {})
    }, signal);
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "start_review",
      payload: { objectiveId: input.objectiveId, reviewNumber: input.reviewNumber }
    });
    this.commitProviderResult(generated.jobId, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      context.sqlite.prepare("UPDATE assessment_sessions SET blueprint_json = ?, status = 'active', review_number = ?, delayed_retrieval_stage = 'awaiting_confidence', round_number = ?, items_answered_this_round = 0, current_item_id = NULL, completed_at = NULL, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(blueprint), input.reviewNumber, nextRound, now, assessmentId);
      storeGeneratedPool(context.sqlite, { sessionId: assessmentId, roundNumber: nextRound, generated: generated.items, source: generated.provenance.source, version: generated.provenance.version, ids: this.ids, now });
      insertFreshItem(context.sqlite, { sessionId: assessmentId, objective, sourceQuestion: session.selected_question ?? objective.sourceQuestionAlignment, unresolvedFacetIds: facetIds, roundNumber: nextRound, position: 1, ids: this.ids, now });
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'checking', updated_at = ? WHERE id = ?").run(now, studyId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "retention_scheduled", payload: { objectiveId: input.objectiveId, stage: input.reviewNumber === 1 ? "review_due_1" : "review_due_2", dueAt: scheduled.due_at }, occurredAt: now } };
    }));
    return this.getSession(assessmentId);
  }

  recordConfidenceJudgment(studyId: string, assessmentId: string, rawInput: unknown): PublicAssessmentSession {
    const input = submitConfidenceJudgmentRequestSchema.parse(rawInput);
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "record_confidence_judgment",
      payload: { assessmentId, choice: input.choice }
    });
    this.commands.execute(command, (context) => {
      const session = context.sqlite.prepare("SELECT objective_id, review_number, delayed_retrieval_stage, current_item_id, status FROM assessment_sessions WHERE id = ? AND study_id = ?")
        .get(assessmentId, studyId) as { objective_id: string; review_number: number | null; delayed_retrieval_stage: string | null; current_item_id: string | null; status: string } | undefined;
      if (!session || session.status !== "active" || !session.review_number || session.delayed_retrieval_stage !== "awaiting_confidence" || !session.current_item_id) {
        throw new IntakeConflictError("Confidence is recorded once, immediately before the delayed-review response.");
      }
      const now = this.clock.now().toISOString();
      const confidenceId = this.ids.next();
      context.sqlite.prepare("INSERT INTO confidence_judgments (id, study_id, assessment_id, objective_id, review_number, artifact_version, choice, recorded_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)")
        .run(confidenceId, studyId, assessmentId, session.objective_id, session.review_number, input.choice, now);
      context.sqlite.prepare("UPDATE assessment_sessions SET delayed_retrieval_stage = 'awaiting_response', updated_at = ? WHERE id = ?")
        .run(now, assessmentId);
      return {
        event: {
          eventId: 1,
          studyId,
          studyVersion: context.nextVersion,
          kind: "confidence_judgment_recorded",
          payload: { assessmentId },
          occurredAt: now
        }
      };
    });
    return this.getSession(assessmentId);
  }

  async submitResponse(
    studyId: string,
    assessmentId: string,
    itemId: string,
    rawInput: SubmitAssessmentResponseRequest,
    signal: AbortSignal
  ): Promise<PublicAssessmentSession> {
    const input = submitAssessmentResponseRequestSchema.parse(rawInput);
    if (hasCommand(this.sqlite, input.commandId)) return this.sessionAfterPossibleDetour(assessmentId);
    const item = requireAssessmentItem(this.sqlite, studyId, assessmentId, itemId);
    if (!['ready', 'needs_revision'].includes(item.status) || item.current_item_id !== itemId || item.session_status !== "active") {
      throw new IntakeConflictError("Only the current checkpoint item can accept a response.");
    }
    if (item.review_number && !["awaiting_response", "fresh_transfer"].includes(item.delayed_retrieval_stage ?? "")) {
      throw new IntakeConflictError("Record confidence before submitting the delayed-review response.");
    }
    const secret = requireItemSecret(this.sqlite, itemId);
    const key = privateAnswerKeySchema.parse(JSON.parse(secret.answer_key_json));
    const revisionNumber = item.attempt_count + 1;
    const outcome = await this.scoreItem({ item, key, response: input.response, revisionNumber, studyId, sourceVersion: input.expectedStudyVersion, ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {}), signal, solutionText: secret.solution_text });
    const forecast = forecastRemediation(this.sqlite, item, outcome, input.response, this.clock.now().toISOString());
    const generatedRemediation = forecast && this.remediationGenerator
      ? await this.remediationGenerator.generate({ studyId, assessmentId, sourceVersion: input.expectedStudyVersion, objective: forecast.objective, unresolvedFacetIds: forecast.unresolvedFacetIds, priorContextFamilies: forecast.priorContextFamilies, sourceQuestion: item.selected_question, commandId: input.commandId, ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {}), signal })
      : null;
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "submit_attempt",
      payload: { taskId: itemId, response: input.response }
    });

    const commitAttempt = () => this.commitProviderResult(outcome.jobId ?? null, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const current = requireAssessmentItem(context.sqlite, studyId, assessmentId, itemId);
      if (current.attempt_count !== item.attempt_count || current.current_item_id !== itemId) throw new IntakeConflictError("This checkpoint item changed before the response was recorded.");
      const now = this.clock.now().toISOString();
      const isRevision = current.attempt_count > 0;
      const existing = context.sqlite.prepare(
        "SELECT er.*, a.response AS attempt_response FROM evidence_records er JOIN attempts a ON a.id = er.attempt_id WHERE a.task_id = ? AND er.objective_id = ? ORDER BY er.recorded_at DESC LIMIT 1"
      ).get(itemId, current.objective_id) as EvidenceRow | undefined;
      const attemptId = existing?.attempt_id ?? this.ids.next();
      const evidenceId = existing?.id ?? this.ids.next();
      const revisionHistory = existing
        ? [...parseJsonArray(existing.revision_history_json), { revision: parseJsonArray(existing.revision_history_json).length + 1, response: existing.attempt_response, recordedAt: now }]
        : [];
      const contradiction = existing?.contradicts_claim
        ? true
        : outcome.scoringStatus === "valid" && outcome.result !== "supported" && current.assistance_level === "independent" && !isRevision;

      if (!existing) {
        context.sqlite.prepare("INSERT INTO attempts (id, study_id, episode_id, objective_id, task_id, response, assistance_level, solution_previously_exposed, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(attemptId, studyId, current.episode_id, current.objective_id, itemId, input.response, current.assistance_level, current.coach_solution_exposed, now);
        context.sqlite.prepare("INSERT INTO evidence_records (id, study_id, objective_id, attempt_id, required_facet, task_model, context_family, assistance_level, solution_previously_exposed, scoring_method, rubric_evidence_json, result, scoring_status, evaluator_provenance_json, revision_history_json, demonstrates_transfer, demonstrates_reasoning, contradicts_claim, contradiction_resolved_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)")
          .run(evidenceId, studyId, current.objective_id, attemptId, parseJsonArray(current.facet_ids_json)[0], current.task_model, current.context_family, current.assistance_level, current.coach_solution_exposed, outcome.scoringMethod, JSON.stringify(outcome.rubricEvidence), outcome.result, outcome.scoringStatus, JSON.stringify(outcome.evaluatorProvenance), JSON.stringify(revisionHistory), current.demonstrates_transfer, current.demands_reasoning, contradiction ? 1 : 0, now);
      } else {
        context.sqlite.prepare("UPDATE attempts SET response = ?, assistance_level = ?, solution_previously_exposed = solution_previously_exposed OR ?, submitted_at = ? WHERE id = ?")
          .run(input.response, current.assistance_level, current.coach_solution_exposed, now, attemptId);
        context.sqlite.prepare("UPDATE evidence_records SET assistance_level = ?, solution_previously_exposed = solution_previously_exposed OR ?, rubric_evidence_json = ?, result = ?, scoring_status = ?, evaluator_provenance_json = ?, revision_history_json = ?, demonstrates_transfer = ?, demonstrates_reasoning = ?, contradicts_claim = ?, recorded_at = ? WHERE id = ?")
          .run(current.assistance_level, current.coach_solution_exposed, JSON.stringify(outcome.rubricEvidence), outcome.result, outcome.scoringStatus, JSON.stringify(outcome.evaluatorProvenance), JSON.stringify(revisionHistory), current.demonstrates_transfer, current.demands_reasoning, contradiction ? 1 : 0, now, evidenceId);
      }

      context.sqlite.prepare("INSERT INTO assessment_feedback (id, session_id, item_id, evidence_id, preserved, exact_mismatch, smallest_useful_cue, revision_invitation, criterion_evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(evidence_id) DO UPDATE SET preserved = excluded.preserved, exact_mismatch = excluded.exact_mismatch, smallest_useful_cue = excluded.smallest_useful_cue, revision_invitation = excluded.revision_invitation, criterion_evidence_json = excluded.criterion_evidence_json, created_at = excluded.created_at")
        .run(this.ids.next(), assessmentId, itemId, evidenceId, outcome.preserved, outcome.exactMismatch, outcome.smallestUsefulCue, outcome.revisionInvitation, JSON.stringify(outcome.criterionEvidence), now);

      const canRevise = !current.review_number && !isRevision && current.response_format !== "single_select" && outcome.scoringStatus === "valid" && outcome.result !== "supported";
      const invalidEvaluation = outcome.scoringStatus !== "valid";
      const itemStatus = invalidEvaluation ? "suspended" : canRevise ? "needs_revision" : "complete";
      context.sqlite.prepare("UPDATE assessment_items SET status = ?, attempt_count = attempt_count + 1, answered_at = ? WHERE id = ?")
        .run(itemStatus, now, itemId);
      const countTowardBlueprint = !isRevision && outcome.scoringStatus === "valid";
      if (countTowardBlueprint) context.sqlite.prepare("UPDATE assessment_sessions SET items_answered_this_round = items_answered_this_round + 1, updated_at = ? WHERE id = ?").run(now, assessmentId);
      else context.sqlite.prepare("UPDATE assessment_sessions SET updated_at = ? WHERE id = ?").run(now, assessmentId);
      context.sqlite.prepare("UPDATE objectives SET evidence_state = CASE WHEN evidence_state = 'demonstrated_now' THEN evidence_state ELSE 'learning' END, updated_at = ? WHERE id = ?").run(now, current.objective_id);

      if (outcome.result === "supported" && outcome.scoringStatus === "valid" && current.assistance_level === "independent" && revisionHistory.length === 0) {
        context.sqlite.prepare("UPDATE evidence_records SET contradiction_resolved_at = ? WHERE objective_id = ? AND required_facet = ? AND contradicts_claim = true AND contradiction_resolved_at IS NULL AND context_family <> ?")
          .run(now, current.objective_id, parseJsonArray(current.facet_ids_json)[0], current.context_family);
      }

      if (!canRevise) {
        advanceAfterEvidence(context.sqlite, {
          sessionId: assessmentId,
          studyId,
          objectiveId: current.objective_id,
          itemId,
          sourceQuestion: current.selected_question,
          ids: this.ids,
          now,
          clockNow: this.clock.now(),
          invalidEvaluation,
          generatedRemediation: generatedRemediation ? { ...generatedRemediation, commandId: input.commandId, sourceVersion: input.expectedStudyVersion } : null
        });
        if (current.delayed_retrieval_stage === "awaiting_response") {
          context.sqlite.prepare("UPDATE assessment_sessions SET delayed_retrieval_stage = CASE WHEN status IN ('demonstrated_now', 'review_failed') THEN 'complete' ELSE 'fresh_transfer' END, updated_at = ? WHERE id = ?")
            .run(now, assessmentId);
        }
      }

      return {
        event: {
          eventId: 1,
          studyId,
          studyVersion: context.nextVersion,
          kind: "assessment_item_evaluated",
          payload: { assessmentId, itemId, evidenceId, result: outcome.result, scoringStatus: outcome.scoringStatus },
          occurredAt: now
        }
      };
    }));
    if (generatedRemediation) this.commitProviderResult(generatedRemediation.jobId, input.expectedStudyVersion, commitAttempt);
    else commitAttempt();
    return this.sessionAfterPossibleDetour(assessmentId);
  }

  requestHint(studyId: string, assessmentId: string, itemId: string, rawInput: unknown): PublicAssessmentSession {
    const input = requestAssessmentHintSchema.parse(rawInput);
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "request_hint",
      payload: { taskId: itemId, requestedLevel: input.requestedLevel }
    });
    this.commands.execute(command, (context) => {
      const item = requireAssessmentItem(context.sqlite, studyId, assessmentId, itemId);
      if (!['ready', 'needs_revision'].includes(item.status) || item.current_item_id !== itemId || item.session_status !== "active") throw new IntakeConflictError("Hints apply only to the current checkpoint item.");
      if (item.review_number) throw new IntakeConflictError("Delayed retrieval remains uncued; hints are unavailable until after the response.");
      const now = this.clock.now().toISOString();
      const levels = ["independent", "prompt_only", "strategy_hint"] as const;
      const current = Math.max(0, levels.indexOf(item.assistance_level as typeof levels[number]));
      const requested = levels.indexOf(input.requestedLevel);
      const next = levels[Math.max(current, requested)]!;
      context.sqlite.prepare("UPDATE assessment_items SET assistance_level = ?, hint_revealed = true WHERE id = ?").run(next, itemId);
      return {
        event: {
          eventId: 1,
          studyId,
          studyVersion: context.nextVersion,
          kind: "assessment_hint_requested",
          payload: { assessmentId, itemId, assistanceLevel: next === "independent" ? "prompt_only" : next },
          occurredAt: now
        }
      };
    });
    return this.getSession(assessmentId);
  }

  async challengeEvaluation(
    studyId: string,
    assessmentId: string,
    itemId: string,
    rawInput: ChallengeAssessmentEvaluation,
    signal: AbortSignal
  ): Promise<PublicAssessmentSession> {
    const input = challengeAssessmentEvaluationSchema.parse(rawInput);
    if (hasCommand(this.sqlite, input.commandId)) return this.getSession(assessmentId);
    const item = requireAssessmentItem(this.sqlite, studyId, assessmentId, itemId);
    const evidence = this.sqlite.prepare("SELECT er.*, a.response AS attempt_response FROM evidence_records er JOIN attempts a ON a.id = er.attempt_id WHERE er.id = ? AND a.task_id = ? AND er.study_id = ?").get(input.evidenceId, itemId, studyId) as EvidenceRow | undefined;
    if (!evidence) throw new IntakeNotFoundError("evidence");
    const secret = requireItemSecret(this.sqlite, itemId);
    const key = privateAnswerKeySchema.parse(JSON.parse(secret.answer_key_json));
    const reevaluated = input.resolution === "reevaluate"
      ? await this.scoreItem({ item, key, response: evidence.attempt_response, revisionNumber: parseJsonArray(evidence.revision_history_json).length + 1, studyId, sourceVersion: input.expectedStudyVersion, ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {}), signal, solutionText: secret.solution_text })
      : null;
    const remediationForecast = reevaluated?.result === "supported" && reevaluated.scoringStatus === "valid"
      ? forecastRemediation(this.sqlite, item, reevaluated, evidence.attempt_response, this.clock.now().toISOString())
      : null;
    const generatedRemediation = remediationForecast && this.remediationGenerator
      ? await this.remediationGenerator.generate({ studyId, assessmentId, sourceVersion: input.expectedStudyVersion, objective: remediationForecast.objective, unresolvedFacetIds: remediationForecast.unresolvedFacetIds, priorContextFamilies: remediationForecast.priorContextFamilies, sourceQuestion: item.selected_question, commandId: input.commandId, ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {}), signal })
      : null;
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "challenge_evaluation",
      payload: { evidenceId: input.evidenceId, learnerReason: input.learnerReason, resolution: input.resolution }
    });

    const commitChallenge = () => this.commitProviderResult(reevaluated?.jobId ?? null, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const challengeId = this.ids.next();
      const accepted = reevaluated?.result === "supported" && reevaluated.scoringStatus === "valid";
      const resolution = accepted ? "reevaluated_supported" : "replaced_without_penalty";
      context.sqlite.prepare("INSERT INTO assessment_challenges (id, session_id, item_id, evidence_id, learner_reason, requested_resolution, resolution, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(challengeId, assessmentId, itemId, input.evidenceId, input.learnerReason, input.resolution, resolution, now, now);
      if (accepted && reevaluated) {
        context.sqlite.prepare("UPDATE evidence_records SET result = ?, scoring_status = 'valid', rubric_evidence_json = ?, evaluator_provenance_json = ?, contradicts_claim = false, contradiction_resolved_at = ?, recorded_at = ? WHERE id = ?")
          .run(reevaluated.result, JSON.stringify(reevaluated.rubricEvidence), JSON.stringify({ source: "human_challenge", version: "learner-requested-reevaluation.v1" }), now, now, input.evidenceId);
        context.sqlite.prepare("UPDATE assessment_feedback SET preserved = ?, exact_mismatch = ?, smallest_useful_cue = ?, revision_invitation = ?, criterion_evidence_json = ?, created_at = ? WHERE evidence_id = ?")
          .run(reevaluated.preserved, reevaluated.exactMismatch, reevaluated.smallestUsefulCue, reevaluated.revisionInvitation, JSON.stringify(reevaluated.criterionEvidence), now, input.evidenceId);
        context.sqlite.prepare("UPDATE assessment_items SET status = 'complete' WHERE id = ?").run(itemId);
        context.sqlite.prepare("UPDATE evidence_records SET contradiction_resolved_at = ? WHERE objective_id = ? AND required_facet = ? AND contradicts_claim = true AND contradiction_resolved_at IS NULL AND context_family <> ?")
          .run(now, item.objective_id, parseJsonArray(item.facet_ids_json)[0], item.context_family);
        advanceAfterEvidence(context.sqlite, {
          sessionId: assessmentId,
          studyId,
          objectiveId: item.objective_id,
          itemId,
          sourceQuestion: item.selected_question,
          ids: this.ids,
          now,
          clockNow: this.clock.now(),
          invalidEvaluation: false,
          generatedRemediation: generatedRemediation ? { ...generatedRemediation, commandId: input.commandId, sourceVersion: input.expectedStudyVersion } : null
        });
      } else {
        context.sqlite.prepare("UPDATE evidence_records SET scoring_status = 'disputed', evaluator_provenance_json = ? WHERE id = ?")
          .run(JSON.stringify({ source: "human_challenge", version: "learner-challenge-replaced.v1" }), input.evidenceId);
        context.sqlite.prepare("UPDATE assessment_items SET status = 'suspended' WHERE id = ?").run(itemId);
        const challengedSession = context.sqlite.prepare("SELECT round_number FROM assessment_sessions WHERE id = ?").get(assessmentId) as { round_number: number };
        if (evidence.scoring_status === "valid" && item.round_number === challengedSession.round_number) {
          context.sqlite.prepare("UPDATE assessment_sessions SET items_answered_this_round = MAX(0, items_answered_this_round - 1), updated_at = ? WHERE id = ?").run(now, assessmentId);
        }
        reopenAndInsertReplacement(context.sqlite, {
          sessionId: assessmentId,
          studyId,
          objectiveId: item.objective_id,
          sourceQuestion: item.selected_question,
          ids: this.ids,
          now
        });
      }
      return {
        event: {
          eventId: 1,
          studyId,
          studyVersion: context.nextVersion,
          kind: "evaluation_challenged",
          payload: { assessmentId, itemId, evidenceId: input.evidenceId, resolution: input.resolution },
          occurredAt: now
        }
      };
    }));
    if (generatedRemediation) this.commitProviderResult(generatedRemediation.jobId, input.expectedStudyVersion, commitChallenge);
    else commitChallenge();
    return this.getSession(assessmentId);
  }

  async submitRemediation(studyId: string, assessmentId: string, remediationId: string, rawInput: unknown, signal: AbortSignal): Promise<PublicAssessmentSession> {
    const input = submitRemediationResponseSchema.parse(rawInput);
    if (hasCommand(this.sqlite, input.commandId)) return this.getSession(assessmentId);
    const remediationSnapshot = this.sqlite.prepare("SELECT rp.*, s.objective_id, s.study_id, s.status AS session_status FROM remediation_plans rp JOIN assessment_sessions s ON s.id = rp.session_id WHERE rp.id = ? AND rp.session_id = ? AND s.study_id = ?").get(remediationId, assessmentId, studyId) as RemediationRow | undefined;
    const sessionSnapshot = this.sqlite.prepare("SELECT * FROM assessment_sessions WHERE id = ? AND study_id = ?").get(assessmentId, studyId) as SessionRow | undefined;
    if (!remediationSnapshot || !sessionSnapshot || remediationSnapshot.status !== "ready" || remediationSnapshot.session_status !== "remediating") throw new IntakeConflictError("Only the current remediation task can accept a response.");
    const objectiveSnapshot = requireObjective(this.sqlite, remediationSnapshot.objective_id);
    const decisionSnapshot = evaluateEvidenceSufficiency(objectiveSnapshot, loadEvidence(this.sqlite, objectiveSnapshot.id));
    const unresolvedFacetIds = decisionSnapshot.unresolvedFacetIds.length ? decisionSnapshot.unresolvedFacetIds : objectiveSnapshot.requiredEvidenceFacets.map((facet) => facet.id);
    const sourceQuestion = requireSourceQuestion(this.sqlite, assessmentId);
    const blueprint = assessmentBlueprintSchema.parse(JSON.parse(sessionSnapshot.blueprint_json));
    const nextRoundSnapshot = sessionSnapshot.round_number + 1;
    const priorItems = loadPriorItemSummaries(this.sqlite, assessmentId);
    const generated = await this.itemGenerator.generateBatch({
      studyId,
      sourceVersion: input.expectedStudyVersion,
      objective: objectiveSnapshot,
      sourceQuestion,
      unresolvedFacetIds,
      roundNumber: nextRoundSnapshot,
      count: blueprint.maximumItems + 2,
      priorItems,
      ...(input.proConfirmationNonce ? { confirmationNonce: input.proConfirmationNonce } : {})
    }, signal);
    const command = studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "submit_remediation_response",
      payload: { assessmentId, remediationId, response: input.response }
    });
    let nextRound = 1;
    this.commitProviderResult(generated.jobId, input.expectedStudyVersion, () => this.commands.execute(command, (context) => {
      const remediation = context.sqlite.prepare("SELECT rp.*, s.objective_id, s.study_id, s.status AS session_status FROM remediation_plans rp JOIN assessment_sessions s ON s.id = rp.session_id WHERE rp.id = ? AND rp.session_id = ? AND s.study_id = ?").get(remediationId, assessmentId, studyId) as RemediationRow | undefined;
      if (!remediation || remediation.status !== "ready" || remediation.session_status !== "remediating") throw new IntakeConflictError("Only the current remediation task can accept a response.");
      const now = this.clock.now().toISOString();
      const terms = parseJsonArray(remediation.expected_terms_json);
      const matched = terms.filter((term) => input.response.toLowerCase().includes(term.toLowerCase())).length;
      const feedback = matched >= Math.min(2, terms.length) && input.response.trim().length >= 24
        ? "The changed representation is now connected to a checkable relationship. The next checkpoint uses a fresh surface form."
        : "A relevant attempt is present. Before the fresh checkpoint, name the governing relationship and one check in a complete sentence.";
      nextRound = Number((context.sqlite.prepare("SELECT round_number FROM assessment_sessions WHERE id = ?").get(assessmentId) as { round_number: number }).round_number) + 1;
      context.sqlite.prepare("UPDATE remediation_plans SET status = 'complete', response = ?, feedback = ?, updated_at = ? WHERE id = ?").run(input.response, feedback, now, remediationId);
      context.sqlite.prepare("UPDATE assessment_sessions SET status = 'active', round_number = ?, items_answered_this_round = 0, current_item_id = NULL, updated_at = ? WHERE id = ?").run(nextRound, now, assessmentId);
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'checking', updated_at = ? WHERE id = ?").run(now, studyId);
      const objective = requireObjective(context.sqlite, remediation.objective_id);
      const decision = evaluateEvidenceSufficiency(objective, loadEvidence(context.sqlite, objective.id));
      storeGeneratedPool(context.sqlite, { sessionId: assessmentId, roundNumber: nextRound, generated: generated.items, source: generated.provenance.source, version: generated.provenance.version, ids: this.ids, now });
      insertFreshItem(context.sqlite, {
        sessionId: assessmentId,
        objective,
        sourceQuestion: requireSourceQuestion(context.sqlite, assessmentId),
        unresolvedFacetIds: decision.unresolvedFacetIds.length ? decision.unresolvedFacetIds : objective.requiredEvidenceFacets.map((facet) => facet.id),
        roundNumber: nextRound,
        position: 1,
        ids: this.ids,
        now
      });
      return {
        event: {
          eventId: 1,
          studyId,
          studyVersion: context.nextVersion,
          kind: "remediation_completed",
          payload: { assessmentId, remediationId, nextRoundNumber: nextRound },
          occurredAt: now
        }
      };
    }));
    return this.getSession(assessmentId);
  }

  chooseRemediationPath(studyId: string, assessmentId: string, rawInput: unknown): PublicAssessmentSession {
    const input = chooseRemediationPathSchema.parse(rawInput);
    const choice = remediationChoiceSchema.parse(input.choice);
    const command = studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind: "choose_remediation_path", payload: { assessmentId, choice } });
    this.commands.execute(command, (context) => {
      const session = context.sqlite.prepare("SELECT * FROM assessment_sessions WHERE id = ? AND study_id = ?").get(assessmentId, studyId) as SessionRow | undefined;
      if (!session || session.status !== "remediating" || session.remediation_cycle_count < 3) throw new IntakeConflictError("The bounded remediation alternatives open after three unsuccessful cycles.");
      const now = this.clock.now().toISOString();
      const remediation = context.sqlite.prepare("SELECT * FROM remediation_plans WHERE session_id = ? ORDER BY cycle_number DESC LIMIT 1").get(assessmentId) as RemediationRow | undefined;
      if (choice === "prerequisite_reset") {
        const target = requireObjective(context.sqlite, session.objective_id);
        const prerequisiteId = target.prerequisites.find((candidateId) => {
          const row = context.sqlite.prepare("SELECT required_status FROM objectives WHERE id = ? AND study_id = ? AND superseded_at IS NULL").get(candidateId, studyId) as { required_status: string } | undefined;
          return row?.required_status === "candidate";
        });
        if (!prerequisiteId) throw new IntakeConflictError("No unconfirmed prerequisite remains for this target.");
        const prerequisite = requireObjective(context.sqlite, prerequisiteId);
        const failures = context.sqlite.prepare(`
          SELECT er.attempt_id, er.context_family
          FROM evidence_records er
          WHERE er.study_id = ? AND er.objective_id = ?
            AND er.result <> 'supported' AND er.scoring_status = 'valid'
            AND er.assistance_level = 'independent'
          ORDER BY er.recorded_at DESC
        `).all(studyId, target.id) as Array<{ attempt_id: string; context_family: string }>;
        const distinct = failures.filter((candidate, index, rows) => rows.findIndex((row) => row.attempt_id === candidate.attempt_id) === index)
          .filter((candidate, index, rows) => rows.findIndex((row) => row.context_family === candidate.context_family) === index)
          .slice(0, 2);
        if (distinct.length < 2) throw new IntakeConflictError("A prerequisite reset needs two independent observations in distinct contexts before promotion.");
        for (const observation of distinct) {
          const record = blockingEvidenceRecordSchema.parse({
            prerequisiteObjectiveId: prerequisite.id,
            targetObjectiveId: target.id,
            attemptId: observation.attempt_id,
            contextFamily: observation.context_family,
            observedGap: true,
            blocksTarget: true,
            assistanceLevel: "independent",
            scoringStatus: "valid",
            observationKind: "provisional_error_hypothesis",
            unambiguous: false,
            recordedAt: now
          });
          context.sqlite.prepare("INSERT OR IGNORE INTO blocking_evidence_records (id, study_id, prerequisite_objective_id, target_objective_id, attempt_id, context_family, observed_gap, blocks_target, assistance_level, scoring_status, observation_kind, unambiguous, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .run(this.ids.next(), studyId, record.prerequisiteObjectiveId, record.targetObjectiveId, record.attemptId, record.contextFamily, 1, 1, record.assistanceLevel, record.scoringStatus, record.observationKind, record.unambiguous ? 1 : 0, record.recordedAt);
        }
        const blocking = loadBlockingEvidence(context.sqlite, prerequisite.id, target.id);
        const promoted = promoteBlockingPrerequisite(prerequisite, blocking);
        if (promoted.requiredStatus !== "required") throw new IntakeConflictError("The blocking evidence does not yet establish this prerequisite.");
        context.sqlite.prepare("UPDATE objectives SET required_status = 'required', contract_json = ?, updated_at = ? WHERE id = ?")
          .run(JSON.stringify(promoted), now, prerequisite.id);
        const planId = createPrerequisiteInstructionPlan(context.sqlite, {
          studyId,
          prerequisite: promoted,
          targetAssessmentId: assessmentId,
          ids: this.ids,
          now
        });
        context.sqlite.prepare("UPDATE assessment_sessions SET status = 'prerequisite_reset', current_item_id = NULL, updated_at = ? WHERE id = ?")
          .run(now, assessmentId);
        context.sqlite.prepare("INSERT INTO prerequisite_detours (id, study_id, target_objective_id, prerequisite_objective_id, target_assessment_id, prerequisite_instruction_plan_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'teaching', ?)")
          .run(this.ids.next(), studyId, target.id, prerequisite.id, assessmentId, planId, now);
        context.sqlite.prepare("UPDATE studies SET episode_phase = 'teaching', updated_at = ? WHERE id = ?").run(now, studyId);
        return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "prerequisite_promoted", payload: { objectiveId: prerequisite.id }, occurredAt: now } };
      } else if (choice === "alternate_representation" && remediation) {
        const objective = requireObjective(context.sqlite, session.objective_id);
        const alternate = buildLearnerSelectedRemediationFixture({ objective, unresolvedFacetIds: parseJsonArray(remediation.unresolved_facet_ids_json), previousRepresentation: remediation.representation });
        context.sqlite.prepare("UPDATE remediation_plans SET representation = ?, changed_from = ?, rationale = ?, instruction = ?, fresh_task_prompt = ?, response_label = ?, expected_terms_json = ?, status = 'ready', response = NULL, feedback = NULL, updated_at = ? WHERE id = ?")
          .run(alternate.representation, remediation.representation, alternate.rationale, alternate.instruction, alternate.freshTaskPrompt, alternate.responseLabel, JSON.stringify(alternate.expectedTerms), now, remediation.id);
      } else {
        const status = choice === "pause" ? "paused" : choice;
        context.sqlite.prepare("UPDATE assessment_sessions SET status = ?, updated_at = ? WHERE id = ?").run(status, now, assessmentId);
        context.sqlite.prepare("UPDATE studies SET episode_phase = 'paused' WHERE id = ?").run(studyId);
      }
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "episode_phase_changed", payload: { phase: choice === "alternate_representation" ? "remediating" : "paused" }, occurredAt: now } };
    });
    return this.getSession(assessmentId);
  }

  lifecycle(studyId: string, assessmentId: string, rawInput: unknown): PublicAssessmentSession {
    const input = assessmentLifecycleRequestSchema.parse(rawInput);
    const session = this.sqlite.prepare("SELECT instruction_plan_id, status, current_item_id FROM assessment_sessions WHERE id = ? AND study_id = ?").get(assessmentId, studyId) as Pick<SessionRow, "instruction_plan_id" | "status" | "current_item_id"> | undefined;
    if (!session) throw new IntakeNotFoundError("assessment");
    const kind = input.action === "pause" ? "pause_study" : input.action === "resume" ? "resume_study" : "enough_for_now";
    const payload = input.action === "enough_for_now" ? { planId: session.instruction_plan_id } : {};
    const command = studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind, payload });
    this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      if (input.action === "resume") {
        if (!['paused', 'enough_for_now'].includes(session.status)) throw new IntakeConflictError("This checkpoint is not paused.");
        const nextStatus = session.current_item_id ? "active" : "remediating";
        context.sqlite.prepare("UPDATE assessment_sessions SET status = ?, updated_at = ? WHERE id = ?").run(nextStatus, now, assessmentId);
        context.sqlite.prepare("UPDATE studies SET episode_phase = ? WHERE id = ?").run(nextStatus === "active" ? "checking" : "remediating", studyId);
        return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "episode_phase_changed", payload: { phase: nextStatus === "active" ? "checking" : "remediating" }, occurredAt: now } };
      }
      if (!['active', 'remediating'].includes(session.status)) throw new IntakeConflictError("Only an active checkpoint can be paused.");
      const status = input.action === "pause" ? "paused" : "enough_for_now";
      context.sqlite.prepare("UPDATE assessment_sessions SET status = ?, updated_at = ? WHERE id = ?").run(status, now, assessmentId);
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'paused' WHERE id = ?").run(studyId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "episode_phase_changed", payload: { phase: "paused" }, occurredAt: now } };
    });
    return this.getSession(assessmentId);
  }

  getSession(assessmentId: string, redactDelayedRetrieval = true): PublicAssessmentSession {
    const session = this.sqlite.prepare("SELECT s.*, st.version AS study_version, o.contract_json FROM assessment_sessions s JOIN studies st ON st.id = s.study_id JOIN objectives o ON o.id = s.objective_id WHERE s.id = ?").get(assessmentId) as SessionWithContractRow | undefined;
    if (!session) throw new IntakeNotFoundError("assessment");
    const objective = objectiveContractSchema.parse(JSON.parse(session.contract_json));
    const blueprint = assessmentBlueprintSchema.parse(JSON.parse(session.blueprint_json));
    const evidence = loadEvidence(this.sqlite, objective.id);
    const rawDecision = evaluateEvidenceSufficiency(objective, evidence);
    const preResponseRetrieval = redactDelayedRetrieval && (session.delayed_retrieval_stage === "awaiting_confidence" || session.delayed_retrieval_stage === "awaiting_response");
    const rawItems = this.sqlite.prepare("SELECT ai.*, ais.hint_text FROM assessment_items ai JOIN assessment_item_secrets ais ON ais.item_id = ai.id WHERE ai.session_id = ? ORDER BY ai.sequence").all(assessmentId) as ItemWithHintRow[];
    const items = rawItems.filter((item) => !preResponseRetrieval || item.id === session.current_item_id).map((item) => ({
      id: item.id,
      sequence: item.sequence,
      roundNumber: item.round_number,
      objectiveId: preResponseRetrieval ? null : item.objective_id,
      facetIds: preResponseRetrieval ? [] : parseJsonArray(item.facet_ids_json),
      taskModel: item.task_model,
      contextFamily: item.context_family,
      prompt: item.prompt,
      responseFormat: item.response_format,
      options: JSON.parse(item.options_json),
      inputLabel: item.input_label,
      inputHelp: item.input_help,
      representation: item.representation,
      accessibleAlternative: item.accessible_alternative,
      status: item.status,
      assistanceLevel: item.assistance_level,
      hintAvailable: !preResponseRetrieval,
      revealedHint: preResponseRetrieval ? null : item.hint_revealed ? item.hint_text : null,
      attemptCount: item.attempt_count,
      eligibleForIndependentEvidence: item.assistance_level === "independent" && item.attempt_count <= 1 && !['suspended', 'replaced'].includes(item.status)
    }));
    const feedback = (preResponseRetrieval ? [] : this.sqlite.prepare("SELECT af.*, er.result, er.scoring_status, er.assistance_level, er.revision_history_json FROM assessment_feedback af JOIN evidence_records er ON er.id = af.evidence_id WHERE af.session_id = ? ORDER BY af.created_at").all(assessmentId) as FeedbackRow[]).map((row) => ({
      evidenceId: row.evidence_id,
      itemId: row.item_id,
      result: row.result,
      scoringStatus: row.scoring_status,
      preserved: row.preserved,
      exactMismatch: row.exact_mismatch,
      smallestUsefulCue: row.smallest_useful_cue,
      revisionInvitation: row.revision_invitation,
      criterionEvidence: JSON.parse(row.criterion_evidence_json),
      decisiveEvidenceEligible: row.result === "supported" && row.scoring_status === "valid" && row.assistance_level === "independent" && parseJsonArray(row.revision_history_json).length === 0,
      eligibilityExplanation: eligibilityExplanation(row),
      challengeAvailable: row.scoring_status !== "disputed",
      recordedAt: row.created_at
    }));
    const remediationRow = this.sqlite.prepare("SELECT * FROM remediation_plans WHERE session_id = ? ORDER BY cycle_number DESC LIMIT 1").get(assessmentId) as RemediationRow | undefined;
    const provenance = evidence.map((record) => ({
      evidenceId: requireEvidenceId(this.sqlite, record.attemptId),
      itemId: requireTaskId(this.sqlite, record.attemptId),
      facetIds: [record.requiredFacet],
      taskModel: record.taskModel,
      contextFamily: record.contextFamily,
      assistanceLevel: record.assistanceLevel,
      result: record.result,
      scoringStatus: record.scoringStatus,
      sourceLabel: provenanceLabel(record),
      revisionCount: record.revisionHistory.length,
      recordedAt: record.timestamp
    }));
    const authoritativeState: "demonstrated_now" | "learning" | "unassessed" = session.status === "demonstrated_now" ? "demonstrated_now" : evidence.length ? "learning" : "unassessed";
    const delayedReviewScheduled = Boolean(this.sqlite.prepare("SELECT 1 FROM retention_schedule WHERE objective_id = ? AND review_number = 1").get(objective.id));
    const confidence = this.sqlite.prepare("SELECT id, artifact_version, choice, recorded_at FROM confidence_judgments WHERE assessment_id = ? AND review_number = ?")
      .get(assessmentId, session.review_number) as { id: string; artifact_version: number; choice: ConfidenceChoice; recorded_at: string } | undefined;

    return publicAssessmentSessionSchema.parse({
      id: session.id,
      studyId: session.study_id,
      studyVersion: session.study_version,
      objectiveId: preResponseRetrieval ? null : session.objective_id,
      instructionPlanId: preResponseRetrieval ? null : session.instruction_plan_id,
      reviewNumber: session.review_number === 1 || session.review_number === 2 ? session.review_number : null,
      delayedRetrievalStage: session.delayed_retrieval_stage,
      confidenceJudgment: confidence ? { id: confidence.id, artifactVersion: confidence.artifact_version, choice: confidence.choice, recordedAt: confidence.recorded_at, evidenceEligible: false } : null,
      status: session.status,
      selectedView: session.selected_view,
      roundNumber: session.round_number,
      minimumItems: blueprint.minimumItems,
      maximumItems: blueprint.maximumItems,
      itemsAnsweredThisRound: session.items_answered_this_round,
      currentItemId: session.current_item_id,
      items,
      feedback,
      remediationCycleCount: session.remediation_cycle_count,
      remediation: remediationRow ? {
        id: remediationRow.id,
        cycleNumber: remediationRow.cycle_number,
        unresolvedFacetIds: parseJsonArray(remediationRow.unresolved_facet_ids_json),
        representation: remediationRow.representation,
        changedFrom: remediationRow.changed_from,
        rationale: remediationRow.rationale,
        instruction: remediationRow.instruction,
        freshTaskPrompt: remediationRow.fresh_task_prompt,
        responseLabel: remediationRow.response_label,
        status: remediationRow.status,
        feedback: remediationRow.feedback,
        alternativesRequired: remediationRow.status === "stopped" && session.remediation_cycle_count >= 3
      } : null,
      decision: {
        evidenceState: authoritativeState,
        statusLabel: authoritativeState === "demonstrated_now" ? "Demonstrated now" : "Evidence still developing",
        supportedFacets: preResponseRetrieval ? [] : rawDecision.supportedFacetIds.map((facetId) => ({ id: facetId, claim: objective.requiredEvidenceFacets.find((facet) => facet.id === facetId)?.claim ?? facetId })),
        unresolvedFacets: preResponseRetrieval ? [] : rawDecision.facets.filter((facet) => !facet.supported).map((facet) => ({ id: facet.facetId, claim: objective.requiredEvidenceFacets.find((candidate) => candidate.id === facet.facetId)?.claim ?? facet.facetId, reasons: facet.blockers.map(learnerReason) })),
        assistanceHistory: assistanceHistory(items, session.remediation_cycle_count),
        evidenceProvenance: preResponseRetrieval ? [] : provenance,
        delayedReviewScheduled,
        explanation: authoritativeState === "demonstrated_now"
          ? "Every required facet has corroborated independent support across fresh contexts. A delayed review is scheduled; this is not a permanent-mastery claim."
          : "The server is still checking required facets, fresh contexts, assistance history, transfer, reasoning, contradictions, and item validity before it can make a status claim."
      },
      learnerStatusClaim: session.status === "demonstrated_now" && session.review_number === null ? "demonstrated_now" : null,
      retentionOutcome: session.review_number === 1 && session.status === "demonstrated_now"
        ? "review_1_demonstrated"
        : session.review_number === 2 && session.status === "demonstrated_now"
          ? "demonstrated_after_delay"
          : session.status === "review_failed" ? "review_failed" : null,
      updatedAt: session.updated_at
    });
  }

  private commitProviderResult<T>(jobId: string | null, expectedStudyVersion: number, commit: () => T): T {
    if (jobId && this.providerOperations) return this.providerOperations.commit(jobId, expectedStudyVersion, commit);
    return commit();
  }

  private sessionAfterPossibleDetour(assessmentId: string): PublicAssessmentSession {
    const returned = this.sqlite.prepare("SELECT target_assessment_id FROM prerequisite_detours WHERE prerequisite_assessment_id = ? AND status = 'returned'")
      .get(assessmentId) as { target_assessment_id: string } | undefined;
    return this.getSession(returned?.target_assessment_id ?? assessmentId);
  }

  private async scoreItem(input: {
    item: AssessmentItemRow;
    key: PrivateAnswerKey;
    response: string;
    revisionNumber: number;
    studyId: string;
    sourceVersion: number;
    confirmationNonce?: string;
    signal: AbortSignal;
    solutionText: string;
  }): Promise<ScoringOutcome> {
    if (input.key.kind === "single_select") return scoreSingleSelect(input.key, input.response);
    if (input.key.kind === "numeric") return scoreNumeric(input.key, input.response);
    try {
      const evaluation = await this.evaluator.evaluate({
        studyId: input.studyId,
        sourceVersion: input.sourceVersion,
        itemId: input.item.id,
        revisionNumber: input.revisionNumber,
        prompt: input.item.prompt,
        response: input.response,
        criteria: input.key.criteria,
        ...(input.confirmationNonce ? { confirmationNonce: input.confirmationNonce } : {})
      }, input.signal);
      return evaluationOutcome(evaluation, input.key.criteria, input.solutionText, input.response);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      if (error instanceof ProviderAuthorizationRequiredError) throw error;
      if (error instanceof UnknownProviderOutcomeError) throw error;
      if (error instanceof ProviderGatewayError && ["authentication_required", "model_unavailable"].includes(error.code)) throw error;
      return evaluatorFailureOutcome(input.key.criteria);
    }
  }
}

function advanceAfterEvidence(sqlite: Database.Database, input: {
  sessionId: string;
  studyId: string;
  objectiveId: string;
  itemId: string;
  sourceQuestion: string;
  ids: IdGenerator;
  now: string;
  clockNow: Date;
  invalidEvaluation: boolean;
  generatedRemediation: GeneratedRemediation | null;
}): void {
  const session = sqlite.prepare("SELECT * FROM assessment_sessions WHERE id = ?").get(input.sessionId) as SessionRow;
  const objective = requireObjective(sqlite, input.objectiveId);
  const blueprint = assessmentBlueprintSchema.parse(JSON.parse(session.blueprint_json));
  const evidence = session.review_number === 1 || session.review_number === 2
    ? loadEvidenceForRound(sqlite, input.objectiveId, input.sessionId, session.round_number)
    : loadEvidence(sqlite, input.objectiveId);
  const decision = evaluateEvidenceSufficiency(objective, evidence);
  if (input.invalidEvaluation) {
    insertFreshItem(sqlite, {
      sessionId: input.sessionId,
      objective,
      sourceQuestion: input.sourceQuestion,
      unresolvedFacetIds: decision.unresolvedFacetIds.length ? decision.unresolvedFacetIds : objective.requiredEvidenceFacets.map((facet) => facet.id),
      roundNumber: session.round_number,
      position: session.items_answered_this_round + 1,
      ids: input.ids,
      now: input.now
    });
    return;
  }
  const disposition = checkpointDisposition(blueprint, session.items_answered_this_round, decision);
  if (disposition === "demonstrated_now") {
    if (session.review_number === 1 || session.review_number === 2) {
      completeDelayedReview(sqlite, {
        session,
        studyId: input.studyId,
        objectiveId: input.objectiveId,
        reviewNumber: session.review_number,
        ids: input.ids,
        now: input.now
      });
      return;
    }
    sqlite.prepare("UPDATE assessment_sessions SET status = 'demonstrated_now', current_item_id = NULL, completed_at = ?, updated_at = ? WHERE id = ?").run(input.now, input.now, input.sessionId);
    sqlite.prepare("UPDATE objectives SET evidence_state = 'demonstrated_now', retention_stage = 'review_due_1', updated_at = ? WHERE id = ?")
      .run(input.now, input.objectiveId);
    if (returnFromPrerequisiteDetour(sqlite, input)) return;
    const due = new Date(input.clockNow.getTime() + 2 * 24 * 60 * 60 * 1_000).toISOString();
    sqlite.prepare("INSERT OR IGNORE INTO retention_schedule (id, study_id, objective_id, review_number, stage, due_at) VALUES (?, ?, ?, 1, 'review_due_1', ?)")
      .run(input.ids.next(), input.studyId, input.objectiveId, due);
    const objectives = loadObjectives(sqlite, input.studyId);
    const allEvidence = objectives.flatMap((candidate) => loadEvidence(sqlite, candidate.id));
    if (studyMayComplete(objectives, allEvidence)) sqlite.prepare("UPDATE studies SET episode_phase = 'complete', updated_at = ? WHERE id = ?").run(input.now, input.studyId);
    sqlite.prepare("UPDATE episodes SET phase = 'complete', completed_at = ? WHERE id = ?").run(input.now, session.episode_id);
    return;
  }
  if (disposition === "continue") {
    insertFreshItem(sqlite, {
      sessionId: input.sessionId,
      objective,
      sourceQuestion: input.sourceQuestion,
      unresolvedFacetIds: decision.unresolvedFacetIds.length ? decision.unresolvedFacetIds : objective.requiredEvidenceFacets.map((facet) => facet.id),
      roundNumber: session.round_number,
      position: session.items_answered_this_round + 1,
      ids: input.ids,
      now: input.now
    });
    return;
  }
  if (session.review_number === 1 || session.review_number === 2) {
    sqlite.prepare("UPDATE assessment_sessions SET status = 'review_failed', delayed_retrieval_stage = 'complete', current_item_id = NULL, completed_at = ?, updated_at = ? WHERE id = ?")
      .run(input.now, input.now, input.sessionId);
    sqlite.prepare("UPDATE retention_schedule SET stage = 'review_failed', completed_at = ? WHERE objective_id = ? AND review_number = ?")
      .run(input.now, input.objectiveId, session.review_number);
    sqlite.prepare("UPDATE objectives SET evidence_state = 'needs_revisit', retention_stage = 'review_failed', updated_at = ? WHERE id = ?")
      .run(input.now, input.objectiveId);
    sqlite.prepare("UPDATE studies SET episode_phase = 'teaching', updated_at = ? WHERE id = ?").run(input.now, input.studyId);
    return;
  }
  beginRemediation(sqlite, {
    session,
    objective,
    decision,
    previousRepresentation: (sqlite.prepare("SELECT representation FROM assessment_items WHERE id = ?").get(input.itemId) as { representation: string }).representation,
    ids: input.ids,
    now: input.now,
    generated: input.generatedRemediation
  });
}

function loadBlockingEvidence(sqlite: Database.Database, prerequisiteObjectiveId: string, targetObjectiveId: string) {
  const rows = sqlite.prepare("SELECT * FROM blocking_evidence_records WHERE prerequisite_objective_id = ? AND target_objective_id = ? ORDER BY recorded_at")
    .all(prerequisiteObjectiveId, targetObjectiveId) as Array<{
      prerequisite_objective_id: string; target_objective_id: string; attempt_id: string; context_family: string; observed_gap: number; blocks_target: number;
      assistance_level: string; scoring_status: string; observation_kind: string; unambiguous: number; recorded_at: string;
    }>;
  return rows.map((row) => blockingEvidenceRecordSchema.parse({
    prerequisiteObjectiveId: row.prerequisite_objective_id,
    targetObjectiveId: row.target_objective_id,
    attemptId: row.attempt_id,
    contextFamily: row.context_family,
    observedGap: Boolean(row.observed_gap),
    blocksTarget: Boolean(row.blocks_target),
    assistanceLevel: row.assistance_level,
    scoringStatus: row.scoring_status,
    observationKind: row.observation_kind,
    unambiguous: Boolean(row.unambiguous),
    recordedAt: row.recorded_at
  }));
}

function createPrerequisiteInstructionPlan(sqlite: Database.Database, input: {
  studyId: string;
  prerequisite: ObjectiveContract;
  targetAssessmentId: string;
  ids: IdGenerator;
  now: string;
}): string {
  const source = sqlite.prepare(`
    SELECT ip.source_revision_id, sr.selected_question
    FROM assessment_sessions s
    JOIN instruction_plans ip ON ip.id = s.instruction_plan_id
    JOIN source_revisions sr ON sr.id = ip.source_revision_id
    WHERE s.id = ? AND s.study_id = ?
  `).get(input.targetAssessmentId, input.studyId) as { source_revision_id: string; selected_question: string | null } | undefined;
  if (!source) throw new IntakeNotFoundError("target_assessment_source");
  const route = selectInstructionRoute({ objective: input.prerequisite, diagnosticRoute: "prerequisite_check" });
  const fixtures = buildInstructionFixture({
    route: route.route,
    objective: input.prerequisite,
    confirmedQuestion: source.selected_question ?? input.prerequisite.sourceQuestionAlignment
  });
  const planId = input.ids.next();
  const episodeId = input.ids.next();
  const sequence = Number((sqlite.prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM episodes WHERE study_id = ?").get(input.studyId) as { sequence: number }).sequence) + 1;
  const stepIds = fixtures.map(() => input.ids.next());
  sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'teaching', ?, ?)")
    .run(episodeId, input.studyId, input.prerequisite.id, sequence, input.now);
  sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, current_step_id, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'guided', ?, ?)")
    .run(planId, input.studyId, source.source_revision_id, input.prerequisite.id, episodeId, route.route, `Blocking evidence established this prerequisite. ${route.basis}`, `Prerequisite reset · ${input.prerequisite.studentFriendlyGoal}`, stepIds[0], input.now, input.now);
  fixtures.forEach((fixture, index) => {
    const stepId = stepIds[index]!;
    sqlite.prepare("INSERT INTO instruction_steps (id, plan_id, sequence, kind, title, purpose, why_next, status, public_content_json, task_json, assistance_level, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'independent', ?, ?)")
      .run(stepId, planId, index + 1, fixture.kind, fixture.title, fixture.purpose, fixture.whyNext, index === 0 ? "ready" : "locked", JSON.stringify(fixture.content), fixture.task ? JSON.stringify(fixture.task) : null, input.now, input.now);
    if (fixture.privateSecret) {
      sqlite.prepare("INSERT INTO instruction_task_secrets (step_id, answer_key_json, private_rubric_json, source_solution_text) VALUES (?, ?, ?, NULL)")
        .run(stepId, JSON.stringify({ expectedTerms: fixture.privateSecret.expectedTerms }), JSON.stringify({ minimumLength: fixture.privateSecret.minimumLength, constructCriteria: fixture.privateSecret.constructCriteria }));
    }
  });
  return planId;
}

function returnFromPrerequisiteDetour(sqlite: Database.Database, input: {
  sessionId: string;
  studyId: string;
  objectiveId: string;
  ids: IdGenerator;
  now: string;
}): boolean {
  const detour = sqlite.prepare("SELECT * FROM prerequisite_detours WHERE prerequisite_assessment_id = ? AND prerequisite_objective_id = ? AND status = 'assessing'")
    .get(input.sessionId, input.objectiveId) as { id: string; target_assessment_id: string; target_objective_id: string } | undefined;
  if (!detour) return false;
  const target = sqlite.prepare("SELECT s.*, sr.selected_question FROM assessment_sessions s JOIN instruction_plans ip ON ip.id = s.instruction_plan_id JOIN source_revisions sr ON sr.id = ip.source_revision_id WHERE s.id = ? AND s.study_id = ?")
    .get(detour.target_assessment_id, input.studyId) as (SessionRow & { selected_question: string }) | undefined;
  if (!target) throw new IntakeNotFoundError("target_assessment");
  const objective = requireObjective(sqlite, detour.target_objective_id);
  const decision = evaluateEvidenceSufficiency(objective, loadEvidence(sqlite, objective.id));
  sqlite.prepare("UPDATE objectives SET retention_stage = 'not_scheduled', updated_at = ? WHERE id = ?").run(input.now, input.objectiveId);
  sqlite.prepare("UPDATE assessment_sessions SET status = 'prerequisite_reset', current_item_id = NULL, completed_at = ?, updated_at = ? WHERE id = ?")
    .run(input.now, input.now, input.sessionId);
  sqlite.prepare("UPDATE assessment_sessions SET status = 'active', current_item_id = NULL, completed_at = NULL, updated_at = ? WHERE id = ?")
    .run(input.now, target.id);
  insertFreshItem(sqlite, {
    sessionId: target.id,
    objective,
    sourceQuestion: target.selected_question ?? objective.sourceQuestionAlignment,
    unresolvedFacetIds: decision.unresolvedFacetIds.length ? decision.unresolvedFacetIds : objective.requiredEvidenceFacets.map((facet) => facet.id),
    roundNumber: target.round_number,
    position: target.items_answered_this_round + 1,
    ids: input.ids,
    now: input.now
  });
  sqlite.prepare("UPDATE prerequisite_detours SET status = 'returned', returned_at = ? WHERE id = ?").run(input.now, detour.id);
  sqlite.prepare("UPDATE studies SET episode_phase = 'checking', updated_at = ? WHERE id = ?").run(input.now, input.studyId);
  return true;
}

function completeDelayedReview(sqlite: Database.Database, input: {
  session: SessionRow;
  studyId: string;
  objectiveId: string;
  reviewNumber: 1 | 2;
  ids: IdGenerator;
  now: string;
}): void {
  sqlite.prepare("UPDATE assessment_sessions SET status = 'demonstrated_now', delayed_retrieval_stage = 'complete', current_item_id = NULL, completed_at = ?, updated_at = ? WHERE id = ?")
    .run(input.now, input.now, input.session.id);
  if (input.reviewNumber === 1) {
    const first = sqlite.prepare("SELECT due_at FROM retention_schedule WHERE objective_id = ? AND review_number = 1").get(input.objectiveId) as { due_at: string };
    const secondDue = new Date(new Date(first.due_at).getTime() + 8 * 24 * 60 * 60 * 1_000).toISOString();
    sqlite.prepare("UPDATE retention_schedule SET stage = 'review_1_demonstrated', completed_at = ? WHERE objective_id = ? AND review_number = 1")
      .run(input.now, input.objectiveId);
    sqlite.prepare("INSERT OR IGNORE INTO retention_schedule (id, study_id, objective_id, review_number, stage, due_at) VALUES (?, ?, ?, 2, 'review_due_2', ?)")
      .run(input.ids.next(), input.studyId, input.objectiveId, secondDue);
    sqlite.prepare("UPDATE objectives SET evidence_state = 'demonstrated_now', retention_stage = 'review_1_demonstrated', updated_at = ? WHERE id = ?")
      .run(input.now, input.objectiveId);
  } else {
    sqlite.prepare("UPDATE retention_schedule SET stage = 'demonstrated_after_delay', completed_at = ? WHERE objective_id = ? AND review_number = 2")
      .run(input.now, input.objectiveId);
    sqlite.prepare("UPDATE objectives SET evidence_state = 'demonstrated_now', retention_stage = 'demonstrated_after_delay', updated_at = ? WHERE id = ?")
      .run(input.now, input.objectiveId);
  }
  sqlite.prepare("UPDATE studies SET episode_phase = 'complete', updated_at = ? WHERE id = ?").run(input.now, input.studyId);
}

function beginRemediation(sqlite: Database.Database, input: {
  session: SessionRow;
  objective: ObjectiveContract;
  decision: ReturnType<typeof evaluateEvidenceSufficiency>;
  previousRepresentation: string;
  ids: IdGenerator;
  now: string;
  generated: GeneratedRemediation | null;
}): void {
  if (input.session.remediation_cycle_count >= 3) {
    sqlite.prepare("UPDATE remediation_plans SET status = 'stopped', feedback = 'Three focused remediation cycles have not yet resolved the required evidence. Choose a prerequisite reset, alternate representation, pause, Enough for now, or human help.', updated_at = ? WHERE session_id = ? AND cycle_number = 3")
      .run(input.now, input.session.id);
    sqlite.prepare("UPDATE assessment_sessions SET status = 'remediating', current_item_id = NULL, updated_at = ? WHERE id = ?").run(input.now, input.session.id);
    sqlite.prepare("UPDATE studies SET episode_phase = 'remediating', updated_at = ? WHERE id = ?").run(input.now, input.session.study_id);
    return;
  }
  const cycleNumber = input.session.remediation_cycle_count + 1;
  const fixture = input.generated ? {
    representation: input.generated.proposal.task.inputMode,
    rationale: input.generated.proposal.whyThisTask,
    instruction: input.generated.proposal.title,
    freshTaskPrompt: input.generated.proposal.task.prompt,
    responseLabel: input.generated.proposal.task.inputMode === "math_text" ? "Show the relationship, steps, and checks" : "Explain the fresh response",
    expectedTerms: input.generated.proposal.privateSecret.expectedTerms
  } : buildRemediationFixture({ objective: input.objective, unresolvedFacetIds: input.decision.unresolvedFacetIds, cycleNumber, previousRepresentation: input.previousRepresentation });
  const id = input.ids.next();
  sqlite.prepare("INSERT INTO remediation_plans (id, session_id, cycle_number, unresolved_facet_ids_json, representation, changed_from, rationale, instruction, fresh_task_prompt, response_label, expected_terms_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?)")
    .run(id, input.session.id, cycleNumber, JSON.stringify(input.decision.unresolvedFacetIds), fixture.representation, input.previousRepresentation, fixture.rationale, fixture.instruction, fixture.freshTaskPrompt, fixture.responseLabel, JSON.stringify(fixture.expectedTerms), input.now, input.now);
  sqlite.prepare("UPDATE assessment_sessions SET status = 'remediating', current_item_id = NULL, remediation_cycle_count = ?, updated_at = ? WHERE id = ?")
    .run(cycleNumber, input.now, input.session.id);
  sqlite.prepare("UPDATE studies SET episode_phase = 'remediating', updated_at = ? WHERE id = ?").run(input.now, input.session.study_id);
  if (input.generated) {
    const store = new LearningArtifactStore(sqlite);
    store.appendRemediation({ artifactId: input.ids.next(), studyId: input.session.study_id, objectiveId: input.objective.id, ownerEntityId: id, jobId: input.generated.jobId, commandId: input.generated.commandId, provenance: store.provenance(input.generated.jobId, input.generated.sourceVersion, input.now), targetFacetIds: input.decision.unresolvedFacetIds, proposal: input.generated.proposal });
  }
}

function reopenAndInsertReplacement(sqlite: Database.Database, input: {
  sessionId: string;
  studyId: string;
  objectiveId: string;
  sourceQuestion: string;
  ids: IdGenerator;
  now: string;
}): void {
  const session = sqlite.prepare("SELECT * FROM assessment_sessions WHERE id = ?").get(input.sessionId) as SessionRow;
  if (session.current_item_id) sqlite.prepare("UPDATE assessment_items SET status = 'replaced' WHERE id = ? AND status = 'ready'").run(session.current_item_id);
  sqlite.prepare("DELETE FROM retention_schedule WHERE objective_id = ?").run(input.objectiveId);
  sqlite.prepare("UPDATE objectives SET evidence_state = 'learning', retention_stage = 'not_scheduled', updated_at = ? WHERE id = ?").run(input.now, input.objectiveId);
  sqlite.prepare("UPDATE assessment_sessions SET status = 'active', current_item_id = NULL, completed_at = NULL, updated_at = ? WHERE id = ?").run(input.now, input.sessionId);
  sqlite.prepare("UPDATE studies SET episode_phase = 'checking', updated_at = ? WHERE id = ?").run(input.now, input.studyId);
  const objective = requireObjective(sqlite, input.objectiveId);
  const decision = evaluateEvidenceSufficiency(objective, loadEvidence(sqlite, input.objectiveId));
  insertFreshItem(sqlite, {
    sessionId: input.sessionId,
    objective,
    sourceQuestion: input.sourceQuestion,
    unresolvedFacetIds: decision.unresolvedFacetIds.length ? decision.unresolvedFacetIds : objective.requiredEvidenceFacets.map((facet) => facet.id),
    roundNumber: session.round_number,
    position: session.items_answered_this_round + 1,
    ids: input.ids,
    now: input.now
  });
}

function insertFreshItem(sqlite: Database.Database, input: {
  sessionId: string;
  objective: ObjectiveContract;
  sourceQuestion: string;
  unresolvedFacetIds: string[];
  roundNumber: number;
  position: number;
  ids: IdGenerator;
  now: string;
}): string {
  const pooled = sqlite.prepare("SELECT * FROM assessment_item_pool WHERE session_id = ? AND round_number = ? AND consumed_at IS NULL ORDER BY ordinal LIMIT 1").get(input.sessionId, input.roundNumber) as ItemPoolRow | undefined;
  if (!pooled) throw new IntakeConflictError("The preflighted fresh-item pool is exhausted; no unvalidated fallback item was inserted.");
  const candidate = privateAssessmentItemCandidateSchema.parse(JSON.parse(pooled.candidate_json));
  const priorItems = loadPriorItemSummaries(sqlite, input.sessionId);
  const preflight = preflightAssessmentItem({ candidate, objective: input.objective, priorItems, sourceQuestion: input.sourceQuestion });
  if (!preflight.valid || candidate.facetIds.some((facetId) => !input.unresolvedFacetIds.includes(facetId))) throw new IntakeConflictError("The next pooled item no longer matches the unresolved evidence contract.");
  const id = input.ids.next();
  const sequence = Number((sqlite.prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM assessment_items WHERE session_id = ?").get(input.sessionId) as { sequence: number }).sequence) + 1;
  sqlite.prepare("INSERT INTO assessment_items (id, session_id, sequence, round_number, objective_id, facet_ids_json, task_model, context_family, prompt, response_format, options_json, input_label, input_help, representation, accessible_alternative, status, assistance_level, hint_revealed, attempt_count, demonstrates_transfer, demands_reasoning, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', 'independent', false, 0, ?, ?, ?)")
    .run(id, input.sessionId, sequence, input.roundNumber, candidate.objectiveId, JSON.stringify(candidate.facetIds), candidate.taskModel, candidate.contextFamily, candidate.prompt, candidate.responseFormat, JSON.stringify(candidate.options), candidate.inputLabel, candidate.inputHelp, candidate.representation, candidate.accessibleAlternative, candidate.demonstratesTransfer ? 1 : 0, candidate.demandsReasoning ? 1 : 0, input.now);
  sqlite.prepare("INSERT INTO assessment_item_secrets (item_id, answer_key_json, solution_text, hint_text, assumptions_json, preflight_json) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, JSON.stringify(candidate.answerKey), candidate.solutionText, candidate.hint, JSON.stringify(candidate.assumptions), JSON.stringify(preflight));
  sqlite.prepare("UPDATE assessment_item_pool SET consumed_at = ? WHERE id = ?").run(input.now, pooled.id);
  sqlite.prepare("UPDATE assessment_sessions SET current_item_id = ?, updated_at = ? WHERE id = ?").run(id, input.now, input.sessionId);
  return id;
}

function storeGeneratedPool(sqlite: Database.Database, input: {
  sessionId: string;
  roundNumber: number;
  generated: GeneratedAssessmentItem[];
  source: "fixture" | "model_item_generation";
  version: string;
  ids: IdGenerator;
  now: string;
}): void {
  for (const [index, item] of input.generated.entries()) {
    sqlite.prepare("INSERT INTO assessment_item_pool (id, session_id, round_number, ordinal, candidate_json, preflight_json, generation_source, generation_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(input.ids.next(), input.sessionId, input.roundNumber, index + 1, JSON.stringify(item.candidate), JSON.stringify(item.preflight), input.source, input.version, input.now);
  }
}

function loadPriorItemSummaries(sqlite: Database.Database, sessionId: string): Array<{ contextFamily: string; prompt: string }> {
  return (sqlite.prepare("SELECT context_family, prompt FROM assessment_items WHERE session_id = ? ORDER BY sequence").all(sessionId) as Array<{ context_family: string; prompt: string }>).map((item) => ({ contextFamily: item.context_family, prompt: item.prompt }));
}

function scoreSingleSelect(key: Extract<PrivateAnswerKey, { kind: "single_select" }>, response: string): ScoringOutcome {
  const supported = response.trim() === key.correctOptionId;
  return {
    result: supported ? "supported" : "not_yet_supported",
    scoringStatus: "valid",
    scoringMethod: "deterministic",
    rubricEvidence: [{ criterionId: "closed-response-key", judgment: supported ? "supported" : "not_yet_supported", learnerFacingFeedback: supported ? "The selected relationship satisfies the deterministic key." : "The selection does not satisfy the deterministic relationship check." }],
    criterionEvidence: [{ criterionId: "closed-response-key", description: "Select the construct-relevant relationship.", judgment: supported ? "supported" : "not_yet_supported", learnerFacingFeedback: supported ? "The selection preserves the required relationship." : "The selected move does not preserve the required relationship as written." }],
    evaluatorProvenance: { source: "deterministic", version: "closed-grader.v1" },
    preserved: "Your selection makes the proposed relationship explicit and gives a concrete point to examine.",
    exactMismatch: supported ? null : "The selected move does not preserve the relationship under the stated conditions.",
    smallestUsefulCue: "Check which option applies the same valid condition or operation to the full relationship.",
    revisionInvitation: supported ? "Continue to a fresh explanation task; this selection alone cannot close the objective." : "Use the cue on the next fresh item; the answer key remains private.",
  };
}

function scoreNumeric(key: Extract<PrivateAnswerKey, { kind: "numeric" }>, response: string): ScoringOutcome {
  const value = Number.parseFloat(response.replace(",", "."));
  const supported = Number.isFinite(value) && Math.abs(value - key.expectedValue) <= key.tolerance;
  const unitReady = key.expectedUnit === null || [key.expectedUnit, ...key.compatibleUnits].some((unit) => response.toLowerCase().includes(unit.toLowerCase()));
  const result: EvidenceResult = supported && unitReady ? "supported" : Number.isFinite(value) ? "not_yet_supported" : "unscorable";
  return {
    result,
    scoringStatus: result === "unscorable" ? "unscorable" : "valid",
    scoringMethod: "deterministic",
    rubricEvidence: [{ criterionId: "numeric-key", judgment: result, learnerFacingFeedback: supported && !unitReady ? "The value is within tolerance, but the required unit is missing." : result === "supported" ? "The value and unit satisfy the deterministic key." : "The value does not satisfy the deterministic key." }],
    criterionEvidence: [{ criterionId: "numeric-key", description: "Compute the requested value with compatible units.", judgment: result, learnerFacingFeedback: supported && !unitReady ? "Add the required unit." : result === "supported" ? "The value and unit are supported." : "Recheck the relationship and unit." }],
    evaluatorProvenance: { source: "deterministic", version: "numeric-grader.v1" },
    preserved: Number.isFinite(value) ? "A numeric result is present and can be checked directly." : "The response is preserved, but no numeric value can yet be checked.",
    exactMismatch: result === "supported" ? null : supported ? "The numeric value is plausible, but the required unit is not explicit." : "The numeric value does not match the relationship within the allowed tolerance.",
    smallestUsefulCue: "Recalculate from the governing relationship and write the unit beside the result.",
    revisionInvitation: "Revise once if useful, then use a fresh task for independent evidence."
  };
}

function evaluationOutcome(evaluation: CriterionEvaluation, criteria: PrivateAssessmentCriterion[], solutionText: string, response: string): ScoringOutcome {
  const byId = new Map(evaluation.proposal.judgments.map((judgment) => [judgment.criterionId, judgment]));
  const returnedIds = evaluation.proposal.judgments.map((judgment) => judgment.criterionId);
  const complete = returnedIds.length === criteria.length && new Set(returnedIds).size === returnedIds.length && criteria.every((criterion) => byId.has(criterion.id));
  const feedbackText = [evaluation.proposal.preserved, evaluation.proposal.exactMismatch, evaluation.proposal.smallestUsefulCue, evaluation.proposal.revisionInvitation, ...evaluation.proposal.judgments.map((judgment) => judgment.learnerFacingFeedback)].filter(Boolean).join(" ");
  if (!complete || leaksSolution(feedbackText, solutionText)) return evaluatorFailureOutcome(criteria, evaluation.jobId ?? null);
  const judgments = criteria.map((criterion) => {
    const judgment = byId.get(criterion.id)!;
    if (judgment.judgment === "supported" && !criterionResponseObservable(criterion, response)) {
      return { ...judgment, judgment: "partially_supported" as const, learnerFacingFeedback: "Relevant terms are present, but the relationship between them is not yet explicit enough for independent evidence." };
    }
    return judgment;
  });
  const guardedByObservableResponse = judgments.some((judgment) => judgment.judgment !== byId.get(judgment.criterionId)?.judgment);
  const result = reduceJudgments(judgments.map((judgment) => judgment.judgment));
  const effectiveMismatch = guardedByObservableResponse
    ? "Relevant terms are present, but the response does not yet connect all required terms through an observable relationship or check."
    : evaluation.proposal.exactMismatch;
  if (result !== "supported" && effectiveMismatch === null) return evaluatorFailureOutcome(criteria, evaluation.jobId ?? null);
  const guardedById = new Map(judgments.map((judgment) => [judgment.criterionId, judgment]));
  const scoringStatus: ScoringStatus = result === "unscorable" ? "unscorable" : "valid";
  return {
    jobId: evaluation.jobId ?? null,
    result,
    scoringStatus,
    scoringMethod: "rubric_constrained_model",
    rubricEvidence: judgments.map((judgment) => ({ criterionId: judgment.criterionId, judgment: judgment.judgment, learnerFacingFeedback: sanitizeFeedback(judgment.learnerFacingFeedback) })),
    criterionEvidence: criteria.map((criterion) => {
      const judgment = guardedById.get(criterion.id)!;
      return { criterionId: criterion.id, description: criterion.description, judgment: judgment.judgment, learnerFacingFeedback: sanitizeFeedback(judgment.learnerFacingFeedback) };
    }),
    evaluatorProvenance: { source: "model_criterion_judgment", version: evaluation.provenance.version },
    preserved: sanitizeFeedback(evaluation.proposal.preserved),
    exactMismatch: result === "supported" ? null : effectiveMismatch ? sanitizeFeedback(effectiveMismatch) : null,
    smallestUsefulCue: sanitizeFeedback(evaluation.proposal.smallestUsefulCue),
    revisionInvitation: sanitizeFeedback(evaluation.proposal.revisionInvitation)
  };
}

function evaluatorFailureOutcome(criteria: PrivateAssessmentCriterion[], jobId: string | null = null): ScoringOutcome {
  return {
    jobId,
    result: "unscorable",
    scoringStatus: "evaluator_failed",
    scoringMethod: "rubric_constrained_model",
    rubricEvidence: criteria.map((criterion) => ({ criterionId: criterion.id, judgment: "unscorable", learnerFacingFeedback: "The evaluator could not return a complete valid criterion judgment." })),
    criterionEvidence: criteria.map((criterion) => ({ criterionId: criterion.id, description: criterion.description, judgment: "unscorable", learnerFacingFeedback: "No valid criterion judgment was available." })),
    evaluatorProvenance: { source: "model_criterion_judgment", version: "evaluation-failed.v1" },
    preserved: "Your response is preserved exactly as submitted.",
    exactMismatch: "The evaluator did not return a complete valid judgment, so this item is set aside rather than counted against you.",
    smallestUsefulCue: "No revision is required for this item; a fresh replacement will be provided.",
    revisionInvitation: "Continue with the replacement item or challenge the evaluation record."
  };
}

function reduceJudgments(judgments: EvidenceResult[]): EvidenceResult {
  if (judgments.some((judgment) => judgment === "unscorable")) return "unscorable";
  if (judgments.some((judgment) => judgment === "needs_clarification")) return "needs_clarification";
  if (judgments.some((judgment) => judgment === "not_yet_supported")) return "not_yet_supported";
  if (judgments.some((judgment) => judgment === "partially_supported")) return "partially_supported";
  return "supported";
}

function loadEvidence(sqlite: Database.Database, objectiveId: string): EvidenceRecord[] {
  const rows = sqlite.prepare("SELECT er.*, a.response FROM evidence_records er JOIN attempts a ON a.id = er.attempt_id WHERE er.objective_id = ? ORDER BY er.recorded_at").all(objectiveId) as EvidenceRow[];
  return mapEvidenceRows(rows);
}

function loadEvidenceForRound(sqlite: Database.Database, objectiveId: string, sessionId: string, roundNumber: number): EvidenceRecord[] {
  const rows = sqlite.prepare("SELECT er.*, a.response FROM evidence_records er JOIN attempts a ON a.id = er.attempt_id JOIN assessment_items ai ON ai.id = a.task_id WHERE er.objective_id = ? AND ai.session_id = ? AND ai.round_number = ? ORDER BY er.recorded_at")
    .all(objectiveId, sessionId, roundNumber) as EvidenceRow[];
  return mapEvidenceRows(rows);
}

function mapEvidenceRows(rows: EvidenceRow[]): EvidenceRecord[] {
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
    rubricEvidence: JSON.parse(row.rubric_evidence_json),
    result: row.result,
    scoringStatus: row.scoring_status,
    evaluatorProvenance: JSON.parse(row.evaluator_provenance_json),
    revisionHistory: JSON.parse(row.revision_history_json),
    demonstratesTransfer: Boolean(row.demonstrates_transfer),
    demonstratesReasoning: Boolean(row.demonstrates_reasoning),
    contradictsClaim: Boolean(row.contradicts_claim),
    contradictionResolvedAt: row.contradiction_resolved_at
  }));
}

function requireAssessmentItem(sqlite: Database.Database, studyId: string, assessmentId: string, itemId: string): AssessmentItemRow {
  const row = sqlite.prepare("SELECT ai.*, s.study_id, s.episode_id, s.current_item_id, s.status AS session_status, s.review_number, s.delayed_retrieval_stage, sr.selected_question FROM assessment_items ai JOIN assessment_sessions s ON s.id = ai.session_id JOIN instruction_plans ip ON ip.id = s.instruction_plan_id JOIN source_revisions sr ON sr.id = ip.source_revision_id WHERE ai.id = ? AND ai.session_id = ? AND s.study_id = ?")
    .get(itemId, assessmentId, studyId) as AssessmentItemRow | undefined;
  if (!row) throw new IntakeNotFoundError("assessment_item");
  return row;
}

function requireItemSecret(sqlite: Database.Database, itemId: string): ItemSecretRow {
  const secret = sqlite.prepare("SELECT * FROM assessment_item_secrets WHERE item_id = ?").get(itemId) as ItemSecretRow | undefined;
  if (!secret) throw new IntakeNotFoundError("assessment_item_secret");
  return secret;
}

function requireObjective(sqlite: Database.Database, objectiveId: string): ObjectiveContract {
  const row = sqlite.prepare("SELECT contract_json FROM objectives WHERE id = ? AND superseded_at IS NULL").get(objectiveId) as { contract_json: string } | undefined;
  if (!row) throw new IntakeNotFoundError("objective");
  return objectiveContractSchema.parse(JSON.parse(row.contract_json));
}

function loadObjectives(sqlite: Database.Database, studyId: string): ObjectiveContract[] {
  return (sqlite.prepare("SELECT contract_json FROM objectives WHERE study_id = ? AND superseded_at IS NULL").all(studyId) as Array<{ contract_json: string }>).map((row) => objectiveContractSchema.parse(JSON.parse(row.contract_json)));
}

function requireSourceQuestion(sqlite: Database.Database, assessmentId: string): string {
  const row = sqlite.prepare("SELECT sr.selected_question FROM assessment_sessions s JOIN instruction_plans ip ON ip.id = s.instruction_plan_id JOIN source_revisions sr ON sr.id = ip.source_revision_id WHERE s.id = ?").get(assessmentId) as { selected_question: string | null } | undefined;
  if (!row?.selected_question) throw new IntakeNotFoundError("confirmed_question");
  return row.selected_question;
}

function requireEvidenceId(sqlite: Database.Database, attemptId: string): string {
  return (sqlite.prepare("SELECT id FROM evidence_records WHERE attempt_id = ?").get(attemptId) as { id: string }).id;
}

function requireTaskId(sqlite: Database.Database, attemptId: string): string {
  return (sqlite.prepare("SELECT task_id FROM attempts WHERE id = ?").get(attemptId) as { task_id: string }).task_id;
}

function hasCommand(sqlite: Database.Database, commandId: string): boolean {
  return Boolean(sqlite.prepare("SELECT 1 FROM domain_events WHERE command_id = ?").get(commandId));
}

function eligibilityExplanation(row: FeedbackRow): string {
  if (row.scoring_status === "disputed") return "This item is suspended while the learner challenge is honored.";
  if (row.scoring_status !== "valid") return "An invalid, ambiguous, unscorable, or failed evaluation cannot provide decisive evidence.";
  if (row.assistance_level !== "independent") return "Hinted or supported work remains practice and must be followed by a fresh independent task.";
  if (parseJsonArray(row.revision_history_json).length > 0) return "A revision on the same task is useful practice but is not fresh independent evidence.";
  if (row.result !== "supported") return "The response does not yet support this facet; a later fresh task can provide new evidence.";
  return "This response is valid independent evidence, but the objective still requires corroboration across fresh contexts.";
}

function provenanceLabel(record: EvidenceRecord): string {
  if (record.evaluatorProvenance.source === "deterministic") return "Deterministic closed-response scoring";
  if (record.evaluatorProvenance.source === "human_challenge") return "Learner-requested re-evaluation";
  return "Criterion evaluation against server-held analytic criteria";
}

function assistanceHistory(items: Array<{ assistanceLevel: string; revealedHint: string | null }>, remediationCycles: number): string[] {
  const history = new Set<string>();
  if (items.some((item) => item.assistanceLevel === "independent")) history.add("Independent checkpoint work recorded");
  if (items.some((item) => item.revealedHint !== null)) history.add("At least one item used a cue and was excluded from decisive evidence");
  if (remediationCycles > 0) history.add(`${remediationCycles} focused remediation cycle${remediationCycles === 1 ? "" : "s"} used`);
  return [...history];
}

function learnerReason(reason: string): string {
  if (reason === "more_independent_tasks_needed") return "More independent fresh tasks are needed.";
  if (reason === "different_surface_features_needed") return "Evidence is still needed in a different surface context.";
  if (reason === "transfer_evidence_needed") return "A fresh transfer task is still needed.";
  if (reason === "reasoning_evidence_needed") return "The governing reason must still be made observable.";
  if (reason === "unresolved_contradiction") return "A contradictory response still needs a fresh resolving task.";
  return reason.replaceAll("_", " ");
}

function sanitizeFeedback(value: string): string {
  return value.replace(/\b(genius|gifted|naturally talented|so smart|born to)\b/gi, "careful work").trim();
}

function leaksSolution(feedback: string, solution: string): boolean {
  const normalizedSolution = normalize(solution);
  const normalizedFeedback = normalize(feedback);
  if (/\b(the complete answer is|the final answer is|copy these steps|the correct option is|choose option)\b/i.test(feedback)) return true;
  if (normalizedSolution.length < 20) return false;
  if (normalizedFeedback.includes(normalizedSolution)) return true;
  const solutionWords = normalizedSolution.split(" ").filter(Boolean);
  const windowSize = Math.min(6, solutionWords.length);
  if (windowSize < 4) return false;
  for (let index = 0; index <= solutionWords.length - windowSize; index += 1) {
    if (normalizedFeedback.includes(solutionWords.slice(index, index + windowSize).join(" "))) return true;
  }
  return false;
}

function criterionResponseObservable(criterion: PrivateAssessmentCriterion, response: string): boolean {
  const normalized = normalize(response);
  const words = normalized.split(" ").filter(Boolean);
  const matchedTerms = criterion.expectedTerms.filter((term) => normalized.includes(normalize(term))).length;
  const requiredTerms = Math.min(3, criterion.expectedTerms.length);
  const hasReasoningLink = /\b(because|therefore|thus|then|when|if|so|which|by|preserv\w*|check\w*|show\w*|cause\w*|means?)\b/i.test(response);
  const hasRepetitionPattern = /\b([a-z][a-z0-9-]*)\b(?:\s+\1\b){2,}/i.test(normalized);
  return response.trim().length >= criterion.minimumLength && matchedTerms >= requiredTerms && hasReasoningLink && new Set(words).size >= 7 && !hasRepetitionPattern;
}

function normalize(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function parseJsonArray(value: string): string[] { return JSON.parse(value) as string[]; }

function forecastRemediation(sqlite: Database.Database, item: AssessmentItemRow, outcome: ScoringOutcome, response: string, now: string): { objective: ObjectiveContract; unresolvedFacetIds: string[]; priorContextFamilies: string[] } | null {
  if (item.review_number || outcome.scoringStatus !== "valid") return null;
  const isRevision = item.attempt_count > 0;
  const canRevise = !isRevision && item.response_format !== "single_select" && outcome.result !== "supported";
  if (canRevise) return null;
  const session = sqlite.prepare("SELECT * FROM assessment_sessions WHERE id = ?").get(item.session_id) as SessionRow;
  if (session.remediation_cycle_count >= 3) return null;
  const objective = requireObjective(sqlite, item.objective_id);
  const blueprint = assessmentBlueprintSchema.parse(JSON.parse(session.blueprint_json));
  const existing = loadEvidence(sqlite, item.objective_id).filter((record) => record.contextFamily !== item.context_family);
  const hypothetical = evidenceRecordSchema.parse({
    objectiveId: item.objective_id,
    requiredFacet: parseJsonArray(item.facet_ids_json)[0],
    taskModel: item.task_model,
    contextFamily: item.context_family,
    attemptId: item.id,
    timestamp: now,
    response,
    assistanceLevel: item.assistance_level,
    solutionPreviouslyExposed: false,
    scoringMethod: outcome.scoringMethod,
    rubricEvidence: outcome.rubricEvidence,
    result: outcome.result,
    scoringStatus: outcome.scoringStatus,
    evaluatorProvenance: outcome.evaluatorProvenance,
    revisionHistory: isRevision ? [{ revision: item.attempt_count, response: "Prior response retained privately", recordedAt: now }] : [],
    demonstratesTransfer: Boolean(item.demonstrates_transfer),
    demonstratesReasoning: Boolean(item.demands_reasoning),
    contradictsClaim: outcome.result !== "supported" && item.assistance_level === "independent" && !isRevision,
    contradictionResolvedAt: null
  });
  const decision = evaluateEvidenceSufficiency(objective, [...existing, hypothetical]);
  const answered = session.items_answered_this_round + (isRevision ? 0 : 1);
  if (checkpointDisposition(blueprint, answered, decision) !== "remediate") return null;
  return { objective, unresolvedFacetIds: decision.unresolvedFacetIds.length ? decision.unresolvedFacetIds : objective.requiredEvidenceFacets.map((facet) => facet.id), priorContextFamilies: (sqlite.prepare("SELECT context_family FROM assessment_items WHERE session_id = ?").all(item.session_id) as Array<{ context_family: string }>).map((row) => row.context_family) };
}

type ScoringOutcome = {
  jobId?: string | null;
  result: EvidenceResult;
  scoringStatus: ScoringStatus;
  scoringMethod: "deterministic" | "rubric_constrained_model";
  rubricEvidence: Array<{ criterionId: string; judgment: EvidenceResult; learnerFacingFeedback: string }>;
  criterionEvidence: PublicCriterionEvidence[];
  evaluatorProvenance: { source: "deterministic" | "model_criterion_judgment" | "human_challenge"; version: string };
  preserved: string;
  exactMismatch: string | null;
  smallestUsefulCue: string;
  revisionInvitation: string;
};
type GeneratedRemediation = { proposal: RemediationProposal; jobId: string; commandId: string; sourceVersion: number };

type StartPlanRow = { id: string; status: string; objective_id: string; source_revision_id: string; contract_json: string; selected_question: string | null };
type SessionRow = {
  id: string; study_id: string; objective_id: string; instruction_plan_id: string; episode_id: string; blueprint_json: string; status: string; current_item_id: string | null;
  review_number: number | null; delayed_retrieval_stage: string | null; round_number: number; items_answered_this_round: number; remediation_cycle_count: number; selected_view: string; updated_at: string;
};
type SessionWithContractRow = SessionRow & { study_version: number; contract_json: string };
type AssessmentItemRow = {
  id: string; session_id: string; sequence: number; round_number: number; objective_id: string; facet_ids_json: string; task_model: string; context_family: string; prompt: string;
  response_format: string; options_json: string; input_label: string; input_help: string | null; representation: string; accessible_alternative: string; status: string; assistance_level: string;
  hint_revealed: number; coach_solution_exposed: number; attempt_count: number; demonstrates_transfer: number; demands_reasoning: number; study_id: string; episode_id: string; current_item_id: string | null;
  session_status: string; review_number: number | null; delayed_retrieval_stage: string | null; selected_question: string;
};
type ItemWithHintRow = AssessmentItemRow & { hint_text: string };
type ItemSecretRow = { item_id: string; answer_key_json: string; solution_text: string; hint_text: string };
type EvidenceRow = {
  id: string; objective_id: string; attempt_id: string; required_facet: string; task_model: string; context_family: string; assistance_level: string; solution_previously_exposed: number;
  scoring_method: string; rubric_evidence_json: string; result: string; scoring_status: string; evaluator_provenance_json: string; revision_history_json: string; demonstrates_transfer: number;
  demonstrates_reasoning: number; contradicts_claim: number; contradiction_resolved_at: string | null; recorded_at: string; response: string; attempt_response: string;
};
type FeedbackRow = { evidence_id: string; item_id: string; result: EvidenceResult; scoring_status: ScoringStatus; assistance_level: string; revision_history_json: string; preserved: string; exact_mismatch: string | null; smallest_useful_cue: string; revision_invitation: string; criterion_evidence_json: string; created_at: string };
type RemediationRow = { id: string; session_id: string; cycle_number: number; unresolved_facet_ids_json: string; representation: string; changed_from: string; rationale: string; instruction: string; fresh_task_prompt: string; response_label: string; expected_terms_json: string; status: string; response: string | null; feedback: string | null; objective_id: string; study_id: string; session_status: string };
type ItemPoolRow = { id: string; session_id: string; round_number: number; ordinal: number; candidate_json: string; preflight_json: string; generation_source: string; generation_version: string; created_at: string; consumed_at: string | null };
