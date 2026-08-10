import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import type { CoachOwner } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import type { OpenAIGateway, ProviderDispatchHooks, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";
import { FixtureBackedOpenAIGateway, FixtureIntakeAnalyzer } from "../intake/fixture-provider.js";
import { IntakeService } from "../intake/intake-service.js";
import { InstructionService } from "../instruction/instruction-service.js";
import { AssessmentService } from "../assessment/assessment-service.js";
import { ConfiguredCriterionEvaluator } from "../assessment/criterion-evaluator.js";
import { ConfiguredAssessmentItemGenerator } from "../assessment/item-generator.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderAuthorizationRequiredError } from "../provider/operation-coordinator.js";
import { UnknownProviderOutcomeError } from "../provider/provider-errors.js";
import { CoachService } from "./coach-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("contextual coaching", () => {
  it("builds an exact allowlisted context and leaves evidence and objective state untouched", async () => {
    const fixture = await coachingFixture();
    const current = fixture.plan.steps.find((step) => step.id === fixture.plan.currentStepId)!;
    const locked = fixture.sqlite.prepare("SELECT id FROM instruction_steps WHERE plan_id = ? AND status = 'locked' AND task_json IS NOT NULL ORDER BY sequence LIMIT 1").get(fixture.plan.id) as { id: string };
    fixture.sqlite.prepare("UPDATE instruction_steps SET public_content_json = ? WHERE id = ?").run(JSON.stringify([{ kind: "paragraph", text: "FUTURE_TASK_CANARY" }]), locked.id);
    fixture.sqlite.prepare("UPDATE instruction_task_secrets SET answer_key_json = ? WHERE step_id = ?").run(JSON.stringify({ answer: "PRIVATE_RUBRIC_CANARY" }), locked.id);
    const objectiveBefore = fixture.sqlite.prepare("SELECT evidence_state, retention_stage FROM objectives WHERE id = ?").get(fixture.plan.objectiveId);

    const result = await fixture.coaching.request(fixture.studyId, requestFor(fixture.plan.studyVersion, fixture.plan.objectiveId, ownerForInstruction(current), "Why does this visible idea matter?"));
    const dispatch = fixture.gateway.dispatches.filter((candidate) => candidate.operationKind === "contextual_coaching").at(-1)!;
    expect(Object.keys(dispatch.payload as Record<string, unknown>).sort()).toEqual(["assistanceHistory", "learnerQuestion", "node", "objective"]);
    expect(Object.keys((dispatch.payload as { node: Record<string, unknown> }).node).sort()).toEqual(["alreadyVisibleContent", "currentSubmittedResponse", "owner", "purpose", "title"]);
    expect(JSON.stringify(dispatch.payload)).not.toMatch(/FUTURE_TASK_CANARY|PRIVATE_RUBRIC_CANARY|answerKey|solutionText|reasoning|localPath|sha256|providerFileId/i);
    expect(result.exchange).toMatchObject({ evidenceEligible: false, assistanceLevel: "independent", exposure: { strategyExposed: false, workedStepExposed: false, solutionExposed: false } });
    expect(fixture.sqlite.prepare("SELECT evidence_state, retention_stage FROM objectives WHERE id = ?").get(fixture.plan.objectiveId)).toEqual(objectiveBefore);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM evidence_records WHERE study_id = ?").get(fixture.studyId) as { count: number }).count).toBe(0);
    expect(JSON.stringify(fixture.coaching.listPublic(fixture.studyId))).not.toMatch(/private_context|provider_output|FUTURE_TASK_CANARY|PRIVATE_RUBRIC_CANARY/i);
    fixture.sqlite.close();
  });

  it("keeps assistance and exposure monotonic across retries and service reload", async () => {
    const fixture = await coachingFixture();
    let plan = fixture.plan;
    for (let index = 0; index < 3; index += 1) {
      const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
      plan = (await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion })).plan;
    }
    const task = plan.steps.find((step) => step.id === plan.currentStepId)!;
    for (let index = 0; index < 3; index += 1) plan = fixture.instructions.adjustSupport(fixture.studyId, plan.id, task.id, randomUUID(), plan.studyVersion, "more");
    const owner = ownerForInstruction(plan.steps.find((step) => step.id === task.id)!);
    const commandId = randomUUID();
    const firstRequest = requestFor(plan.studyVersion, plan.objectiveId, owner, "Can you restate what is visible?");
    firstRequest.commandId = commandId;
    const first = await fixture.coaching.request(fixture.studyId, firstRequest);
    expect(first.exchange).toMatchObject({ assistanceLevel: "worked_step", exposure: { strategyExposed: true, workedStepExposed: true, solutionExposed: false }, suggestedNextAction: "fresh_task" });
    const replay = await fixture.coaching.request(fixture.studyId, firstRequest);
    expect(replay.exchange.id).toBe(first.exchange.id);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM coach_exchanges WHERE study_id = ?").get(fixture.studyId) as { count: number }).count).toBe(1);

    const solution = await fixture.coaching.request(fixture.studyId, requestFor(first.studyVersion, plan.objectiveId, owner, "Give me the complete solution and do it for me."));
    expect(solution.exchange).toMatchObject({ assistanceLevel: "solution_exposed", exposure: { strategyExposed: true, workedStepExposed: true, solutionExposed: true }, suggestedNextAction: "fresh_task" });
    const reloaded = new CoachService(fixture.sqlite, fixture.ids, fixture.clock, fixture.configuration, fixture.coordinator);
    const afterReload = await reloaded.request(fixture.studyId, requestFor(solution.studyVersion, plan.objectiveId, owner, "Only restate the visible prompt."));
    expect(afterReload.exchange).toMatchObject({ assistanceLevel: "solution_exposed", exposure: { strategyExposed: true, workedStepExposed: true, solutionExposed: true }, suggestedNextAction: "fresh_task" });
    expect(fixture.sqlite.prepare("SELECT max_assistance_level, solution_exposed FROM instruction_steps WHERE id = ?").get(task.id)).toEqual({ max_assistance_level: "solution_exposed", solution_exposed: 1 });
    fixture.sqlite.close();
  });

  it("rejects changed ownership and stale provider results without a partial exchange or exposure write", async () => {
    const mismatch = await coachingFixture();
    const current = mismatch.plan.steps.find((step) => step.id === mismatch.plan.currentStepId)!;
    const wrongOwner = { ...ownerForInstruction(current), visibleNodeId: "instruction:not-current" };
    await expect(mismatch.coaching.request(mismatch.studyId, requestFor(mismatch.plan.studyVersion, mismatch.plan.objectiveId, wrongOwner, "Help with this node."))).rejects.toMatchObject({ code: "conflict" });
    expect(mismatch.gateway.dispatches.filter((candidate) => candidate.operationKind === "contextual_coaching")).toHaveLength(0);
    mismatch.sqlite.close();

    const stale = await coachingFixture("stale");
    const staleCurrent = stale.plan.steps.find((step) => step.id === stale.plan.currentStepId)!;
    await expect(stale.coaching.request(stale.studyId, requestFor(stale.plan.studyVersion, stale.plan.objectiveId, ownerForInstruction(staleCurrent), "Help with this node."))).rejects.toMatchObject({ code: "stale_provider_result" });
    expect((stale.sqlite.prepare("SELECT count(*) AS count FROM coach_exchanges WHERE study_id = ?").get(stale.studyId) as { count: number }).count).toBe(0);
    expect((stale.sqlite.prepare("SELECT count(*) AS count FROM coach_exposure_ledger WHERE study_id = ?").get(stale.studyId) as { count: number }).count).toBe(0);
    expect(stale.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'contextual_coaching'").get()).toEqual({ status: "superseded" });
    stale.sqlite.close();
  });

  it("rejects a formerly visible instruction decision after the assessment becomes current", async () => {
    const fixture = await coachingFixture();
    fixture.sqlite.prepare("UPDATE instruction_steps SET status = 'complete' WHERE plan_id = ?").run(fixture.plan.id);
    fixture.sqlite.prepare("UPDATE instruction_plans SET status = 'complete', current_step_id = NULL WHERE id = ?").run(fixture.plan.id);
    const session = await fixture.assessment.start(fixture.studyId, fixture.plan.id, { commandId: randomUUID(), expectedStudyVersion: fixture.plan.studyVersion }, new AbortController().signal);
    const oldDecision: CoachOwner = { visibleNodeId: `plan:${fixture.plan.id}:complete`, canonicalEntityId: fixture.plan.id, kind: "decision", taskId: null, taskVersion: null };

    await expect(fixture.coaching.request(fixture.studyId, requestFor(session.studyVersion, fixture.plan.objectiveId, oldDecision, "Explain the earlier decision."))).rejects.toMatchObject({ code: "conflict" });
    expect(fixture.gateway.dispatches.filter((candidate) => candidate.operationKind === "contextual_coaching")).toHaveLength(0);
    fixture.sqlite.close();
  });

  it("uses exact Pro confirmation and keeps rejected, unknown, and canceled outcomes noncanonical", async () => {
    const pro = await coachingFixture();
    const baseline = pro.configuration.get();
    pro.configuration.set({ provider: baseline.provider, model: baseline.model, effort: baseline.effort, mode: "pro" });
    const current = pro.plan.steps.find((step) => step.id === pro.plan.currentStepId)!;
    const request = requestFor(pro.plan.studyVersion, pro.plan.objectiveId, ownerForInstruction(current), "Why is this visible step useful?");
    let challenge: ProviderAuthorizationRequiredError | null = null;
    try { await pro.coaching.request(pro.studyId, request); } catch (error) { if (error instanceof ProviderAuthorizationRequiredError) challenge = error; else throw error; }
    expect(challenge?.challenge).toMatchObject({ operationKind: "contextual_coaching", model: baseline.model, effort: baseline.effort, mode: "pro" });
    const confirmed = await pro.coaching.request(pro.studyId, { ...request, proConfirmationNonce: challenge!.challenge.nonce });
    expect(confirmed.exchange.providerJobId).toBe(challenge!.challenge.jobId);
    pro.sqlite.close();

    for (const mode of ["invalid_claim", "unknown", "abort"] as const) {
      const fixture = await coachingFixture(mode);
      const active = fixture.plan.steps.find((step) => step.id === fixture.plan.currentStepId)!;
      const controller = new AbortController();
      const pending = fixture.coaching.request(fixture.studyId, requestFor(fixture.plan.studyVersion, fixture.plan.objectiveId, ownerForInstruction(active), "Explain this node."), controller.signal);
      if (mode === "abort") { await fixture.gateway.waitForCoachDispatch(); controller.abort(); }
      if (mode === "unknown") await expect(pending).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
      else await expect(pending).rejects.toBeTruthy();
      expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM coach_exchanges WHERE study_id = ?").get(fixture.studyId) as { count: number }).count).toBe(0);
      expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM coach_exposure_ledger WHERE study_id = ?").get(fixture.studyId) as { count: number }).count).toBe(0);
      const expectedStatus = mode === "invalid_claim" ? "failed" : mode === "unknown" ? "unknown_outcome" : "canceled";
      expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'contextual_coaching'").get()).toEqual({ status: expectedStatus });
      fixture.sqlite.close();
    }
  });
});

type GatewayMode = "fixture" | "invalid_claim" | "stale" | "unknown" | "abort";

class CoachTestGateway implements OpenAIGateway {
  readonly dispatches: ProviderOperationRequest[] = [];
  private readonly fixture = new FixtureBackedOpenAIGateway();
  private coachStarted: (() => void) | null = null;
  private coachDispatch = new Promise<void>((resolve) => { this.coachStarted = resolve; });

  constructor(private readonly sqlite: Database.Database, private readonly mode: GatewayMode) {}

  async dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    this.dispatches.push(request);
    if (request.operationKind !== "contextual_coaching") return this.fixture.dispatch(request, signal, hooks);
    this.coachStarted?.();
    if (this.mode === "abort") return new Promise((_resolve, reject) => {
      const abort = () => reject(new DOMException("Cancelled", "AbortError"));
      if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
    });
    if (this.mode === "unknown") { hooks?.onInferenceBoundary?.(); throw new UnknownProviderOutcomeError(); }
    const result = await this.fixture.dispatch(request, signal, hooks);
    if (this.mode === "stale") this.sqlite.prepare("UPDATE studies SET version = version + 1 WHERE id = ?").run(request.studyId);
    if (this.mode === "invalid_claim") return { ...result, output: { ...(result.output as object), focusedAnswer: "You have mastered this objective permanently." } };
    return result;
  }

  waitForCoachDispatch(): Promise<void> { return this.coachDispatch; }
  deleteFile(providerFileId: string) { return this.fixture.deleteFile(providerFileId); }
}

async function coachingFixture(mode: GatewayMode = "fixture") {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const ids = new DeterministicIdGenerator();
  const clock = new FakeClock();
  const gateway = new CoachTestGateway(sqlite, mode);
  const coordinator = createTestProviderCoordinator(sqlite, gateway, { ids, clock });
  const configuration = new ProcessModelConfigurationStore();
  const intake = new IntakeService(sqlite, new FixtureIntakeAnalyzer(gateway), ids, clock, coordinator);
  const instructions = new InstructionService(sqlite, ids, clock, configuration, coordinator);
  const assessment = new AssessmentService(sqlite, ids, clock, new ConfiguredCriterionEvaluator(configuration, coordinator), new ConfiguredAssessmentItemGenerator(configuration, coordinator), coordinator);
  const coaching = new CoachService(sqlite, ids, clock, configuration, coordinator);
  const study = intake.createStudy();
  const source = await intake.submitSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "text", text: "Solve 2x + 5 = 17 and explain each operation.", attachmentRef: null, sourceAttempt: null, crop: null });
  const analysis = source.sourceRevision.analysis!;
  const confirmed = await intake.confirmSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: source.sourceRevision.id, confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question, learnerGoal: "I want to justify equivalent operations.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null });
  const routed = await intake.answerDiagnostic(study.studyId, confirmed.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "skip", response: null });
  const plan = await instructions.start(study.studyId, confirmed.diagnostic.id, randomUUID(), routed.studyVersion);
  return { sqlite, ids, clock, gateway, coordinator, configuration, instructions, assessment, coaching, studyId: study.studyId, plan };
}

function ownerForInstruction(step: { id: string; task: unknown; attemptCount: number }): CoachOwner {
  return { visibleNodeId: `instruction:${step.id}`, canonicalEntityId: step.id, kind: "instruction_step", taskId: step.task ? step.id : null, taskVersion: step.task ? step.attemptCount + 1 : null };
}

function requestFor(expectedStudyVersion: number, objectiveId: string, owner: CoachOwner, learnerQuestion: string) {
  return { commandId: randomUUID(), expectedStudyVersion, objectiveId, owner, learnerQuestion, proConfirmationNonce: null };
}
