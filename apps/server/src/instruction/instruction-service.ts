import type Database from "better-sqlite3";
import {
  instructionActionRequestSchema,
  instructionFeedbackSchema,
  objectiveContractSchema,
  publicInstructionPlanSchema,
  publicInstructionStepSchema,
  publicInstructionTaskSchema,
  sourceHelpArtifactSchema,
  studentProductSchema,
  studyCommandSchema,
  type AssistanceLevel,
  type InstructionActionRequest,
  type InstructionActionResponse,
  type InstructionFeedback,
  type ObjectiveContract,
  type PublicInstructionPlan
} from "@atlas/contracts";
import { selectInstructionRoute } from "@atlas/pedagogy";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { IdempotentCommandBoundary } from "../commands/idempotent-command-boundary.js";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";
import { IntakeConflictError, IntakeNotFoundError, IntakeValidationError } from "../intake/intake-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderGatewayError } from "../provider/provider-errors.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import { LearningArtifactStore } from "./artifact-store.js";
import { canonicalizeInstructionEpisode } from "./instruction-policy.js";
import { preflightDifferentExample, preflightInstructionEpisode, preflightSourceSolution } from "./instruction-preflight.js";
import { differentExampleProposalSchema, instructionEpisodeProposalSchema, sourceSolutionProposalSchema, type DifferentExampleProposal, type InstructionEpisodeProposal, type SourceSolutionProposal } from "./private-contracts.js";

export class InstructionService {
  private readonly commands: IdempotentCommandBoundary;
  private readonly artifacts: LearningArtifactStore;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault
  ) {
    this.commands = new IdempotentCommandBoundary(sqlite);
    this.artifacts = new LearningArtifactStore(sqlite);
  }

  async start(studyId: string, diagnosticId: string, commandId: string, expectedStudyVersion: number, confirmationNonce?: string, signal = new AbortController().signal): Promise<PublicInstructionPlan> {
    const diagnostic = this.startRow(studyId, diagnosticId);
    if (!["routed", "skipped"].includes(diagnostic.status)) throw new IntakeConflictError("Complete or skip the micro-diagnostic before opening instruction.");
    const existing = this.sqlite.prepare("SELECT id FROM instruction_plans WHERE objective_id = ? AND superseded_at IS NULL").get(diagnostic.target_objective_id) as { id: string } | undefined;
    if (existing) return this.getPlan(existing.id);
    const objective = objectiveContractSchema.parse(JSON.parse(diagnostic.contract_json));
    const route = selectInstructionRoute({ objective, diagnosticRoute: diagnostic.route ?? "uncertain" });
    const sourceQuestion = diagnostic.selected_question ?? objective.sourceQuestionAlignment;
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute<InstructionEpisodeProposal>({
      studyId, sourceVersion: expectedStudyVersion, operationKey: `instruction:${objective.id}:${commandId}:${configuration.catalogRevision}`,
      operationKind: "instruction_episode", effectiveConfig: configuration, credentialFingerprint: key ? credentialFingerprint(key) : null,
      confirmationNonce: confirmationNonce ?? null,
      input: { studyId, objective, route: route.route, sourceQuestion, diagnosticSummary: diagnostic.why_this_path, diagnosticWasSkipped: diagnostic.status === "skipped" }
    }, signal);
    const proposal = canonicalizeInstructionEpisode({ proposal: instructionEpisodeProposalSchema.parse(execution.output), sourceQuestion });
    const preflight = preflightInstructionEpisode({ proposal, objective, sourceQuestion, expectedRoute: route.route, diagnosticWasSkipped: diagnostic.status === "skipped" });
    if (!preflight.valid) this.rejectGeneratedResult(execution.jobId);
    const planId = this.ids.next();
    const artifactId = this.ids.next();
    const applied = this.coordinator.commit(execution.jobId, expectedStudyVersion, () => this.commands.execute(studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "start_instruction", payload: { diagnosticId } }), (context) => {
      const now = this.clock.now().toISOString();
      const episodeId = this.ids.next();
      const sequence = Number((context.sqlite.prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM episodes WHERE study_id = ?").get(studyId) as { sequence: number }).sequence) + 1;
      const stepIds = proposal.steps.map(() => this.ids.next());
      context.sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'teaching', ?, ?)").run(episodeId, studyId, objective.id, sequence, now);
      context.sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, current_step_id, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'guided', ?, ?)")
        .run(planId, studyId, diagnostic.source_revision_id, objective.id, episodeId, route.route, proposal.routeBasis, proposal.title, stepIds[0], now, now);
      proposal.steps.forEach((step, index) => {
        const stepId = stepIds[index]!;
        context.sqlite.prepare("INSERT INTO instruction_steps (id, plan_id, sequence, kind, title, purpose, why_next, status, public_content_json, task_json, assistance_level, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'independent', ?, ?)")
          .run(stepId, planId, index + 1, step.kind, step.title, step.purpose, step.whyNext, index === 0 ? "ready" : "locked", JSON.stringify(step.content), step.task ? JSON.stringify(step.task) : null, now, now);
        if (step.privateSecret) context.sqlite.prepare("INSERT INTO instruction_task_secrets (step_id, answer_key_json, private_rubric_json, source_solution_text) VALUES (?, ?, ?, NULL)")
          .run(stepId, JSON.stringify({ expectedTerms: step.privateSecret.expectedTerms }), JSON.stringify({ minimumLength: step.privateSecret.minimumLength, constructCriteria: step.privateSecret.constructCriteria }));
      });
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'teaching' WHERE id = ?").run(studyId);
      this.artifacts.appendInstructionEpisode({ artifactId, studyId, objectiveId: objective.id, ownerEntityId: planId, jobId: execution.jobId, commandId, provenance: this.artifacts.provenance(execution.jobId, expectedStudyVersion, now), route: route.route, proposal });
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_plan_created", payload: { planId, objectiveId: objective.id }, occurredAt: now } };
    }));
    return this.getPlan(applied.event.kind === "instruction_plan_created" ? applied.event.payload.planId : planId);
  }

  async act(studyId: string, planId: string, stepId: string, rawInput: InstructionActionRequest, signal = new AbortController().signal): Promise<InstructionActionResponse> {
    const input = instructionActionRequestSchema.parse(rawInput);
    const duplicate = this.commandExists(input.commandId);
    if (duplicate) return { plan: this.getPlan(planId), feedback: input.kind === "response" ? this.feedbackForCommand(input.commandId) : null };
    const row = this.requireActionableStep(this.sqlite, studyId, planId, stepId);
    const task = row.task_json ? publicInstructionTaskSchema.parse(JSON.parse(row.task_json)) : null;
    if (input.kind === "continue") {
      if (task) throw new IntakeValidationError("response", "This step needs a response before continuing.");
      this.applyContinue(studyId, planId, stepId, input);
      return { plan: this.getPlan(planId), feedback: null };
    }
    if (!task) throw new IntakeValidationError("response", "This reading step does not accept a response.");
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute<InstructionFeedback>({
      studyId, sourceVersion: input.expectedStudyVersion, operationKey: `guided-practice:${stepId}:${input.commandId}:${configuration.catalogRevision}`,
      operationKind: "guided_practice", effectiveConfig: configuration, credentialFingerprint: key ? credentialFingerprint(key) : null,
      confirmationNonce: input.proConfirmationNonce ?? null,
      input: { studyId, objectiveId: row.objective_id, taskId: stepId, prompt: task.prompt, response: input.response, assistanceLevel: row.max_assistance_level, attemptCount: row.attempt_count, solutionExposed: Boolean(row.solution_exposed) }
    }, signal);
    const feedback = instructionFeedbackSchema.parse(execution.output);
    if (feedback.eligibleForIndependentEvidence && (row.max_assistance_level !== "independent" || row.attempt_count > 0 || row.solution_exposed)) this.rejectGeneratedResult(execution.jobId);
    this.coordinator.commit(execution.jobId, input.expectedStudyVersion, () => this.commands.execute(studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind: "submit_instruction_response", payload: { planId, stepId, response: input.response } }), (context) => {
      const now = this.clock.now().toISOString();
      const current = this.requireActionableStep(context.sqlite, studyId, planId, stepId);
      context.sqlite.prepare("INSERT INTO attempts (id, study_id, episode_id, objective_id, task_id, response, assistance_level, solution_previously_exposed, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(this.ids.next(), studyId, current.episode_id, current.objective_id, stepId, input.response, current.max_assistance_level, current.solution_exposed, now);
      context.sqlite.prepare("UPDATE instruction_steps SET attempt_count = attempt_count + 1, last_feedback = ?, updated_at = ? WHERE id = ?").run(feedbackText(feedback), now, stepId);
      if (task.sourceQuestion) context.sqlite.prepare("UPDATE instruction_plans SET source_attempted = true, updated_at = ? WHERE id = ?").run(now, planId);
      const provenance = this.artifacts.provenance(execution.jobId, input.expectedStudyVersion, now);
      const product = studentProductSchema.parse({ id: this.ids.next(), objectiveId: current.objective_id, kind: productKind(current.kind), prompt: task.prompt, responseFormat: task.inputMode, requiredElements: publicProductRequirements(current.kind, task.inputMode), evidenceRole: "practice" });
      this.artifacts.appendStudentProduct({ artifactId: this.ids.next(), studyId, objectiveId: current.objective_id, ownerEntityId: stepId, jobId: execution.jobId, commandId: input.commandId, provenance, taskId: stepId, product, response: input.response, assistanceLevel: current.max_assistance_level });
      if (current.kind === "prediction") this.artifacts.appendPrediction({ artifactId: this.ids.next(), studyId, objectiveId: current.objective_id, ownerEntityId: stepId, jobId: execution.jobId, commandId: input.commandId, provenance, taskId: stepId, prompt: task.prompt, response: input.response });
      this.artifacts.appendFeedback({ artifactId: this.ids.next(), studyId, objectiveId: current.objective_id, ownerEntityId: stepId, jobId: execution.jobId, commandId: input.commandId, provenance, taskId: stepId, feedback });
      if (feedback.practiceResult === "ready_to_continue") advance(context.sqlite, planId, stepId, now, current.max_assistance_level);
      const updated = context.sqlite.prepare("SELECT status, assistance_level FROM instruction_steps WHERE id = ?").get(stepId) as { status: "ready" | "complete"; assistance_level: AssistanceLevel };
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId, status: updated.status, assistanceLevel: updated.assistance_level }, occurredAt: now } };
    }));
    return { plan: this.getPlan(planId), feedback };
  }

  adjustSupport(studyId: string, planId: string, stepId: string, commandId: string, expectedStudyVersion: number, direction: "more" | "less"): PublicInstructionPlan {
    const command = studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "adjust_instruction_support", payload: { planId, stepId, direction } });
    this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const row = this.requireActionableStep(context.sqlite, studyId, planId, stepId);
      if (!row.task_json) throw new IntakeConflictError("Support controls apply to response steps.");
      const levels = ["independent", "prompt_only", "strategy_hint", "worked_step"] as const;
      const index = levels.indexOf(row.assistance_level as typeof levels[number]);
      if (index < 0) throw new IntakeConflictError("Support cannot be changed after the source solution is revealed.");
      const nextIndex = direction === "more" ? Math.min(levels.length - 1, index + 1) : Math.max(0, index - 1);
      const next = levels[nextIndex]!;
      const maximumIndex = Math.max(levels.indexOf(row.max_assistance_level as typeof levels[number]), nextIndex);
      const maximum = levels[Math.max(0, maximumIndex)]!;
      context.sqlite.prepare("UPDATE instruction_steps SET assistance_level = ?, max_assistance_level = ?, last_feedback = ?, updated_at = ? WHERE id = ?").run(next, maximum, supportText(next), now, stepId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId, status: "ready", assistanceLevel: next }, occurredAt: now } };
    });
    return this.getPlan(planId);
  }

  async differentExample(studyId: string, planId: string, commandId: string, expectedStudyVersion: number, stepId?: string, confirmationNonce?: string, signal = new AbortController().signal): Promise<PublicInstructionPlan> {
    if (this.commandExists(commandId)) return this.getPlan(planId);
    const target = stepId
      ? this.sqlite.prepare("SELECT istep.*, ip.objective_id, ip.source_revision_id, ip.current_step_id, ip.status AS plan_status FROM instruction_steps istep JOIN instruction_plans ip ON ip.id = istep.plan_id WHERE istep.id = ? AND istep.plan_id = ? AND ip.study_id = ? AND ip.superseded_at IS NULL").get(stepId, planId, studyId) as (StepRow & { objective_id: string; source_revision_id: string; current_step_id: string; plan_status: string }) | undefined
      : this.sqlite.prepare("SELECT istep.*, ip.objective_id, ip.source_revision_id, ip.current_step_id, ip.status AS plan_status FROM instruction_steps istep JOIN instruction_plans ip ON ip.id = istep.plan_id WHERE istep.plan_id = ? AND istep.kind = 'worked_example'").get(planId) as (StepRow & { objective_id: string; source_revision_id: string; current_step_id: string; plan_status: string }) | undefined;
    if (!target) throw new IntakeConflictError("The requested example step is unavailable.");
    if (stepId && (target.plan_status !== "active" || target.current_step_id !== target.id || target.status !== "ready" || target.task_json)) throw new IntakeConflictError("Another example is available only for the current reading step.");
    const objective = this.objective(target.objective_id);
    const sourceQuestion = this.sourceQuestion(target.source_revision_id);
    const prior = this.artifacts.listDifferentExamples(target.id);
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute<DifferentExampleProposal>({ studyId, sourceVersion: expectedStudyVersion, operationKey: `different-example:${target.id}:${commandId}:${configuration.catalogRevision}`, operationKind: "different_example", effectiveConfig: configuration, credentialFingerprint: key ? credentialFingerprint(key) : null, confirmationNonce: confirmationNonce ?? null, input: { studyId, planId, objective, parentStepId: target.id, parentTitle: target.title, parentContent: JSON.parse(target.public_content_json), priorExampleTitles: prior.map((example) => example.title), sourceQuestion } }, signal);
    const proposal = differentExampleProposalSchema.parse(execution.output);
    const preflight = preflightDifferentExample({
      proposal,
      sourceQuestion,
      priorTitles: [target.title, ...prior.map((example) => example.title)],
      priorContent: [JSON.parse(target.public_content_json), ...prior.map((example) => example.content)]
    });
    if (!preflight.valid) this.rejectGeneratedResult(execution.jobId);
    this.coordinator.commit(execution.jobId, expectedStudyVersion, () => this.commands.execute(studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "request_different_example", payload: { planId, stepId: target.id } }), (context) => {
      const now = this.clock.now().toISOString();
      const row = context.sqlite.prepare("SELECT status, assistance_level FROM instruction_steps WHERE id = ? AND plan_id = ?").get(target.id, planId) as { status: "locked" | "ready" | "complete"; assistance_level: AssistanceLevel } | undefined;
      if (!row) throw new IntakeNotFoundError("instruction_step");
      this.artifacts.appendDifferentExample({ artifactId: this.ids.next(), studyId, objectiveId: objective.id, ownerEntityId: target.id, jobId: execution.jobId, commandId, provenance: this.artifacts.provenance(execution.jobId, expectedStudyVersion, now), parentStepId: target.id, proposal, generatedAt: now });
      context.sqlite.prepare("UPDATE instruction_steps SET last_feedback = 'A new analogous example version is available.', updated_at = ? WHERE id = ?").run(now, target.id);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId: target.id, status: row.status, assistanceLevel: row.assistance_level }, occurredAt: now } };
    }));
    return this.getPlan(planId);
  }

  challenge(studyId: string, planId: string, commandId: string, expectedStudyVersion: number): PublicInstructionPlan {
    const command = studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "challenge_me", payload: { planId } });
    this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const plan = context.sqlite.prepare("SELECT current_step_id FROM instruction_plans WHERE id = ? AND study_id = ? AND status = 'active'").get(planId, studyId) as { current_step_id: string } | undefined;
      if (!plan) throw new IntakeNotFoundError("instruction_plan");
      const challenge = context.sqlite.prepare("SELECT id, sequence, assistance_level FROM instruction_steps WHERE plan_id = ? AND kind = 'independent_practice' ORDER BY sequence LIMIT 1").get(planId) as { id: string; sequence: number; assistance_level: AssistanceLevel } | undefined;
      if (!challenge) throw new IntakeConflictError("No fresh challenge is available in this route.");
      context.sqlite.prepare("UPDATE instruction_steps SET status = 'skipped', updated_at = ? WHERE plan_id = ? AND sequence < ? AND status IN ('ready', 'locked')").run(now, planId, challenge.sequence);
      context.sqlite.prepare("UPDATE instruction_steps SET status = 'ready', updated_at = ? WHERE id = ?").run(now, challenge.id);
      context.sqlite.prepare("UPDATE instruction_plans SET current_step_id = ?, updated_at = ? WHERE id = ?").run(challenge.id, now, planId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId: challenge.id, status: "ready", assistanceLevel: challenge.assistance_level }, occurredAt: now } };
    });
    return this.getPlan(planId);
  }

  async revealSourceSolution(studyId: string, planId: string, stepId: string, commandId: string, expectedStudyVersion: number, confirmationNonce?: string, signal = new AbortController().signal): Promise<{ plan: PublicInstructionPlan; solution: string }> {
    const existing = this.sourceHelpForCommand(commandId);
    if (existing) return { plan: this.getPlan(planId), solution: existing.solution };
    const row = this.requireActionableStep(this.sqlite, studyId, planId, stepId);
    const task = row.task_json ? publicInstructionTaskSchema.parse(JSON.parse(row.task_json)) : null;
    if (!task?.sourceQuestion) throw new IntakeConflictError("Only the original source step has a solution reveal boundary.");
    const plan = this.sqlite.prepare("SELECT source_revision_id FROM instruction_plans WHERE id = ?").get(planId) as { source_revision_id: string };
    const objective = this.objective(row.objective_id);
    const sourceQuestion = this.sourceQuestion(plan.source_revision_id);
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute<SourceSolutionProposal>({ studyId, sourceVersion: expectedStudyVersion, operationKey: `source-solution:${stepId}:${commandId}:${configuration.catalogRevision}`, operationKind: "source_solution", effectiveConfig: configuration, credentialFingerprint: key ? credentialFingerprint(key) : null, confirmationNonce: confirmationNonce ?? null, input: { studyId, planId, objective, taskId: stepId, sourceQuestion, explicitlyRequested: true } }, signal);
    const proposal = sourceSolutionProposalSchema.parse(execution.output);
    if (!preflightSourceSolution({ proposal, explicitlyRequested: true }).valid) this.rejectGeneratedResult(execution.jobId);
    this.coordinator.commit(execution.jobId, expectedStudyVersion, () => this.commands.execute(studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "reveal_source_solution", payload: { planId, stepId, explicitlyRequested: true } }), (context) => {
      const now = this.clock.now().toISOString();
      this.requireActionableStep(context.sqlite, studyId, planId, stepId);
      this.artifacts.appendSourceHelp({ artifactId: this.ids.next(), studyId, objectiveId: objective.id, ownerEntityId: stepId, jobId: execution.jobId, commandId, provenance: this.artifacts.provenance(execution.jobId, expectedStudyVersion, now), taskId: stepId, proposal });
      context.sqlite.prepare("UPDATE instruction_steps SET solution_exposed = true, assistance_level = 'solution_exposed', max_assistance_level = 'solution_exposed', last_feedback = 'The source solution was explicitly generated and revealed. Later source work is contaminated and cannot be decisive evidence.', updated_at = ? WHERE id = ?").run(now, stepId);
      context.sqlite.prepare("UPDATE instruction_plans SET source_solution_requested = true, updated_at = ? WHERE id = ?").run(now, planId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId, status: "ready", assistanceLevel: "solution_exposed" }, occurredAt: now } };
    }));
    return { plan: this.getPlan(planId), solution: proposal.solution };
  }

  pause(studyId: string, planId: string, commandId: string, expectedStudyVersion: number, reason: "pause" | "enough_for_now"): PublicInstructionPlan {
    const command = studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: reason === "pause" ? "pause_study" : "enough_for_now", payload: reason === "pause" ? {} : { planId } });
    this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const plan = context.sqlite.prepare("SELECT current_step_id FROM instruction_plans WHERE id = ? AND study_id = ? AND status = 'active'").get(planId, studyId) as { current_step_id: string } | undefined;
      if (!plan) throw new IntakeNotFoundError("instruction_plan");
      context.sqlite.prepare("UPDATE instruction_steps SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'ready'").run(now, plan.current_step_id);
      context.sqlite.prepare("UPDATE instruction_plans SET status = ?, updated_at = ? WHERE id = ?").run(reason === "pause" ? "paused" : "enough_for_now", now, planId);
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'paused' WHERE id = ?").run(studyId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_plan_paused", payload: { planId, reason }, occurredAt: now } };
    });
    return this.getPlan(planId);
  }

  resume(studyId: string, planId: string, commandId: string, expectedStudyVersion: number): PublicInstructionPlan {
    const command = studyCommandSchema.parse({ commandId, studyId, expectedStudyVersion, kind: "resume_study", payload: {} });
    this.commands.execute(command, (context) => {
      const now = this.clock.now().toISOString();
      const plan = context.sqlite.prepare("SELECT current_step_id FROM instruction_plans WHERE id = ? AND study_id = ? AND status IN ('paused', 'enough_for_now')").get(planId, studyId) as { current_step_id: string } | undefined;
      if (!plan) throw new IntakeNotFoundError("instruction_plan");
      const step = context.sqlite.prepare("SELECT assistance_level FROM instruction_steps WHERE id = ?").get(plan.current_step_id) as { assistance_level: AssistanceLevel };
      context.sqlite.prepare("UPDATE instruction_steps SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'paused'").run(now, plan.current_step_id);
      context.sqlite.prepare("UPDATE instruction_plans SET status = 'active', updated_at = ? WHERE id = ?").run(now, planId);
      context.sqlite.prepare("UPDATE studies SET episode_phase = 'teaching' WHERE id = ?").run(studyId);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId: plan.current_step_id, status: "ready", assistanceLevel: step.assistance_level }, occurredAt: now } };
    });
    return this.getPlan(planId);
  }

  getPlan(planId: string): PublicInstructionPlan {
    const plan = this.sqlite.prepare("SELECT ip.*, s.version AS study_version FROM instruction_plans ip JOIN studies s ON s.id = ip.study_id WHERE ip.id = ?").get(planId) as PlanRow | undefined;
    if (!plan) throw new IntakeNotFoundError("instruction_plan");
    const steps = (this.sqlite.prepare("SELECT * FROM instruction_steps WHERE plan_id = ? ORDER BY sequence").all(planId) as StepRow[]).map((row) => {
      const concealed = row.status === "locked" || row.status === "skipped";
      const task = !concealed && row.task_json ? publicInstructionTaskSchema.parse({ ...JSON.parse(row.task_json), solutionRevealed: Boolean(row.solution_exposed) }) : null;
      return publicInstructionStepSchema.parse({ id: row.id, sequence: row.sequence, kind: row.kind, title: row.title, purpose: row.purpose, whyNext: row.why_next, status: row.status, content: concealed ? [] : JSON.parse(row.public_content_json), task, assistanceLevel: row.assistance_level, availableSupport: task ? (task.sourceQuestion ? ["neutral_clarification", "strategy_cue", "worked_step", "solution_reveal"] : ["neutral_clarification", "strategy_cue", "worked_step"]) : [], attemptCount: row.attempt_count, eligibleForIndependentEvidence: Boolean(task) && row.max_assistance_level === "independent" && row.attempt_count === 0 && !row.solution_exposed && row.kind !== "prediction", lastFeedback: concealed ? null : row.last_feedback, differentExamples: concealed ? [] : this.artifacts.listDifferentExamples(row.id), simulation: concealed ? null : this.artifacts.latestSimulation(row.id) });
    });
    return publicInstructionPlanSchema.parse({ id: plan.id, studyId: plan.study_id, studyVersion: plan.study_version, objectiveId: plan.objective_id, route: plan.route, routeBasis: plan.route_basis, title: plan.title, status: plan.status, currentStepId: plan.current_step_id, steps, selectedView: plan.selected_view, sourceSolutionBoundary: { attempted: Boolean(plan.source_attempted), explicitlyRequested: Boolean(plan.source_solution_requested), subsequentWorkIndependent: !plan.source_solution_requested }, learnerStatusClaim: null, updatedAt: plan.updated_at });
  }

  private applyContinue(studyId: string, planId: string, stepId: string, input: Extract<InstructionActionRequest, { kind: "continue" }>): void {
    this.commands.execute(studyCommandSchema.parse({ commandId: input.commandId, studyId, expectedStudyVersion: input.expectedStudyVersion, kind: "complete_instruction_step", payload: { planId, stepId } }), (context) => {
      const now = this.clock.now().toISOString();
      const row = this.requireActionableStep(context.sqlite, studyId, planId, stepId);
      advance(context.sqlite, planId, stepId, now, row.max_assistance_level);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "instruction_step_updated", payload: { planId, stepId, status: "complete", assistanceLevel: row.assistance_level as AssistanceLevel }, occurredAt: now } };
    });
  }

  private requireActionableStep(sqlite: Database.Database, studyId: string, planId: string, stepId: string): ActionRow {
    const row = sqlite.prepare("SELECT istep.*, ip.study_id, ip.objective_id, ip.episode_id, ip.current_step_id, ip.status AS plan_status FROM instruction_steps istep JOIN instruction_plans ip ON ip.id = istep.plan_id WHERE istep.id = ? AND ip.id = ? AND ip.study_id = ? AND ip.superseded_at IS NULL").get(stepId, planId, studyId) as ActionRow | undefined;
    if (!row) throw new IntakeNotFoundError("instruction_step");
    if (row.plan_status !== "active" || row.current_step_id !== stepId || row.status !== "ready") throw new IntakeConflictError("Only the current ready step can be changed.");
    return row;
  }

  private startRow(studyId: string, diagnosticId: string): StartRow {
    const row = this.sqlite.prepare("SELECT ds.*, o.contract_json, sr.selected_question FROM diagnostic_sessions ds JOIN objectives o ON o.id = ds.target_objective_id JOIN source_revisions sr ON sr.id = ds.source_revision_id WHERE ds.id = ? AND ds.study_id = ? AND o.superseded_at IS NULL").get(diagnosticId, studyId) as StartRow | undefined;
    if (!row) throw new IntakeNotFoundError("diagnostic");
    return row;
  }
  private objective(id: string): ObjectiveContract { const row = this.sqlite.prepare("SELECT contract_json FROM objectives WHERE id = ? AND superseded_at IS NULL").get(id) as { contract_json: string } | undefined; if (!row) throw new IntakeNotFoundError("objective"); return objectiveContractSchema.parse(JSON.parse(row.contract_json)); }
  private sourceQuestion(id: string): string { const row = this.sqlite.prepare("SELECT selected_question FROM source_revisions WHERE id = ?").get(id) as { selected_question: string | null } | undefined; if (!row?.selected_question) throw new IntakeConflictError("The confirmed source question is unavailable."); return row.selected_question; }
  private commandExists(commandId: string): boolean { return Boolean(this.sqlite.prepare("SELECT 1 FROM domain_events WHERE command_id = ?").get(commandId)); }
  private feedbackForCommand(commandId: string): InstructionFeedback | null { const row = this.sqlite.prepare("SELECT public_content_json FROM generated_artifacts WHERE command_id = ? AND artifact_kind = 'generated_feedback' ORDER BY created_at DESC LIMIT 1").get(commandId) as { public_content_json: string } | undefined; return row ? instructionFeedbackSchema.parse(JSON.parse(row.public_content_json).feedback) : null; }
  private sourceHelpForCommand(commandId: string): SourceSolutionProposal | null { const row = this.sqlite.prepare("SELECT content_json, public_content_json FROM generated_artifacts WHERE command_id = ? AND artifact_kind = 'source_help' ORDER BY created_at DESC LIMIT 1").get(commandId) as { content_json: string; public_content_json: string } | undefined; if (!row) return null; sourceHelpArtifactSchema.parse(JSON.parse(row.public_content_json)); return sourceSolutionProposalSchema.parse(JSON.parse(row.content_json)); }
  private rejectGeneratedResult(jobId: string): never { this.coordinator.rejectResult(jobId); throw new ProviderGatewayError("provider_schema_invalid"); }
}

function advance(sqlite: Database.Database, planId: string, stepId: string, now: string, observedMaximum: string): void {
  const current = sqlite.prepare("SELECT sequence FROM instruction_steps WHERE id = ? AND plan_id = ?").get(stepId, planId) as { sequence: number };
  sqlite.prepare("UPDATE instruction_steps SET status = 'complete', updated_at = ? WHERE id = ?").run(now, stepId);
  const next = sqlite.prepare("SELECT id, task_json FROM instruction_steps WHERE plan_id = ? AND sequence > ? AND status = 'locked' ORDER BY sequence LIMIT 1").get(planId, current.sequence) as { id: string; task_json: string | null } | undefined;
  if (next) {
    const initial = next.task_json ? fadedSupport(observedMaximum) : "independent";
    sqlite.prepare("UPDATE instruction_steps SET status = 'ready', assistance_level = ?, max_assistance_level = ?, updated_at = ? WHERE id = ?").run(initial, initial, now, next.id);
    sqlite.prepare("UPDATE instruction_plans SET current_step_id = ?, updated_at = ? WHERE id = ?").run(next.id, now, planId);
  } else {
    const plan = sqlite.prepare("SELECT study_id, episode_id FROM instruction_plans WHERE id = ?").get(planId) as { study_id: string; episode_id: string };
    sqlite.prepare("UPDATE instruction_plans SET status = 'complete', current_step_id = NULL, updated_at = ? WHERE id = ?").run(now, planId);
    sqlite.prepare("UPDATE episodes SET completed_at = ? WHERE id = ?").run(now, plan.episode_id);
    sqlite.prepare("UPDATE studies SET episode_phase = 'checking' WHERE id = ?").run(plan.study_id);
  }
}
function fadedSupport(level: string): AssistanceLevel { return level === "worked_step" || level === "solution_exposed" ? "strategy_hint" : level === "strategy_hint" ? "prompt_only" : "independent"; }
function feedbackText(feedback: InstructionFeedback): string { return [feedback.preserved, feedback.exactMismatch, feedback.smallestUsefulCue, feedback.revisionInvitation].filter(Boolean).join(" "); }
function supportText(level: string): string { return level === "prompt_only" ? "Neutral clarification: identify what is known, sought, and connecting them." : level === "strategy_hint" ? "Strategy cue: name the invariant or governing relationship before choosing an operation." : level === "worked_step" ? "Worked step: write the relationship with known quantities, then perform one justified transformation." : "Support reduced for this attempt; the maximum assistance already used remains in provenance."; }
function productKind(kind: string): "calculation" | "prediction" | "graph" | "comparison" | "claim_evidence_reasoning" | "annotated_model" | "explanation" { if (kind === "prediction") return "prediction"; if (kind === "claim_evidence_reasoning") return "claim_evidence_reasoning"; if (kind === "contrasting_cases" || kind === "error_hypothesis_check") return "comparison"; if (kind === "annotated_representation") return "annotated_model"; if (["investigation"].includes(kind)) return "graph"; if (["self_explanation"].includes(kind)) return "explanation"; return "calculation"; }
function publicProductRequirements(kind: string, inputMode: "plain_text" | "math_text"): string[] { if (kind === "prediction") return ["State a direction or outcome", "Give a reason"]; if (kind === "investigation") return ["Name the variables", "State units and controls"]; if (kind === "claim_evidence_reasoning") return ["State a claim", "Use evidence", "Connect the evidence to the claim"]; if (kind === "self_explanation") return ["State the governing reason", "Name a boundary or condition"]; return inputMode === "math_text" ? ["Show the relationship used", "Keep units or checks visible when relevant"] : ["Give a complete response", "Explain the reasoning"]; }

type StartRow = { status: string; route: "transfer_challenge" | "target_instruction" | "prerequisite_check" | "uncertain" | null; target_objective_id: string; source_revision_id: string; contract_json: string; selected_question: string | null; why_this_path: string };
type PlanRow = { id: string; study_id: string; study_version: number; objective_id: string; route: string; route_basis: string; title: string; status: string; current_step_id: string | null; selected_view: string; source_attempted: number; source_solution_requested: number; updated_at: string };
type StepRow = { id: string; sequence: number; kind: string; title: string; purpose: string; why_next: string; status: string; public_content_json: string; task_json: string | null; assistance_level: string; max_assistance_level: string; attempt_count: number; last_feedback: string | null; solution_exposed: number };
type ActionRow = StepRow & { study_id: string; objective_id: string; episode_id: string; current_step_id: string; plan_status: string };
