import { randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AssessmentService } from "../assessment/assessment-service.js";
import { ConfiguredCriterionEvaluator } from "../assessment/criterion-evaluator.js";
import { ConfiguredAssessmentItemGenerator } from "../assessment/item-generator.js";
import { ConfiguredRemediationGenerator } from "../assessment/remediation-generator.js";
import { AttachmentCleanupService, credentialFingerprint } from "../attachments/cleanup-service.js";
import { CoachService } from "../coach/coach-service.js";
import { createDatabase } from "../db.js";
import { PublicEventStreamStore } from "../events/public-event-stream.js";
import { PublicSyncSnapshotBuilder } from "../events/public-sync-snapshot.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock, FakeOpenAIGateway } from "../infrastructure/fakes.js";
import { NodePrivateFileSystem } from "../infrastructure/node-file-system.js";
import { FixtureBackedOpenAIGateway, FixtureIntakeAnalyzer } from "../intake/fixture-provider.js";
import { IntakeService } from "../intake/intake-service.js";
import { InstructionService } from "../instruction/instruction-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import { ResourceService } from "../resources/resource-service.js";
import { ProConfirmationService } from "../security/pro-confirmation.js";
import { ensureDataDirectories, resolveDataPaths } from "../runtime/data-paths.js";
import { dataLifecyclePolicy, purgedStudyTableNames } from "./data-lifecycle-policy.js";
import { RegisteredPrivateDataFileStore } from "./private-data-file-store.js";
import { countLocalStudyContent, StudyLifecycleService } from "./study-lifecycle-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const canary = "LEARNER_PRIVATE_CANARY_CYCLE_12";

describe("private-data lifecycle integrity", () => {
  it("purges every registered local category, secure free pages, WAL, sidecars, files, and public truth", async () => {
    const root = await mkdtemp(join(tmpdir(), "atlas-private-integrity-"));
    const paths = resolveDataPaths({ dataDirectory: resolve(root, "archive") });
    await ensureDataDirectories(paths);
    const { sqlite, db } = createDatabase(paths.databaseFile);
    migrate(db, { migrationsFolder });
    const ids = new DeterministicIdGenerator();
    const clock = new FakeClock();
    const files = new NodePrivateFileSystem();
    const gateway = new FakeOpenAIGateway();
    const key = "sk-cycle-eleven-private-cleanup-abcdefghijklmnopqrstuvwxyz";
    const attachmentPath = resolve(paths.attachmentsDirectory, "private-canary.image");
    const temporaryPath = resolve(paths.temporaryDirectory, "private-canary.tmp");
    await writeFile(attachmentPath, canary);
    await writeFile(temporaryPath, canary);
    const seeded = seedEveryPrivateCategory(sqlite, clock.now().toISOString(), attachmentPath, temporaryPath, key);
    expect(JSON.stringify(sqlite.prepare("SELECT public_payload_json FROM public_stream_events WHERE study_id = ?").all(seeded.studyId))).not.toContain(canary);

    const configuration = new ProcessModelConfigurationStore();
    const providerGateway = new FixtureBackedOpenAIGateway();
    const coordinator = createTestProviderCoordinator(sqlite, providerGateway, { ids, clock });
    const intake = new IntakeService(sqlite, new FixtureIntakeAnalyzer(providerGateway), ids, clock, coordinator);
    const instruction = new InstructionService(sqlite, ids, clock, configuration, coordinator);
    const assessment = new AssessmentService(sqlite, ids, clock, new ConfiguredCriterionEvaluator(configuration, coordinator), new ConfiguredAssessmentItemGenerator(configuration, coordinator), coordinator, new ConfiguredRemediationGenerator(configuration, coordinator));
    const cleanup = new AttachmentCleanupService(sqlite, files, gateway, ids, clock, () => key);
    const lifecycle = new StudyLifecycleService(sqlite, clock, cleanup, () => key, intake, instruction, assessment, new RegisteredPrivateDataFileStore(sqlite, files, paths));

    expect(countLocalStudyContent(sqlite, seeded.studyId)).toBeGreaterThan(20);
    const result = await lifecycle.deleteStudy(seeded.studyId, { commandId: randomUUID(), expectedStudyVersion: 0 });
    expect(result.cleanup).toEqual({ localData: "removed", providerCleanup: "complete" });
    expect(JSON.stringify(result)).not.toContain(canary);
    expect(sqlite.prepare("SELECT lifecycle, cleanup_target, learner_goal, confirmed_question FROM studies WHERE id = ?").get(seeded.studyId)).toEqual({ lifecycle: "deleted", cleanup_target: null, learner_goal: null, confirmed_question: null });
    expect(countLocalStudyContent(sqlite, seeded.studyId)).toBe(0);
    for (const table of purgedStudyTableNames) {
      expect((sqlite.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count, table).toBe(0);
    }
    expect((sqlite.prepare("SELECT count(*) AS count FROM cleanup_debt").get() as { count: number }).count).toBe(0);
    expect(gateway.deletions).toEqual([seeded.providerFileId]);
    await expect(access(attachmentPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(temporaryPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(sqlite.pragma("secure_delete", { simple: true })).toBe(1);
    expect(Number(sqlite.pragma("freelist_count", { simple: true }))).toBeGreaterThanOrEqual(0);
    expect((await stat(`${paths.databaseFile}-wal`)).size).toBe(0);
    sqlite.close();

    for (const path of [paths.databaseFile, `${paths.databaseFile}-wal`, `${paths.databaseFile}-shm`]) {
      try { expect((await readFile(path)).includes(Buffer.from(canary)), path).toBe(false); }
      catch (error) { expect((error as NodeJS.ErrnoException).code).toBe("ENOENT"); }
    }
  });

  it("keeps the policy explicit for every current learner-data table and only minimal debt", () => {
    expect(dataLifecyclePolicy.filter((entry) => entry.disposition === "purge").flatMap((entry) => entry.tables)).toEqual(expect.arrayContaining([
      "source_revisions", "diagnostic_probes", "instruction_task_secrets", "assessment_item_secrets", "attempts", "evidence_records",
      "resources", "resource_explorations", "generated_artifacts", "coach_exchanges", "coach_exposure_ledger", "outbox", "jobs", "provider_operations", "domain_events", "public_stream_events", "flow_layout_commands", "atlas_overview_layout_commands", "atlas_overview_layout_preferences", "private_data_files"
    ]));
    expect(dataLifecyclePolicy.filter((entry) => entry.disposition === "content_free_tombstone").flatMap((entry) => entry.tables)).toEqual(["studies"]);
    expect(dataLifecyclePolicy.filter((entry) => entry.disposition === "minimal_remote_cleanup_debt").flatMap((entry) => entry.tables)).toEqual(["cleanup_debt"]);
  });

  it("never projects private provider input through recovery, SSE, logs, or the web bundle", async () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const ids = new DeterministicIdGenerator();
    const clock = new FakeClock();
    const inferenceGateway = new FixtureBackedOpenAIGateway();
    const coordinator = new ProviderOperationCoordinator(sqlite, ids, clock, inferenceGateway, inferenceGateway, new ProConfirmationService(clock, ids), () => null);
    const configuration = new ProcessModelConfigurationStore();
    const intake = new IntakeService(sqlite, new FixtureIntakeAnalyzer(inferenceGateway), ids, clock, coordinator);
    const instruction = new InstructionService(sqlite, ids, clock, configuration, coordinator);
    const assessment = new AssessmentService(sqlite, ids, clock, new ConfiguredCriterionEvaluator(configuration, coordinator), new ConfiguredAssessmentItemGenerator(configuration, coordinator), coordinator, new ConfiguredRemediationGenerator(configuration, coordinator));
    const coaching = new CoachService(sqlite, ids, clock, configuration, coordinator);
    const resources = new ResourceService(sqlite, ids, clock, configuration, coordinator);
    const cleanupGateway = new FakeOpenAIGateway();
    const cleanup = new AttachmentCleanupService(sqlite, new NodePrivateFileSystem(), cleanupGateway, ids, clock, () => null);
    const lifecycle = new StudyLifecycleService(sqlite, clock, cleanup, () => null, intake, instruction, assessment, undefined, undefined, coaching, resources, coordinator);
    const study = intake.createStudy();
    const source = await intake.submitSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "text", text: "Solve 2x + 5 = 17 and explain each operation.", attachmentRef: null, sourceAttempt: null, crop: null });
    const analysis = source.sourceRevision.analysis!;
    const confirmed = await intake.confirmSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: source.studyVersion, sourceRevisionId: source.sourceRevision.id, confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question, learnerGoal: "Explain reversible operations.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null });
    const objectiveId = confirmed.objectives.find((objective) => objective.role === "target")!.id;
    sqlite.prepare(`INSERT INTO coach_exchanges (id, study_id, objective_id, owner_entity_id, visible_node_id, owner_kind, task_id, task_version, source_study_version, provider_job_id, schema_version, exchange_version, command_id, learner_question, focused_answer, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, suggested_next_action, private_context_json, provider_output_json, created_at)
      VALUES (?, ?, ?, ?, ?, 'decision', NULL, NULL, ?, ?, 'coach-exchange.v1', 1, ?, 'Why is this current decision useful?', 'It identifies the current next step without changing evidence.', 'independent', 0, 0, 0, 'continue', ?, ?, ?) `)
      .run(randomUUID(), study.studyId, objectiveId, objectiveId, `objective:${objectiveId}:decision`, confirmed.studyVersion, randomUUID(), randomUUID(), JSON.stringify({ privateCanary: canary }), JSON.stringify({ privateCanary: canary }), clock.now().toISOString());
    coordinator.enqueue({
      studyId: study.studyId,
      sourceVersion: confirmed.studyVersion,
      operationKey: randomUUID(),
      operationKind: "intake_analysis",
      effectiveConfig: configuration.get(),
      input: { studyId: study.studyId, sourceRevisionId: randomUUID(), sourceKind: "text", text: canary, sourceAttempt: null, crop: null, attachmentId: null }
    });
    const resourceQueryCanary = "RESOURCE_QUERY_PRIVATE_CANARY_CYCLE_16";
    const reviewerCanary = "REVIEWER_PRIVATE_CANARY_CYCLE_16";
    const fingerprintCanary = "d".repeat(64);
    const sourcePathCanary = "C:\\private\\review-registry\\cycle16.json";
    const registryKeyCanary = "PRIVATE_REVIEW_REGISTRY_KEY_CYCLE_16";
    const publicTitle = "Safe public resource title";
    const normalizedUrl = "https://example.edu/privacy-safe-resource";
    const citationId = `cite_${"a".repeat(32)}`;
    const now = clock.now().toISOString();
    const searchJob = coordinator.enqueue({
      studyId: study.studyId,
      sourceVersion: confirmed.studyVersion,
      operationKey: `resource-search-privacy:${randomUUID()}`,
      operationKind: "resource_search",
      effectiveConfig: configuration.get(),
      input: {
        studyId: study.studyId,
        objectiveId,
        discipline: "mathematics",
        courseLevel: "high school",
        normalizedTopic: resourceQueryCanary,
        confirmedObjective: "Learner can explain reversible operations."
      }
    });
    const synthesisJob = coordinator.enqueue({
      studyId: study.studyId,
      sourceVersion: confirmed.studyVersion,
      operationKey: `resource-synthesis-privacy:${randomUUID()}`,
      operationKind: "resource_synthesis",
      effectiveConfig: configuration.get(),
      input: {
        studyId: study.studyId,
        objectiveId,
        objective: "Learner can explain reversible operations.",
        candidates: [{
          citationId,
          title: publicTitle,
          sourceLabel: "Example University",
          kind: "article",
          description: reviewerCanary
        }]
      }
    });
    const searchOutput = {
      candidates: [{
        title: publicTitle,
        url: normalizedUrl,
        sourceLabel: "Example University",
        kind: "article",
        description: reviewerCanary
      }],
      consultedSources: [{ url: normalizedUrl, title: publicTitle }]
    };
    const synthesisOutput = {
      recommendationCitationId: citationId,
      alternativeCitationIds: []
    };
    sqlite.prepare("UPDATE provider_operations SET output_json = ?, receipt_id = ?, dispatch_phase = 'provider_received', updated_at = ? WHERE job_id = ?")
      .run(JSON.stringify(searchOutput), "receipt-private-resource-search", now, searchJob.id);
    sqlite.prepare("UPDATE provider_operations SET output_json = ?, receipt_id = ?, dispatch_phase = 'provider_received', updated_at = ? WHERE job_id = ?")
      .run(JSON.stringify(synthesisOutput), "receipt-private-resource-synthesis", now, synthesisJob.id);
    sqlite.prepare("UPDATE jobs SET status = 'succeeded', finished_at = ?, updated_at = ? WHERE id IN (?, ?)")
      .run(now, now, searchJob.id, synthesisJob.id);

    const explorationId = randomUUID();
    const candidateSet = [{
      citationId,
      title: publicTitle,
      normalizedUrl,
      sourceLabel: "Example University",
      kind: "article",
      description: sourcePathCanary,
      availability: "available",
      availabilityCheckedAt: now
    }];
    sqlite.prepare(`INSERT INTO resource_explorations
      (id, study_id, objective_id, command_id, source_study_version, status, unavailable_reason, normalized_topic, candidate_set_json, search_job_id, synthesis_job_id, result_count, is_complete, public_message, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'complete', NULL, ?, ?, ?, ?, 1, 1, 'Grounded resources are ready.', ?, ?)`)
      .run(explorationId, study.studyId, objectiveId, randomUUID(), confirmed.studyVersion, resourceQueryCanary, JSON.stringify(candidateSet), searchJob.id, synthesisJob.id, now, now);
    sqlite.prepare(`INSERT INTO resources
      (id, study_id, objective_id, exploration_id, normalized_url, title, source_label, citation_id, availability, recommendation_basis, role, position, resource_kind, description, availability_checked_at, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'Example University', ?, 'available', 'Safe public recommendation basis.', 'recommendation', 0, 'article', ?, ?, ?, ?)`)
      .run(randomUUID(), study.studyId, objectiveId, explorationId, normalizedUrl, publicTitle, citationId, sourcePathCanary, now, JSON.stringify({
        schemaVersion: "resource-private-metadata.v1",
        reviewerIdentity: reviewerCanary,
        sha256Fingerprint: fingerprintCanary,
        sourcePath: sourcePathCanary,
        registryKey: registryKeyCanary
      }), now);

    const eventStream: PublicEventStreamStore = new PublicEventStreamStore(sqlite, (studyId) => new PublicSyncSnapshotBuilder((id) => lifecycle.recovery(id), () => null, coordinator, (id) => eventStream.latestEventId(id)).build(studyId));
    const snapshot = new PublicSyncSnapshotBuilder((id) => lifecycle.recovery(id), () => null, coordinator, (id) => eventStream.latestEventId(id)).build(study.studyId);
    const recovery = lifecycle.recovery(study.studyId);
    expect(recovery.resourceCollection).toMatchObject({
      status: "complete",
      recommendation: {
        title: publicTitle,
        url: normalizedUrl,
        reviewedMedia: null,
        evidenceEligible: false
      },
      evidenceEligible: false
    });
    const publicSurfaces = JSON.stringify({ recovery, snapshot, sse: eventStream.toSse(eventStream.replay(study.studyId, 0)) });
    for (const privateCanary of [canary, resourceQueryCanary, reviewerCanary, fingerprintCanary, sourcePathCanary, registryKeyCanary]) {
      expect(publicSurfaces).not.toContain(privateCanary);
    }
    expect(publicSurfaces).not.toMatch(/input_json|output_json|authorization_json|nonce|local_path|sha256|sha256Fingerprint|provider_file_id|credential_fingerprint|reviewerIdentity|sourcePath|registryKey|normalized_topic|candidate_set_json|metadata_json/i);
    expect(await readFile(resolve("logs/_iteration_history.md"), "utf8")).not.toContain(canary);
    expect(await directoryTextIfPresent(resolve("apps/web/dist"))).not.toContain(canary);
    sqlite.close();
  });
});

async function directoryTextIfPresent(directory: string): Promise<string> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const contents = await Promise.all(entries.map((entry) => entry.isDirectory()
      ? directoryTextIfPresent(resolve(directory, entry.name))
      : readFile(resolve(directory, entry.name)).then((value) => value.toString("utf8"))));
    return contents.join("\n");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function seedEveryPrivateCategory(sqlite: ReturnType<typeof createDatabase>["sqlite"], now: string, attachmentPath: string, temporaryPath: string, key: string) {
  const studyId = randomUUID();
  const attachmentId = randomUUID();
  const sourceId = randomUUID();
  const objectiveId = randomUUID();
  const diagnosticId = randomUUID();
  const episodeId = randomUUID();
  const planId = randomUUID();
  const stepId = randomUUID();
  const sessionId = randomUUID();
  const itemId = randomUUID();
  const attemptId = randomUUID();
  const evidenceId = randomUUID();
  const jobId = randomUUID();
  const jobOperationKey = `job:${randomUUID()}`;
  const providerFileId = "file-cycle-eleven-opaque-handle";
  const fingerprint = credentialFingerprint(key);
  sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, confirmed_question, created_at, updated_at) VALUES (?, 0, 'active', 'checking', ?, ?, ?, ?)").run(studyId, canary, canary, now, now);
  sqlite.prepare("INSERT INTO attachments (id, study_id, media_kind, state, local_path, sha256, detected_mime, byte_size, created_at) VALUES (?, ?, 'question_screenshot', 'ready', ?, ?, 'image/png', 32, ?)").run(attachmentId, studyId, attachmentPath, "a".repeat(64), now);
  sqlite.prepare("INSERT INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at) VALUES (?, ?, 'openai', ?, ?, 'original', ?)").run(randomUUID(), attachmentId, providerFileId, fingerprint, now);
  sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, attachment_id, transcription, question_candidates_json, selected_question, learner_goal, source_attempt, crop_json, analysis_status, analysis_json, course_context, created_at) VALUES (?, ?, 1, 'screenshot', ?, ?, ?, '[]', ?, ?, ?, ?, 'ready', ?, ?, ?)").run(sourceId, studyId, canary, attachmentId, canary, canary, canary, canary, canary, canary, canary, now);
  sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, answer_key_json, private_rubric_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'target', 'required', 'learning', 'not_scheduled', ?, ?, ?, ?)").run(objectiveId, studyId, sourceId, JSON.stringify({ canary }), JSON.stringify({ canary }), JSON.stringify({ canary }), now, now);
  sqlite.prepare("INSERT INTO diagnostic_sessions (id, study_id, source_revision_id, target_objective_id, status, certainty, probe_count, why_this_path, evidence_remaining_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'awaiting_response', 'low', 1, ?, ?, ?, ?)").run(diagnosticId, studyId, sourceId, objectiveId, canary, JSON.stringify([canary]), now, now);
  sqlite.prepare("INSERT INTO diagnostic_probes (id, diagnostic_id, sequence, prompt, response, created_at) VALUES (?, ?, 1, ?, ?, ?)").run(randomUUID(), diagnosticId, canary, canary, now);
  sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'checking', 1, ?)").run(episodeId, studyId, objectiveId, now);
  sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'target_instruction', ?, ?, 'complete', 'guided', ?, ?)").run(planId, studyId, sourceId, objectiveId, episodeId, canary, canary, now, now);
  sqlite.prepare("INSERT INTO instruction_steps (id, plan_id, sequence, kind, title, purpose, why_next, status, public_content_json, task_json, last_feedback, created_at, updated_at) VALUES (?, ?, 1, 'worked_example', ?, ?, ?, 'complete', ?, ?, ?, ?, ?)").run(stepId, planId, canary, canary, canary, JSON.stringify({ canary }), JSON.stringify({ canary }), canary, now, now);
  sqlite.prepare("INSERT INTO instruction_task_secrets (step_id, answer_key_json, private_rubric_json, source_solution_text) VALUES (?, ?, ?, ?)").run(stepId, JSON.stringify({ canary }), JSON.stringify({ canary }), canary);
  sqlite.prepare("INSERT INTO assessment_sessions (id, study_id, objective_id, instruction_plan_id, episode_id, blueprint_json, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 'guided', ?, ?)").run(sessionId, studyId, objectiveId, planId, episodeId, JSON.stringify({ canary }), now, now);
  sqlite.prepare("INSERT INTO assessment_items (id, session_id, sequence, round_number, objective_id, facet_ids_json, task_model, context_family, prompt, response_format, options_json, input_label, input_help, representation, accessible_alternative, status, demonstrates_transfer, demands_reasoning, created_at) VALUES (?, ?, 1, 1, ?, ?, 'constructed_response', ?, ?, 'text', '[]', ?, ?, ?, ?, 'ready', 1, 1, ?)").run(itemId, sessionId, objectiveId, JSON.stringify([canary]), canary, canary, canary, canary, canary, canary, now);
  sqlite.prepare("INSERT INTO assessment_item_secrets (item_id, answer_key_json, solution_text, hint_text, assumptions_json, preflight_json) VALUES (?, ?, ?, ?, ?, ?)").run(itemId, JSON.stringify({ canary }), canary, canary, JSON.stringify([canary]), JSON.stringify({ canary }));
  sqlite.prepare("INSERT INTO assessment_item_pool (id, session_id, round_number, ordinal, candidate_json, preflight_json, generation_source, generation_version, created_at) VALUES (?, ?, 1, 1, ?, ?, ?, ?, ?)").run(randomUUID(), sessionId, JSON.stringify({ canary }), JSON.stringify({ canary }), canary, canary, now);
  sqlite.prepare("INSERT INTO attempts (id, study_id, episode_id, objective_id, task_id, response, assistance_level, solution_previously_exposed, submitted_at) VALUES (?, ?, ?, ?, ?, ?, 'independent', 0, ?)").run(attemptId, studyId, episodeId, objectiveId, itemId, canary, now);
  sqlite.prepare("INSERT INTO evidence_records (id, study_id, objective_id, attempt_id, required_facet, task_model, context_family, assistance_level, solution_previously_exposed, scoring_method, rubric_evidence_json, result, scoring_status, evaluator_provenance_json, revision_history_json, demonstrates_transfer, demonstrates_reasoning, contradicts_claim, recorded_at) VALUES (?, ?, ?, ?, ?, 'constructed_response', ?, 'independent', 0, 'rubric', ?, 'supported', 'scored', ?, ?, 1, 1, 0, ?)").run(evidenceId, studyId, objectiveId, attemptId, canary, canary, JSON.stringify({ canary }), JSON.stringify({ canary }), JSON.stringify([canary]), now);
  sqlite.prepare("INSERT INTO assessment_feedback (id, session_id, item_id, evidence_id, preserved, exact_mismatch, smallest_useful_cue, revision_invitation, criterion_evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(randomUUID(), sessionId, itemId, evidenceId, canary, canary, canary, canary, JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO assessment_challenges (id, session_id, item_id, evidence_id, learner_reason, requested_resolution, resolution, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(randomUUID(), sessionId, itemId, evidenceId, canary, canary, canary, now);
  sqlite.prepare("INSERT INTO remediation_plans (id, session_id, cycle_number, unresolved_facet_ids_json, representation, changed_from, rationale, instruction, fresh_task_prompt, response_label, expected_terms_json, status, response, feedback, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)").run(randomUUID(), sessionId, JSON.stringify([canary]), canary, canary, canary, canary, canary, canary, JSON.stringify([canary]), canary, canary, now, now);
  sqlite.prepare("INSERT INTO jobs (id, study_id, operation_key, operation_kind, status, effective_config_json, prompt_version, schema_version, source_entity_ids_json, private_error_json, created_at, updated_at) VALUES (?, ?, ?, 'intake_analysis', 'failed', ?, ?, ?, ?, ?, ?, ?)").run(jobId, studyId, jobOperationKey, JSON.stringify({ provider: "fixture", model: "fixture-v1", effort: "none", mode: "standard", catalogRevision: "fixture-v1" }), canary, canary, JSON.stringify([canary]), JSON.stringify({ canary }), now, now);
  sqlite.prepare("INSERT INTO provider_operations (job_id, study_id, operation_key, operation_kind, source_version, input_json, output_json, receipt_id, authorization_json, prompt_version, schema_version, allowed_tools_json, privacy_classification, dispatch_phase, created_at, updated_at) VALUES (?, ?, ?, 'intake_analysis', 0, ?, ?, ?, ?, ?, ?, '[]', 'learner_private', 'provider_received', ?, ?)").run(jobId, studyId, jobOperationKey, JSON.stringify({ canary }), JSON.stringify({ canary }), canary, JSON.stringify({ authorized: canary }), canary, canary, now, now);
  sqlite.prepare("INSERT INTO outbox (id, study_id, study_version, operation_key, job_kind, payload_json, created_at) VALUES (?, ?, 0, ?, 'intake_analysis', ?, ?)").run(randomUUID(), studyId, jobOperationKey, JSON.stringify({ jobId }), now);
  sqlite.prepare(`INSERT INTO coach_exchanges (id, study_id, objective_id, owner_entity_id, visible_node_id, owner_kind, task_id, task_version, source_study_version, provider_job_id, schema_version, exchange_version, command_id, learner_question, focused_answer, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, suggested_next_action, private_context_json, provider_output_json, created_at)
    VALUES (?, ?, ?, ?, ?, 'assessment_item', ?, 1, 0, ?, 'coach-exchange.v1', 1, ?, 'Why is this item useful?', 'Use only the visible relationship.', 'solution_exposed', 1, 1, 1, 'fresh_task', ?, ?, ?)`)
    .run(randomUUID(), studyId, objectiveId, itemId, `checkpoint:${itemId}`, itemId, jobId, randomUUID(), JSON.stringify({ canary }), JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO coach_exposure_ledger (id, study_id, objective_id, scope_key, owner_entity_id, task_id, task_version, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'solution_exposed', 1, 1, 1, ?)")
    .run(randomUUID(), studyId, objectiveId, `task:${itemId}:1`, itemId, itemId, now);
  const domainEvent = sqlite.prepare("INSERT INTO domain_events (study_id, study_version, command_id, kind, private_payload_json, public_payload_json, occurred_at) VALUES (?, 0, ?, 'study_lifecycle_changed', ?, ?, ?)").run(studyId, randomUUID(), JSON.stringify({ canary }), JSON.stringify({ lifecycle: "active" }), now);
  sqlite.prepare("INSERT INTO public_stream_events (study_id, study_version, kind, public_payload_json, domain_event_id, occurred_at) VALUES (?, 0, 'domain', ?, ?, ?)").run(studyId, JSON.stringify({ eventId: Number(domainEvent.lastInsertRowid), studyId, studyVersion: 0, kind: "study_lifecycle_changed", payload: { lifecycle: "active" }, occurredAt: now }), Number(domainEvent.lastInsertRowid), now);
  sqlite.prepare("INSERT INTO retention_schedule (id, study_id, objective_id, review_number, stage, due_at) VALUES (?, ?, ?, 1, 'review_due_1', ?)").run(randomUUID(), studyId, objectiveId, now);
  const explorationId = randomUUID();
  sqlite.prepare("INSERT INTO resource_explorations (id, study_id, objective_id, command_id, source_study_version, status, normalized_topic, search_job_id, result_count, is_complete, public_message, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 'complete', ?, ?, 1, 1, ?, ?, ?)").run(explorationId, studyId, objectiveId, randomUUID(), canary, jobId, canary, now, now);
  sqlite.prepare("INSERT INTO resources (id, study_id, objective_id, exploration_id, normalized_url, title, source_label, citation_id, availability, recommendation_basis, metadata_json, created_at) VALUES (?, ?, ?, ?, 'https://example.invalid', ?, ?, ?, 'available', ?, ?, ?)").run(randomUUID(), studyId, objectiveId, explorationId, canary, canary, randomUUID(), canary, JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO generated_artifacts (id, study_id, objective_id, job_id, artifact_kind, schema_version, content_json, created_at) VALUES (?, ?, ?, ?, 'future', ?, ?, ?)").run(randomUUID(), studyId, objectiveId, jobId, canary, JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO atlas_layout_preferences (study_id, node_positions_json, collapsed_node_ids_json, selected_view, viewport_json, updated_at) VALUES (?, ?, ?, 'guided', ?, ?)").run(studyId, JSON.stringify({ canary }), JSON.stringify([canary]), JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO flow_layout_preferences (study_id, schema_version, layout_revision, node_rects_json, viewport_json, collapsed_region_ids_json, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)").run(studyId, canary, JSON.stringify({ canary }), JSON.stringify({ canary }), JSON.stringify([canary]), now);
  sqlite.prepare("INSERT INTO flow_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), studyId, JSON.stringify({ canary }), JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO atlas_overview_layout_preferences (study_id, schema_version, layout_revision, node_rects_json, viewport_json, collapsed_region_ids_json, focused_node_id, updated_at) VALUES (?, 'atlas-overview-layout.v1', 1, ?, ?, ?, ?, ?)").run(studyId, JSON.stringify({ canary }), JSON.stringify({ canary }), JSON.stringify([canary]), canary, now);
  sqlite.prepare("INSERT INTO atlas_overview_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), studyId, JSON.stringify({ canary }), JSON.stringify({ canary }), now);
  sqlite.prepare("INSERT INTO private_data_files (id, study_id, kind, local_path, created_at) VALUES (?, ?, 'temporary', ?, ?)").run(randomUUID(), studyId, temporaryPath, now);
  return { studyId, providerFileId };
}
