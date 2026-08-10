import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { objectiveContractSchema, type ObjectiveContract } from "@atlas/contracts";
import { reviewedSimulationFixture } from "@atlas/interactive-runtime";
import { createDatabase } from "../db.js";
import { DeterministicIdGenerator, FakeClock, createTestProviderCoordinator } from "../infrastructure/fakes.js";
import type { OpenAIGateway, ProviderDispatchHooks, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { SimulationService } from "./simulation-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const studyId = "17000000-0000-4000-8000-000000000001";
const sourceId = "17000000-0000-4000-8000-000000000002";
const objectiveId = "17000000-0000-4000-8000-000000000003";
const episodeId = "17000000-0000-4000-8000-000000000004";
const planId = "17000000-0000-4000-8000-000000000005";
const stepId = "17000000-0000-4000-8000-000000000006";
const databases: Array<ReturnType<typeof createDatabase>["sqlite"]> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

describe("scientific simulation service", () => {
  it("commits one validated parent-owned artifact idempotently without changing evidence", async () => {
    const fixture = createFixture(new SimulationGateway());
    const before = learningSnapshot(fixture.sqlite);
    const commandId = randomUUID();
    const first = await fixture.service.request(studyId, planId, stepId, { commandId, expectedStudyVersion: 0 }, new AbortController().signal);
    const second = await fixture.service.request(studyId, planId, stepId, { commandId, expectedStudyVersion: 0 }, new AbortController().signal);

    expect(first).toMatchObject({ kind: "simulation", evidenceEligible: false, ownerStepId: stepId });
    expect(second).toEqual(first);
    expect(fixture.gateway.dispatches).toHaveLength(1);
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM generated_artifacts").get()).toEqual({ count: 1 });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'simulation_spec_generation'").get()).toEqual({ status: "succeeded" });
    expect(learningSnapshot(fixture.sqlite)).toEqual(before);
  });

  it("rejects an objective-mismatched but schema-valid result atomically and returns a semantic fallback", async () => {
    const fixture = createFixture(new SimulationGateway(true));
    const before = learningSnapshot(fixture.sqlite);
    const result = await fixture.service.request(studyId, planId, stepId, { commandId: randomUUID(), expectedStudyVersion: 0 }, new AbortController().signal);

    expect(result).toMatchObject({ kind: "fallback", reason: "invalid_spec", evidenceEligible: false });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM generated_artifacts").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'simulation_spec_generation'").get()).toEqual({ status: "failed" });
    expect(learningSnapshot(fixture.sqlite)).toEqual(before);
  });
});

class SimulationGateway implements OpenAIGateway {
  readonly dispatches: ProviderOperationRequest[] = [];

  constructor(private readonly mismatchObjective = false) {}

  async dispatch(request: ProviderOperationRequest, _signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    this.dispatches.push(request);
    hooks?.onInferenceBoundary?.();
    const spec = reviewedSimulationFixture("mathematics", objectiveId, objective().studentFriendlyGoal);
    return {
      receiptId: "simulation-fixture",
      output: this.mismatchObjective
        ? { ...spec, objectiveBinding: { ...spec.objectiveBinding, objectiveId: randomUUID() } }
        : spec
    };
  }

  async deleteFile(): Promise<"deleted"> { return "deleted"; }
}

function createFixture(gateway: SimulationGateway) {
  const database = createDatabase();
  databases.push(database.sqlite);
  migrate(database.db, { migrationsFolder });
  const clock = new FakeClock(new Date("2026-07-17T12:00:00.000Z"));
  const ids = new DeterministicIdGenerator();
  const now = clock.now().toISOString();
  const objectiveContract = objective();
  database.sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, confirmed_question, created_at, updated_at) VALUES (?, 0, 'active', 'teaching', ?, ?, ?, ?)")
    .run(studyId, objectiveContract.studentFriendlyGoal, objectiveContract.sourceQuestionAlignment, now, now);
  database.sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, question_candidates_json, selected_question, learner_goal, analysis_status, confirmed_at, created_at) VALUES (?, ?, 1, 'text', ?, '[]', ?, ?, 'ready', ?, ?)")
    .run(sourceId, studyId, objectiveContract.sourceQuestionAlignment, objectiveContract.sourceQuestionAlignment, objectiveContract.studentFriendlyGoal, now, now);
  database.sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, ?, 'target', 'required', 'learning', 'not_scheduled', ?, ?)")
    .run(objectiveId, studyId, sourceId, JSON.stringify(objectiveContract), now, now);
  database.sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'teaching', 1, ?)")
    .run(episodeId, studyId, objectiveId, now);
  database.sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'quantitative_procedural', 'fixture', 'Linear relationship investigation', 'active', 'guided', ?, ?)")
    .run(planId, studyId, sourceId, objectiveId, episodeId, now, now);
  database.sqlite.prepare("INSERT INTO instruction_steps (id, plan_id, sequence, kind, title, purpose, why_next, status, public_content_json, task_json, created_at, updated_at) VALUES (?, ?, 1, 'independent_practice', 'Test a linear relationship', 'Compare bounded input-output cases.', 'Use the pattern in a new case.', 'ready', ?, ?, ?, ?)")
    .run(stepId, planId, JSON.stringify([{ kind: "paragraph", text: "Compare values without treating the interaction as evidence." }]), JSON.stringify({ prompt: "Compare y = 2x + 1 for at least two values of x, explain the relationship, and transfer it to a new case.", inputMode: "math_text", taskModel: "constructed_response", sourceQuestion: false, solutionAvailable: false, solutionRevealed: false }), now, now);
  database.sqlite.prepare("UPDATE instruction_plans SET current_step_id = ? WHERE id = ?").run(stepId, planId);
  const coordinator = createTestProviderCoordinator(database.sqlite, gateway, { ids, clock });
  const service = new SimulationService(database.sqlite, ids, clock, new ProcessModelConfigurationStore(), coordinator);
  return { sqlite: database.sqlite, gateway, service };
}

function objective(): ObjectiveContract {
  return objectiveContractSchema.parse({
    id: objectiveId,
    studentFriendlyGoal: "Learner can compare a linear input-output relationship and justify its invariant rate of change.",
    discipline: "mathematics",
    courseLevel: "high school",
    knowledgeType: "quantitative_procedural",
    sourceQuestionAlignment: "For y = 2x + 1, compare two cases and explain what remains invariant.",
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "linear-invariant", claim: "Explain the invariant rate of change.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"],
    constructRelevantScoringCriteria: [{ id: "relationship", learnerFacingDescription: "Compare cases and justify the relationship.", facetIds: ["linear-invariant"] }],
    boundaryCases: ["Use only the declared bounded domain."],
    commonErrorHypotheses: [],
    confidenceBasis: "Learner confirmed the target relationship.",
    learnerConfirmedAt: "2026-07-17T11:00:00.000Z"
  });
}

function learningSnapshot(sqlite: ReturnType<typeof createDatabase>["sqlite"]) {
  return {
    study: sqlite.prepare("SELECT version, episode_phase FROM studies WHERE id = ?").get(studyId),
    objective: sqlite.prepare("SELECT evidence_state, retention_stage FROM objectives WHERE id = ?").get(objectiveId),
    attempts: sqlite.prepare("SELECT count(*) AS count FROM attempts WHERE study_id = ?").get(studyId),
    evidence: sqlite.prepare("SELECT count(*) AS count FROM evidence_records WHERE study_id = ?").get(studyId)
  };
}
