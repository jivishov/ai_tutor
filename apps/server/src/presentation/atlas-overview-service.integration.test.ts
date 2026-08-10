import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { objectiveContractSchema } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { AtlasOverviewService } from "./atlas-overview-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const databases: Array<ReturnType<typeof createDatabase>["sqlite"]> = [];
afterEach(() => { while (databases.length) databases.pop()?.close(); });

describe("server-derived Atlas Overview", () => {
  it("projects only canonical public landmarks and fully redacts uncued delayed retrieval", () => {
    const { sqlite, db } = createDatabase();
    databases.push(sqlite);
    migrate(db, { migrationsFolder });
    const ids = { study: randomUUID(), source: randomUUID(), objective: randomUUID(), episode: randomUUID(), plan: randomUUID(), current: randomUUID(), future: randomUUID() };
    const now = "2026-07-17T12:00:00.000Z";
    const privateCanary = "PRIVATE_FUTURE_PROMPT_CANARY";
    const contract = objectiveContractSchema.parse({
      id: ids.objective,
      studentFriendlyGoal: "Learner can explain a bounded linear relationship using rate of change.",
      discipline: "mathematics",
      courseLevel: "high school",
      knowledgeType: "quantitative_procedural",
      sourceQuestionAlignment: "Directly addresses the confirmed relationship.",
      role: "target",
      requiredStatus: "required",
      prerequisites: [],
      requiredEvidenceFacets: [{ id: "rate", claim: "Explains the rate of change.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
      acceptableTaskModels: ["constructed_response", "transfer"],
      constructRelevantScoringCriteria: [{ id: "rate", learnerFacingDescription: "Uses and explains rate of change.", facetIds: ["rate"] }],
      boundaryCases: [],
      commonErrorHypotheses: [],
      confidenceBasis: "Confirmed source and learner goal.",
      learnerConfirmedAt: now
    });
    sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, confirmed_question, created_at, updated_at) VALUES (?, 4, 'active', 'teaching', ?, ?, ?, ?)")
      .run(ids.study, contract.studentFriendlyGoal, "How does y change with x?", now, now);
    sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, question_candidates_json, selected_question, learner_goal, analysis_status, confirmed_at, created_at) VALUES (?, ?, 1, 'text', ?, '[]', ?, ?, 'ready', ?, ?)")
      .run(ids.source, ids.study, "Private raw source must not be projected.", "How does y change with x?", contract.studentFriendlyGoal, now, now);
    sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, ?, 'target', 'required', 'learning', 'not_scheduled', ?, ?)")
      .run(ids.objective, ids.study, ids.source, JSON.stringify(contract), now, now);
    sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'teaching', 1, ?)").run(ids.episode, ids.study, ids.objective, now);
    sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'quantitative_procedural', 'fixture', 'Linear relationship', 'active', 'guided', ?, ?)")
      .run(ids.plan, ids.study, ids.source, ids.objective, ids.episode, now, now);
    sqlite.prepare("INSERT INTO instruction_steps (id, plan_id, sequence, kind, title, purpose, why_next, status, public_content_json, task_json, created_at, updated_at) VALUES (?, ?, 1, 'guided_practice', 'Compare two cases', 'Use the invariant rate.', 'Builds toward transfer.', 'ready', '[]', '{}', ?, ?)")
      .run(ids.current, ids.plan, now, now);
    sqlite.prepare("INSERT INTO instruction_steps (id, plan_id, sequence, kind, title, purpose, why_next, status, public_content_json, task_json, created_at, updated_at) VALUES (?, ?, 2, 'transfer_destination', ?, ?, ?, 'locked', ?, ?, ?, ?)")
      .run(ids.future, ids.plan, privateCanary, privateCanary, privateCanary, JSON.stringify([{ kind: "paragraph", text: privateCanary }]), JSON.stringify({ prompt: privateCanary }), now, now);
    sqlite.prepare("UPDATE instruction_plans SET current_step_id = ? WHERE id = ?").run(ids.current, ids.plan);
    sqlite.prepare("INSERT INTO generated_artifacts (id, study_id, objective_id, artifact_kind, schema_version, content_json, owner_entity_id, source_version, artifact_version, public_content_json, provenance_json, created_at) VALUES (?, ?, ?, 'simulation', 'simulation.v2', ?, ?, 4, 1, ?, ?, ?)")
      .run(randomUUID(), ids.study, ids.objective, JSON.stringify({ privateCanary }), ids.current, JSON.stringify({ privateCanary }), JSON.stringify({ privateCanary }), now);

    const service = new AtlasOverviewService(sqlite);
    const available = service.get(ids.study);
    expect(available.studyVersion).toBe(4);
    expect(available.currentLandmarkId).toBe(`atlas:instruction:${ids.current}`);
    expect(available.landmarks.some((landmark) => landmark.title === "Interactive unavailable" && landmark.status === "non_evidentiary")).toBe(true);
    expect(JSON.stringify(available)).not.toContain(privateCanary);
    expect(JSON.stringify(available)).not.toContain("Private raw source");

    const assessmentId = randomUUID();
    sqlite.prepare("INSERT INTO assessment_sessions (id, study_id, objective_id, instruction_plan_id, review_number, episode_id, blueprint_json, status, delayed_retrieval_stage, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, '{}', 'active', 'awaiting_response', 'guided', ?, ?)")
      .run(assessmentId, ids.study, ids.objective, ids.plan, ids.episode, now, now);
    const withheld = service.get(ids.study);
    expect(withheld.retrieval.state).toBe("withheld_for_retrieval");
    expect(withheld.landmarks).toHaveLength(1);
    expect(withheld.landmarks[0]?.canonicalEntityId).toBeNull();
    expect(withheld.edges).toEqual([]);
    expect(JSON.stringify(withheld)).not.toContain(ids.source);
    expect(JSON.stringify(withheld)).not.toContain(ids.objective);
    expect(JSON.stringify(withheld)).not.toContain(ids.current);
  });
});
