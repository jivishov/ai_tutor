import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import type { IntakeAnalysis } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { AssessmentService } from "../assessment/assessment-service.js";
import { ConfiguredCriterionEvaluator } from "../assessment/criterion-evaluator.js";
import { ConfiguredAssessmentItemGenerator } from "../assessment/item-generator.js";
import { ConfiguredRemediationGenerator } from "../assessment/remediation-generator.js";
import { AttachmentCleanupService, credentialFingerprint } from "../attachments/cleanup-service.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock, FakeOpenAIGateway } from "../infrastructure/fakes.js";
import type { PrivateFileSystem } from "../infrastructure/ports.js";
import { FixtureBackedOpenAIGateway, FixtureIntakeAnalyzer, buildIntakeFixture, type IntakeAnalyzer, type IntakeAnalyzerSnapshot, type IntakeProviderInput } from "../intake/fixture-provider.js";
import { IntakeService } from "../intake/intake-service.js";
import { InstructionService } from "../instruction/instruction-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { StudyLifecycleService } from "./study-lifecycle-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("study lifecycle recovery", () => {
  it("restores the complete canonical study and surfaces an overdue review only when opened", async () => {
    const fixture = createFixture(new FixtureIntakeAnalyzer(new FixtureBackedOpenAIGateway()));
    const completed = await completeImmediateStudy(fixture);
    fixture.sqlite.prepare("INSERT INTO generated_artifacts (id, study_id, objective_id, artifact_kind, schema_version, content_json, created_at) VALUES (?, ?, ?, 'worked_example', 'fixture.v1', '{}', ?)")
      .run(randomUUID(), completed.studyId, completed.assessment.objectiveId, fixture.clock.now().toISOString());
    fixture.sqlite.prepare("INSERT INTO presentation_preferences (study_id, schema_version, presentation_revision, selected_route, selected_projection, reduced_motion, updated_at) VALUES (?, 'presentation-preference.v1', 1, 'flow', 'outline', 0, ?)")
      .run(completed.studyId, fixture.clock.now().toISOString());

    expect(fixture.lifecycle.history()[0]).toMatchObject({ status: "session_goals_demonstrated", dueReview: null, cleanup: { localData: "present", providerCleanup: "not_needed" } });
    fixture.clock.advance(3 * 24 * 60 * 60 * 1_000);
    const restarted = createServices(fixture.sqlite, fixture.ids, fixture.clock, new FixtureIntakeAnalyzer(new FixtureBackedOpenAIGateway()), fixture.files, fixture.gateway, () => null);
    const recovery = restarted.lifecycle.recovery(completed.studyId);

    expect(recovery).toMatchObject({
      phase: "assessment",
      sourceRevision: { analysisStatus: "ready" },
      diagnostic: { status: "skipped" },
      instructionPlan: { status: "complete" },
      assessment: { status: "demonstrated_now", reviewNumber: null },
      dueReview: { reviewNumber: 1, overdue: true, statusLabel: "Review overdue" },
      recovery: { sourceRevisionCount: 1, attemptCount: 7, evidenceCount: 3, generatedArtifactCount: 10, unknownProviderOutcomeRequiresAction: false }
    });
    expect(recovery.recovery.jobStatuses).toContain("succeeded");
    expect(recovery).toMatchObject({ presentationPreference: { selectedRoute: "flow", selectedProjection: "outline", reducedMotion: false }, presentationRevision: 1 });
    expect(recovery.recovery.layoutPreferences).toBeNull();
    expect(restarted.lifecycle.history()[0]).toMatchObject({ status: "review_due", statusLabel: "Review due", dueReview: { statusLabel: "Review overdue" } });
    expect(JSON.stringify({ recovery, history: restarted.lifecycle.history() })).not.toMatch(/local_path|sha256|provider_file_id|credential_fingerprint|answer_key|solution_text|private_rubric/i);
    fixture.sqlite.close();
  });

  it("never resurrects an assessment from a superseded source revision", async () => {
    const fixture = createFixture(new FixtureIntakeAnalyzer(new FixtureBackedOpenAIGateway()));
    const completed = await completeImmediateStudy(fixture);
    seedFlowLayout(fixture.sqlite, completed.studyId, fixture.clock.now().toISOString());
    seedAtlasOverviewLayout(fixture.sqlite, completed.studyId, fixture.clock.now().toISOString());
    const revised = await fixture.intake.submitSource(completed.studyId, { commandId: randomUUID(), expectedStudyVersion: completed.assessment.studyVersion, sourceKind: "text", text: "Explain why a second fresh relationship preserves equality.", attachmentRef: null, sourceAttempt: null, crop: null });
    expect(flowLayoutCounts(fixture.sqlite, completed.studyId)).toEqual({ preferences: 0, commands: 0 });
    expect(atlasOverviewLayoutCounts(fixture.sqlite, completed.studyId)).toEqual({ preferences: 0, commands: 0 });
    const recovery = fixture.lifecycle.recovery(completed.studyId);
    expect(recovery).toMatchObject({ phase: "confirmation", sourceRevision: { id: revised.sourceRevision.id }, instructionPlan: null, assessment: null });
    expect(recovery.objectives).toEqual([]);
    expect(fixture.lifecycle.history()[0]).toMatchObject({ title: "New local study", status: "active" });
    const removalCommand = randomUUID();
    await fixture.lifecycle.removeSource(completed.studyId, revised.sourceRevision.id, { commandId: removalCommand, expectedStudyVersion: revised.studyVersion });
    expect(fixture.lifecycle.recovery(completed.studyId)).toMatchObject({ phase: "intake", sourceRevision: null, instructionPlan: null, assessment: null, objectives: [] });
    expect(fixture.lifecycle.history()[0]).toMatchObject({ title: "New local study", status: "active", cleanup: { localData: "removed" } });
    await expect(fixture.lifecycle.removeSource(completed.studyId, revised.sourceRevision.id, { commandId: removalCommand, expectedStudyVersion: revised.studyVersion })).rejects.toMatchObject({ code: "not_found" });
    fixture.sqlite.close();
  });

  it("removes coaching and grounded-resource public/private state during reset", async () => {
    const fixture = createFixture(new FixtureIntakeAnalyzer(new FixtureBackedOpenAIGateway()));
    const completed = await completeImmediateStudy(fixture);
    const objectiveId = completed.assessment.objectiveId!;
    const now = fixture.clock.now().toISOString();
    fixture.sqlite.prepare(`INSERT INTO coach_exchanges (id, study_id, objective_id, owner_entity_id, visible_node_id, owner_kind, task_id, task_version, source_study_version, provider_job_id, schema_version, exchange_version, command_id, learner_question, focused_answer, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, suggested_next_action, private_context_json, provider_output_json, created_at)
      VALUES (?, ?, ?, ?, ?, 'decision', NULL, NULL, ?, ?, 'coach-exchange.v1', 1, ?, 'Why?', 'Bounded answer.', 'independent', 0, 0, 0, 'continue', ?, ?, ?)`)
      .run(randomUUID(), completed.studyId, objectiveId, completed.assessment.id, `assessment:${completed.assessment.id}:decision`, completed.assessment.studyVersion, randomUUID(), randomUUID(), "PRIVATE_COACH_CONTEXT_CANARY", "PRIVATE_COACH_OUTPUT_CANARY", now);
    fixture.sqlite.prepare("INSERT INTO coach_exposure_ledger (id, study_id, objective_id, scope_key, owner_entity_id, task_id, task_version, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'independent', 0, 0, 0, ?)")
      .run(randomUUID(), completed.studyId, objectiveId, `owner:${completed.assessment.id}`, completed.assessment.id, now);
    const explorationId = randomUUID();
    fixture.sqlite.prepare("INSERT INTO resource_explorations (id, study_id, objective_id, command_id, source_study_version, status, normalized_topic, result_count, is_complete, public_message, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'complete', 'private-reset-resource-topic', 1, 1, 'Grounded resources are ready.', ?, ?)")
      .run(explorationId, completed.studyId, objectiveId, randomUUID(), completed.assessment.studyVersion, now, now);
    fixture.sqlite.prepare("INSERT INTO resources (id, study_id, objective_id, exploration_id, normalized_url, title, source_label, citation_id, availability, recommendation_basis, role, position, resource_kind, description, metadata_json, created_at) VALUES (?, ?, ?, ?, 'https://example.edu/reset-resource', 'Reset resource', 'example.edu', ?, 'unknown', 'Private reset resource basis.', 'recommendation', 0, 'reference', 'Private candidate metadata.', ?, ?)")
      .run(randomUUID(), completed.studyId, objectiveId, explorationId, `cite_${"a".repeat(32)}`, JSON.stringify({ privateReviewPath: "C:\\private\\review.json" }), now);
    expect(fixture.sqlite.prepare("SELECT (SELECT count(*) FROM coach_exchanges WHERE study_id = ?) AS exchanges, (SELECT count(*) FROM coach_exposure_ledger WHERE study_id = ?) AS ledger, (SELECT count(*) FROM resource_explorations WHERE study_id = ?) AS explorations, (SELECT count(*) FROM resources WHERE study_id = ?) AS resources").get(completed.studyId, completed.studyId, completed.studyId, completed.studyId)).toEqual({ exchanges: 1, ledger: 1, explorations: 1, resources: 1 });

    await fixture.lifecycle.resetStudy(completed.studyId, { commandId: randomUUID(), expectedStudyVersion: completed.assessment.studyVersion });
    expect(fixture.sqlite.prepare("SELECT (SELECT count(*) FROM coach_exchanges WHERE study_id = ?) AS exchanges, (SELECT count(*) FROM coach_exposure_ledger WHERE study_id = ?) AS ledger, (SELECT count(*) FROM resource_explorations WHERE study_id = ?) AS explorations, (SELECT count(*) FROM resources WHERE study_id = ?) AS resources").get(completed.studyId, completed.studyId, completed.studyId, completed.studyId)).toEqual({ exchanges: 0, ledger: 0, explorations: 0, resources: 0 });
    expect(JSON.stringify(fixture.lifecycle.recovery(completed.studyId))).not.toMatch(/PRIVATE_COACH_CONTEXT_CANARY|PRIVATE_COACH_OUTPUT_CANARY|private-reset-resource-topic|privateReviewPath/);
    fixture.sqlite.close();
  });

  it("rejects a late result and resumes interrupted local-first cleanup only with the matching credential", async () => {
    const analyzer = new DeferredAnalyzer();
    const fixture = createFixture(analyzer, true);
    const study = fixture.intake.createStudy();
    fixture.sqlite.prepare("INSERT INTO attachments (id, study_id, media_kind, state, local_path, sha256, detected_mime, byte_size, width, height, created_at) VALUES (?, ?, 'question_screenshot', 'ready', ?, ?, 'image/png', 8, 10, 10, ?)")
      .run(randomUUID(), study.studyId, "private-local-path-canary", "f".repeat(64), fixture.clock.now().toISOString());
    const attachment = fixture.sqlite.prepare("SELECT id FROM attachments WHERE study_id = ?").get(study.studyId) as { id: string };
    const matchingKey = "sk-cycle-eight-matching-key-abcdefghijklmnopqrstuvwxyz";
    fixture.sqlite.prepare("INSERT INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at) VALUES (?, ?, 'openai', 'file-private-provider-canary', ?, 'crop-v1', ?)")
      .run(randomUUID(), attachment.id, credentialFingerprint(matchingKey), fixture.clock.now().toISOString());

    const pending = fixture.intake.submitSource(study.studyId, {
      commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "screenshot", text: null, attachmentRef: attachment.id, sourceAttempt: null, crop: null
    });
    await analyzer.waitUntilCalled();
    seedFlowLayout(fixture.sqlite, study.studyId, fixture.clock.now().toISOString());
    seedAtlasOverviewLayout(fixture.sqlite, study.studyId, fixture.clock.now().toISOString());
    await expect(fixture.lifecycle.resetStudy(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 1 })).rejects.toThrow("simulated local cleanup interruption");
    expect(flowLayoutCounts(fixture.sqlite, study.studyId)).toEqual({ preferences: 0, commands: 0 });
    expect(atlasOverviewLayoutCounts(fixture.sqlite, study.studyId)).toEqual({ preferences: 0, commands: 0 });
    expect(fixture.sqlite.prepare("SELECT lifecycle, cleanup_target FROM studies WHERE id = ?").get(study.studyId)).toEqual({ lifecycle: "resetting", cleanup_target: "active" });
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM source_revisions WHERE study_id = ?").get(study.studyId) as { count: number }).count).toBe(0);
    expect(fixture.sqlite.prepare("SELECT state FROM attachments WHERE id = ?").get(attachment.id)).toEqual({ state: "deleting" });

    const restartedFiles = new MemoryPrivateFileSystem();
    const restarted = createServices(fixture.sqlite, fixture.ids, fixture.clock, analyzer, restartedFiles, fixture.gateway, () => null);
    await restarted.lifecycle.resumeInterruptedCleanup();
    expect(fixture.sqlite.prepare("SELECT lifecycle, cleanup_target, episode_phase FROM studies WHERE id = ?").get(study.studyId)).toEqual({ lifecycle: "active", cleanup_target: null, episode_phase: "drafting" });
    expect(restartedFiles.removed).toEqual(["private-local-path-canary"]);
    expect(fixture.gateway.deletions).toEqual([]);
    expect(fixture.sqlite.prepare("SELECT (SELECT count(*) FROM jobs WHERE study_id = ?) AS jobs, (SELECT count(*) FROM outbox WHERE study_id = ?) AS outbox, (SELECT count(*) FROM domain_events WHERE study_id = ?) AS events").get(study.studyId, study.studyId, study.studyId)).toEqual({ jobs: 0, outbox: 0, events: 0 });
    expect(restarted.lifecycle.history()[0]?.cleanup).toEqual({ localData: "removed", providerCleanup: "pending_key" });
    expect(JSON.stringify(restarted.lifecycle.history())).not.toMatch(/private-local-path-canary|file-private-provider-canary|credential_fingerprint|[a-f0-9]{64}/i);

    analyzer.resolve();
    await expect(pending).rejects.toMatchObject({ code: "not_found" });
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM source_revisions WHERE study_id = ?").get(study.studyId) as { count: number }).count).toBe(0);
    await expect(restarted.cleanup.retryMatchingDebt("sk-cycle-eight-wrong-key-abcdefghijklmnopqrstuvwxyz")).resolves.toBe(0);
    await expect(restarted.cleanup.retryMatchingDebt(matchingKey)).resolves.toBe(1);
    expect(fixture.gateway.deletions).toEqual(["file-private-provider-canary"]);
    expect(restarted.lifecycle.history()[0]?.cleanup).toEqual({ localData: "removed", providerCleanup: "not_needed" });
    fixture.sqlite.close();
  });
});

function seedFlowLayout(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string, now: string): void {
  sqlite.prepare("INSERT INTO flow_layout_preferences (study_id, schema_version, layout_revision, node_rects_json, viewport_json, collapsed_region_ids_json, updated_at) VALUES (?, 'flow-layout.v1', 1, '{}', '{\"x\":0,\"y\":0,\"zoom\":1}', '[]', ?)").run(studyId, now);
  sqlite.prepare("INSERT INTO flow_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, '{}', '{}', ?)").run(randomUUID(), studyId, now);
}

function flowLayoutCounts(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string): { preferences: number; commands: number } {
  return {
    preferences: Number((sqlite.prepare("SELECT count(*) AS count FROM flow_layout_preferences WHERE study_id = ?").get(studyId) as { count: number }).count),
    commands: Number((sqlite.prepare("SELECT count(*) AS count FROM flow_layout_commands WHERE study_id = ?").get(studyId) as { count: number }).count)
  };
}

function seedAtlasOverviewLayout(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string, now: string): void {
  sqlite.prepare("INSERT INTO atlas_overview_layout_preferences (study_id, schema_version, layout_revision, node_rects_json, viewport_json, collapsed_region_ids_json, updated_at) VALUES (?, 'atlas-overview-layout.v1', 1, '{}', '{\"x\":0,\"y\":0,\"zoom\":1}', '[]', ?)").run(studyId, now);
  sqlite.prepare("INSERT INTO atlas_overview_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, '{}', '{}', ?)").run(randomUUID(), studyId, now);
}

function atlasOverviewLayoutCounts(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string): { preferences: number; commands: number } {
  return {
    preferences: Number((sqlite.prepare("SELECT count(*) AS count FROM atlas_overview_layout_preferences WHERE study_id = ?").get(studyId) as { count: number }).count),
    commands: Number((sqlite.prepare("SELECT count(*) AS count FROM atlas_overview_layout_commands WHERE study_id = ?").get(studyId) as { count: number }).count)
  };
}

async function completeImmediateStudy(fixture: ReturnType<typeof createFixture>) {
  const study = fixture.intake.createStudy();
  const source = await fixture.intake.submitSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "text", text: "Solve 2x + 5 = 17 and explain each operation.", attachmentRef: null, sourceAttempt: null, crop: null });
  const analysis = source.sourceRevision.analysis!;
  const confirmed = await fixture.intake.confirmSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: source.sourceRevision.id, confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question, learnerGoal: "Justify equivalent operations.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null });
  const routed = await fixture.intake.answerDiagnostic(study.studyId, confirmed.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "skip", response: null });
  let plan = await fixture.instruction.start(study.studyId, confirmed.diagnostic.id, randomUUID(), routed.studyVersion);
  plan = fixture.instruction.challenge(study.studyId, plan.id, randomUUID(), plan.studyVersion);
  for (const response of [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ]) {
    const step = plan.steps.find((candidate) => candidate.id === plan.currentStepId)!;
    plan = (await fixture.instruction.act(study.studyId, plan.id, step.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion, response })).plan;
  }
  let assessment = await fixture.assessment.start(study.studyId, plan.id, { commandId: randomUUID(), expectedStudyVersion: plan.studyVersion }, new AbortController().signal);
  for (const response of ["both-subtract", "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.", "Substitute the proposed value into the original relationship and check that the left and right sides are equal."]) {
    assessment = await fixture.assessment.submitResponse(study.studyId, assessment.id, assessment.currentItemId!, { commandId: randomUUID(), expectedStudyVersion: assessment.studyVersion, response }, new AbortController().signal);
  }
  return { studyId: study.studyId, assessment };
}

function createFixture(analyzer: IntakeAnalyzer, failFirstRemove = false) {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const ids = new DeterministicIdGenerator();
  const clock = new FakeClock();
  const files = new MemoryPrivateFileSystem(failFirstRemove);
  const gateway = new FakeOpenAIGateway();
  return { sqlite, ids, clock, files, gateway, ...createServices(sqlite, ids, clock, analyzer, files, gateway, () => null) };
}

function createServices(sqlite: ReturnType<typeof createDatabase>["sqlite"], ids: DeterministicIdGenerator, clock: FakeClock, analyzer: IntakeAnalyzer, files: PrivateFileSystem, gateway: FakeOpenAIGateway, key: () => string | null) {
  const configuration = new ProcessModelConfigurationStore();
  const providerGateway = new FixtureBackedOpenAIGateway();
  const coordinator = createTestProviderCoordinator(sqlite, providerGateway, { ids, clock, apiKey: key() });
  const intake = new IntakeService(sqlite, analyzer, ids, clock, coordinator);
  const instruction = new InstructionService(sqlite, ids, clock, configuration, coordinator);
  const assessment = new AssessmentService(sqlite, ids, clock, new ConfiguredCriterionEvaluator(configuration, coordinator), new ConfiguredAssessmentItemGenerator(configuration, coordinator), coordinator, new ConfiguredRemediationGenerator(configuration, coordinator));
  const cleanup = new AttachmentCleanupService(sqlite, files, gateway, ids, clock, key);
  const lifecycle = new StudyLifecycleService(sqlite, clock, cleanup, key, intake, instruction, assessment);
  return { intake, instruction, assessment, cleanup, lifecycle };
}

class MemoryPrivateFileSystem implements PrivateFileSystem {
  readonly removed: string[] = [];
  constructor(private failFirstRemove = false) {}
  async write(): Promise<void> {}
  async read(): Promise<Uint8Array> { return new Uint8Array(); }
  async remove(path: string): Promise<void> {
    if (this.failFirstRemove) { this.failFirstRemove = false; throw new Error("simulated local cleanup interruption"); }
    this.removed.push(path);
  }
  async exists(): Promise<boolean> { return true; }
  async ensureDirectory(): Promise<void> {}
}

class DeferredAnalyzer implements IntakeAnalyzer {
  private called = false;
  private complete: ((analysis: IntakeAnalysis) => void) | null = null;
  private input: IntakeProviderInput | null = null;
  snapshot(): IntakeAnalyzerSnapshot {
    return { operationKind: "intake_analysis", effectiveConfig: { provider: "fixture", model: "fixture-v1", effort: "none", mode: "standard", catalogRevision: "fixture-v1" }, promptVersion: "deferred-fixture.v1", schemaVersion: "intake-analysis.v1" };
  }
  async analyze(input: IntakeProviderInput): Promise<IntakeAnalysis> {
    this.called = true;
    this.input = input;
    return new Promise((resolveAnalysis) => { this.complete = resolveAnalysis; });
  }
  async waitUntilCalled(): Promise<void> {
    for (let index = 0; index < 50 && !this.called; index += 1) await Promise.resolve();
    if (!this.called) throw new Error("deferred analyzer was not called");
  }
  resolve(): void {
    if (!this.complete || !this.input) throw new Error("deferred analyzer is not pending");
    this.complete(buildIntakeFixture({ ...this.input, fixtureVariant: "clean_image" }));
  }
}
