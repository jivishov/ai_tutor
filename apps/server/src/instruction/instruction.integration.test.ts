import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDatabase } from "../db.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { FixtureBackedOpenAIGateway, FixtureIntakeAnalyzer } from "../intake/fixture-provider.js";
import { IntakeService } from "../intake/intake-service.js";
import { StaleStudyVersionError } from "../domain/repository.js";
import { InstructionService } from "./instruction-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import type { OpenAIGateway, ProviderDispatchHooks, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("fixture instructional spine", () => {
  it("persists progressive support and contaminates a supported practice attempt", async () => {
    const fixture = await instructionFixture();
    let plan = fixture.plan;
    let version = plan.studyVersion;
    for (let index = 0; index < 3; index += 1) {
      const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
      const result = await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: version });
      plan = result.plan; version = plan.studyVersion;
    }
    const guided = plan.steps.find((step) => step.id === plan.currentStepId)!;
    plan = fixture.instructions.adjustSupport(fixture.studyId, plan.id, guided.id, randomUUID(), version, "more"); version = plan.studyVersion;
    plan = fixture.instructions.adjustSupport(fixture.studyId, plan.id, guided.id, randomUUID(), version, "more"); version = plan.studyVersion;
    expect(plan.steps.find((step) => step.id === guided.id)?.assistanceLevel).toBe("strategy_hint");
    plan = fixture.instructions.adjustSupport(fixture.studyId, plan.id, guided.id, randomUUID(), version, "less"); version = plan.studyVersion;
    plan = fixture.instructions.adjustSupport(fixture.studyId, plan.id, guided.id, randomUUID(), version, "less"); version = plan.studyVersion;
    expect(plan.steps.find((step) => step.id === guided.id)).toMatchObject({ assistanceLevel: "independent", eligibleForIndependentEvidence: false });
    const response = await fixture.instructions.act(fixture.studyId, plan.id, guided.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: version, response: "Subtract three from both sides because applying the same operation preserves equality." });
    expect(response.feedback).toMatchObject({ practiceResult: "ready_to_continue", eligibleForIndependentEvidence: false, learnerStatusClaim: null });
    const attempt = fixture.sqlite.prepare("SELECT assistance_level, solution_previously_exposed FROM attempts WHERE task_id = ?").get(guided.id) as { assistance_level: string; solution_previously_exposed: number };
    expect(attempt).toMatchObject({ assistance_level: "strategy_hint", solution_previously_exposed: 0 });
    fixture.sqlite.close();
  });

  it("does not relabel a revised response to the same task as fresh independent evidence", async () => {
    const fixture = await instructionFixture();
    let plan = fixture.plan;
    for (let index = 0; index < 3; index += 1) {
      const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
      plan = (await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion })).plan;
    }
    const guided = plan.steps.find((step) => step.id === plan.currentStepId)!;
    const first = await fixture.instructions.act(fixture.studyId, plan.id, guided.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion, response: "Too short" });
    expect(first.feedback).toMatchObject({ practiceResult: "unscorable", eligibleForIndependentEvidence: false });
    const revised = await fixture.instructions.act(fixture.studyId, plan.id, guided.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: first.plan.studyVersion, response: "Subtract three from both sides because applying the same operation preserves equality." });
    expect(revised.feedback).toMatchObject({ practiceResult: "ready_to_continue", eligibleForIndependentEvidence: false });
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM attempts WHERE task_id = ?").get(guided.id) as { count: number }).count).toBe(2);
    fixture.sqlite.close();
  });

  it("supports Different example, Pause, Resume, and Challenge me atomically", async () => {
    const fixture = await instructionFixture();
    let plan = await fixture.instructions.differentExample(fixture.studyId, fixture.plan.id, randomUUID(), fixture.plan.studyVersion);
    plan = await fixture.instructions.differentExample(fixture.studyId, fixture.plan.id, randomUUID(), plan.studyVersion);
    const storedVersions = fixture.sqlite.prepare("SELECT artifact_version, public_content_json FROM generated_artifacts WHERE artifact_kind = 'different_example' ORDER BY artifact_version").all() as Array<{ artifact_version: number; public_content_json: string }>;
    expect(storedVersions.map((row) => row.artifact_version)).toEqual([1, 2]);
    expect(storedVersions.map((row) => JSON.parse(row.public_content_json).title)).toEqual(["Analogous equality example 1", "Analogous equality example 2"]);
    expect(plan.steps.find((step) => step.kind === "worked_example")).toMatchObject({ status: "locked", content: [], task: null });
    for (let index = 0; index < 2; index += 1) {
      const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
      plan = (await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion })).plan;
    }
    expect(JSON.stringify(plan.steps.find((step) => step.kind === "worked_example")?.differentExamples)).toContain("7m");
    plan = fixture.instructions.pause(fixture.studyId, plan.id, randomUUID(), plan.studyVersion, "pause");
    expect(plan.status).toBe("paused");
    expect(plan.steps.find((step) => step.id === plan.currentStepId)?.status).toBe("paused");
    plan = fixture.instructions.resume(fixture.studyId, plan.id, randomUUID(), plan.studyVersion);
    expect(plan.status).toBe("active");
    plan = fixture.instructions.challenge(fixture.studyId, plan.id, randomUUID(), plan.studyVersion);
    expect(plan.steps.find((step) => step.id === plan.currentStepId)?.kind).toBe("independent_practice");
    expect(plan.steps.filter((step) => step.sequence <= 2).every((step) => step.status === "complete")).toBe(true);
    expect(plan.steps.filter((step) => step.sequence > 2 && step.sequence < 6).every((step) => step.status === "skipped")).toBe(true);
    fixture.sqlite.close();
  });

  it("keeps the source solution private until explicit reveal and marks later work non-independent", async () => {
    const fixture = await instructionFixture();
    let plan = fixture.instructions.challenge(fixture.studyId, fixture.plan.id, randomUUID(), fixture.plan.studyVersion);
    for (const response of [
      "I get 4 and check it in the original relation because the substitution must preserve equality.",
      "The same reversible operation keeps both expressions equal because they represent one value.",
      "The move is valid because we subtract the same quantity from both sides."
    ]) {
      const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
      const result = await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion, response });
      expect(result.feedback?.practiceResult).toBe("ready_to_continue");
      plan = result.plan;
    }
    const source = plan.steps.find((step) => step.id === plan.currentStepId)!;
    expect(source.kind).toBe("transfer_destination");
    expect(JSON.stringify(plan)).not.toContain("x = 6");
    const revealed = await fixture.instructions.revealSourceSolution(fixture.studyId, plan.id, source.id, randomUUID(), plan.studyVersion);
    expect(revealed.solution).toContain("explicitly requested source question");
    expect(revealed.plan.sourceSolutionBoundary).toMatchObject({ explicitlyRequested: true, subsequentWorkIndependent: false });
    const sourceArtifact = fixture.sqlite.prepare("SELECT content_json, public_content_json FROM generated_artifacts WHERE artifact_kind = 'source_help'").get() as { content_json: string; public_content_json: string };
    expect(JSON.parse(sourceArtifact.content_json).solution).toContain("explicitly requested source question");
    expect(JSON.parse(sourceArtifact.public_content_json)).toMatchObject({ solutionAvailable: true, explicitlyRequested: true, contaminated: true });
    expect(JSON.parse(sourceArtifact.public_content_json)).not.toHaveProperty("solution");
    const completed = await fixture.instructions.act(fixture.studyId, plan.id, source.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: revealed.plan.studyVersion, response: "Using the revealed steps, x equals 6 after subtracting and dividing." });
    expect(completed.feedback?.eligibleForIndependentEvidence).toBe(false);
    expect(completed.plan.status).toBe("complete");
    const attempt = fixture.sqlite.prepare("SELECT assistance_level, solution_previously_exposed FROM attempts WHERE task_id = ? ORDER BY submitted_at DESC LIMIT 1").get(source.id) as { assistance_level: string; solution_previously_exposed: number };
    expect(attempt).toMatchObject({ assistance_level: "solution_exposed", solution_previously_exposed: 1 });
    fixture.sqlite.close();
  });

  it("keeps private criteria out of the parent-owned StudentProduct mapper", async () => {
    const fixture = await instructionFixture();
    let plan = fixture.instructions.challenge(fixture.studyId, fixture.plan.id, randomUUID(), fixture.plan.studyVersion);
    const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
    plan = (await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion, response: "I get 4 and check it in the original relation because substitution preserves equality." })).plan;
    const artifact = fixture.sqlite.prepare("SELECT public_content_json FROM generated_artifacts WHERE artifact_kind = 'student_product' AND owner_entity_id = ?").get(current.id) as { public_content_json: string };
    const secret = fixture.sqlite.prepare("SELECT answer_key_json FROM instruction_task_secrets WHERE step_id = ?").get(current.id) as { answer_key_json: string };
    const publicProduct = JSON.parse(artifact.public_content_json).product as { requiredElements: string[] };
    const privateTerms = JSON.parse(secret.answer_key_json).expectedTerms as string[];
    expect(publicProduct.requiredElements).toEqual(["Show the relationship used", "Keep units or checks visible when relevant"]);
    expect(publicProduct.requiredElements).not.toEqual(privateTerms);
    fixture.sqlite.close();
  });

  it("fails a locally invalid generated route without partially creating a plan or artifact", async () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const ids = new DeterministicIdGenerator();
    const clock = new FakeClock();
    const gateway = new InvalidInstructionOrderGateway();
    const coordinator = createTestProviderCoordinator(sqlite, gateway, { ids, clock });
    const configuration = new ProcessModelConfigurationStore();
    const intake = new IntakeService(sqlite, new FixtureIntakeAnalyzer(gateway), ids, clock, coordinator);
    const instructions = new InstructionService(sqlite, ids, clock, configuration, coordinator);
    const study = intake.createStudy();
    const source = await intake.submitSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "text", text: "Solve 2x + 5 = 17 and explain each operation.", attachmentRef: null, sourceAttempt: null, crop: null });
    const analysis = source.sourceRevision.analysis!;
    const confirmed = await intake.confirmSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: source.sourceRevision.id, confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question, learnerGoal: "I want to justify equivalent operations.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null });
    const routed = await intake.answerDiagnostic(study.studyId, confirmed.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "skip", response: null });
    await expect(instructions.start(study.studyId, confirmed.diagnostic.id, randomUUID(), routed.studyVersion)).rejects.toMatchObject({ code: "provider_schema_invalid" });
    expect((sqlite.prepare("SELECT count(*) AS count FROM instruction_plans").get() as { count: number }).count).toBe(0);
    expect((sqlite.prepare("SELECT count(*) AS count FROM generated_artifacts WHERE artifact_kind = 'instruction_episode'").get() as { count: number }).count).toBe(0);
    const failedJob = sqlite.prepare("SELECT status, public_error_json FROM jobs WHERE operation_kind = 'instruction_episode'").get() as { status: string; public_error_json: string };
    expect(failedJob.status).toBe("failed");
    expect(JSON.parse(failedJob.public_error_json)).toEqual({ code: "provider_schema_invalid", message: "The generated result did not meet the app's local requirements." });
    sqlite.close();
  });

  it("commits a canonical source transfer while retaining the raw provider receipt", async () => {
    const gateway = new AppendedSourceInstructionGateway();
    const fixture = await instructionFixture(gateway);
    const rawRow = fixture.sqlite.prepare("SELECT output_json FROM provider_operations WHERE operation_kind = 'instruction_episode'").get() as { output_json: string };
    const rawTask = (JSON.parse(rawRow.output_json) as { steps: Array<{ task: { prompt: string } | null }> }).steps.at(-1)!.task!;
    const storedRow = fixture.sqlite.prepare("SELECT task_json FROM instruction_steps WHERE plan_id = ? ORDER BY sequence DESC LIMIT 1").get(fixture.plan.id) as { task_json: string };
    const storedTask = JSON.parse(storedRow.task_json) as { prompt: string; taskModel: string; sourceQuestion: boolean; solutionAvailable: boolean; solutionRevealed: boolean };

    expect(gateway.instructionDispatches).toBe(1);
    expect(rawTask.prompt).toBe(`${gateway.sourceQuestion} Show every step.`);
    expect(storedTask).toMatchObject({ prompt: gateway.sourceQuestion, taskModel: "transfer", sourceQuestion: true, solutionAvailable: true, solutionRevealed: false });
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM generated_artifacts WHERE artifact_kind = 'instruction_episode'").get() as { count: number }).count).toBe(1);
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'instruction_episode'").get()).toEqual({ status: "succeeded" });
    fixture.sqlite.close();
  });

  it("rejects stale step commits without recording an attempt", async () => {
    const fixture = await instructionFixture();
    const first = fixture.plan.steps.find((step) => step.id === fixture.plan.currentStepId)!;
    const after = (await fixture.instructions.act(fixture.studyId, fixture.plan.id, first.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: fixture.plan.studyVersion })).plan;
    const current = after.steps.find((step) => step.id === after.currentStepId)!;
    await expect(fixture.instructions.act(fixture.studyId, after.id, current.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: fixture.plan.studyVersion })).rejects.toThrow(StaleStudyVersionError);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM attempts WHERE study_id = ?").get(fixture.studyId) as { count: number }).count).toBe(0);
    fixture.sqlite.close();
  });

  it("replays an accepted response command without duplicating its attempt or losing feedback", async () => {
    const fixture = await instructionFixture();
    let plan = fixture.plan;
    for (let index = 0; index < 3; index += 1) {
      const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
      plan = (await fixture.instructions.act(fixture.studyId, plan.id, current.id, { kind: "continue", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion })).plan;
    }
    const guided = plan.steps.find((step) => step.id === plan.currentStepId)!;
    const commandId = randomUUID();
    const request = { kind: "response" as const, commandId, expectedStudyVersion: plan.studyVersion, response: "Subtract three from both sides because applying the same operation preserves equality." };
    const first = await fixture.instructions.act(fixture.studyId, plan.id, guided.id, request);
    const replay = await fixture.instructions.act(fixture.studyId, plan.id, guided.id, request);
    expect(replay.plan.studyVersion).toBe(first.plan.studyVersion);
    expect(replay.feedback).toEqual(first.feedback);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM attempts WHERE task_id = ?").get(guided.id) as { count: number }).count).toBe(1);
    fixture.sqlite.close();
  });
});

async function instructionFixture(gateway: OpenAIGateway = new FixtureBackedOpenAIGateway()) {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const ids = new DeterministicIdGenerator();
  const clock = new FakeClock();
  const coordinator = createTestProviderCoordinator(sqlite, gateway, { ids, clock });
  const configuration = new ProcessModelConfigurationStore();
  const intake = new IntakeService(sqlite, new FixtureIntakeAnalyzer(gateway), ids, clock, coordinator);
  const instructions = new InstructionService(sqlite, ids, clock, configuration, coordinator);
  const study = intake.createStudy();
  const source = await intake.submitSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "text", text: "Solve 2x + 5 = 17 and explain each operation.", attachmentRef: null, sourceAttempt: null, crop: null });
  const analysis = source.sourceRevision.analysis!;
  const confirmed = await intake.confirmSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: source.sourceRevision.id, confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question, learnerGoal: "I want to justify equivalent operations.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null });
  const routed = await intake.answerDiagnostic(study.studyId, confirmed.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "skip", response: null });
  const plan = await instructions.start(study.studyId, confirmed.diagnostic.id, randomUUID(), routed.studyVersion);
  return { sqlite, instructions, studyId: study.studyId, plan };
}

class InvalidInstructionOrderGateway implements OpenAIGateway {
  private readonly fixture = new FixtureBackedOpenAIGateway();
  async dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    const result = await this.fixture.dispatch(request, signal, hooks);
    if (request.operationKind !== "instruction_episode") return result;
    const output = structuredClone(result.output) as { steps: unknown[] };
    [output.steps[1], output.steps[2]] = [output.steps[2]!, output.steps[1]!];
    return { ...result, output };
  }
  deleteFile(providerFileId: string) { return this.fixture.deleteFile(providerFileId); }
}

class AppendedSourceInstructionGateway implements OpenAIGateway {
  private readonly fixture = new FixtureBackedOpenAIGateway();
  instructionDispatches = 0;
  sourceQuestion = "";

  async dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    const result = await this.fixture.dispatch(request, signal, hooks);
    if (request.operationKind !== "instruction_episode") return result;
    this.instructionDispatches += 1;
    this.sourceQuestion = (request.payload as { sourceQuestion: string }).sourceQuestion;
    const output = structuredClone(result.output) as { steps: Array<{ task: { prompt: string } | null }> };
    output.steps.at(-1)!.task!.prompt = `${this.sourceQuestion} Show every step.`;
    return { ...result, output };
  }

  deleteFile(providerFileId: string) { return this.fixture.deleteFile(providerFileId); }
}
