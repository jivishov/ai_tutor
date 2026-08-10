import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDefaultPresentationPreference } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { FakeClock } from "../infrastructure/fakes.js";
import { SqliteStudyTransactionBoundary } from "../persistence/sqlite-study-repository.js";
import { PresentationService } from "./presentation-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("presentation preference boundary", () => {
  it("switches routes without mutating canonical learning records and replays idempotently", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    const clock = new FakeClock();
    new SqliteStudyTransactionBoundary(sqlite).createStudy(studyId, clock.now().toISOString());
    seedCanonicalLearningRecords(sqlite, studyId, clock.now().toISOString());
    const canonicalBefore = canonicalSnapshot(sqlite, studyId);
    const service = new PresentationService(sqlite, clock);
    const flowCommandId = randomUUID();
    const flow = createDefaultPresentationPreference("flow", true);

    const selected = service.update(studyId, { commandId: flowCommandId, expectedPresentationRevision: 0, preference: flow });
    expect(selected).toEqual({ presentationRevision: 1, preference: { selectedRoute: "flow", selectedProjection: "flow_journey", reducedMotion: true } });
    expect(service.get(studyId)).toEqual(selected);
    expect(canonicalCounts(sqlite, studyId)).toEqual({ objectives: 1, attempts: 1, evidence: 1, plans: 0, assessments: 0 });
    expect(canonicalSnapshot(sqlite, studyId)).toEqual(canonicalBefore);

    const replay = service.update(studyId, { commandId: flowCommandId, expectedPresentationRevision: 0, preference: flow });
    expect(replay).toEqual(selected);
    expect((sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId) as { version: number }).version).toBe(0);

    const preservedPositions = { "instruction:current": { x: 420, y: 80 } };
    sqlite.prepare("INSERT INTO atlas_layout_preferences (study_id, node_positions_json, collapsed_node_ids_json, selected_view, viewport_json, collapsed_region_ids_json, updated_at) VALUES (?, ?, '[]', 'atlas', ?, ?, ?)")
      .run(studyId, JSON.stringify(preservedPositions), JSON.stringify({ x: -20, y: 10, zoom: 0.8 }), JSON.stringify(["earlier"]), clock.now().toISOString());
    const classic = {
      ...createDefaultPresentationPreference("classic"),
      nodePositions: { "malicious-overwrite": { x: 0, y: 0 } },
      viewport: { x: 999, y: 999, zoom: 3 },
      collapsedRegionIds: ["malicious-overwrite"]
    };
    const switched = service.update(studyId, { commandId: randomUUID(), expectedStudyVersion: 0, preference: classic });
    expect(switched.presentationRevision).toBe(2);
    expect(switched.preference.selectedRoute).toBe("classic");
    expect(canonicalCounts(sqlite, studyId)).toEqual({ objectives: 1, attempts: 1, evidence: 1, plans: 0, assessments: 0 });
    expect(canonicalSnapshot(sqlite, studyId)).toEqual(canonicalBefore);
    const stored = sqlite.prepare("SELECT node_positions_json, viewport_json, collapsed_region_ids_json FROM atlas_layout_preferences WHERE study_id = ?").get(studyId) as { node_positions_json: string; viewport_json: string; collapsed_region_ids_json: string };
    expect(JSON.parse(stored.node_positions_json)).toEqual(preservedPositions);
    expect(JSON.parse(stored.viewport_json)).toEqual({ x: -20, y: 10, zoom: 0.8 });
    expect(JSON.parse(stored.collapsed_region_ids_json)).toEqual(["earlier"]);
    sqlite.close();
  });
});

function seedCanonicalLearningRecords(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string, now: string): void {
  const sourceId = randomUUID();
  const objectiveId = randomUUID();
  const episodeId = randomUUID();
  const attemptId = randomUUID();
  sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, question_candidates_json, selected_question, learner_goal, confirmed_at, created_at) VALUES (?, ?, 1, 'text', 'Explain a relationship.', '[]', 'Explain a relationship.', 'Justify the relationship.', ?, ?)")
    .run(sourceId, studyId, now, now);
  sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, '{}', 'target', 'required', 'learning', 'not_scheduled', ?, ?)")
    .run(objectiveId, studyId, sourceId, now, now);
  sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'teaching', 1, ?)")
    .run(episodeId, studyId, objectiveId, now);
  sqlite.prepare("INSERT INTO attempts (id, study_id, episode_id, objective_id, task_id, response, assistance_level, solution_previously_exposed, submitted_at) VALUES (?, ?, ?, ?, 'task:sentinel', 'A preserved learner response.', 'strategy_hint', 0, ?)")
    .run(attemptId, studyId, episodeId, objectiveId, now);
  sqlite.prepare("INSERT INTO evidence_records (id, study_id, objective_id, attempt_id, required_facet, task_model, context_family, assistance_level, solution_previously_exposed, scoring_method, rubric_evidence_json, result, scoring_status, evaluator_provenance_json, revision_history_json, demonstrates_transfer, demonstrates_reasoning, contradicts_claim, recorded_at) VALUES (?, ?, ?, ?, 'reasoning', 'transfer', 'sentinel-context', 'strategy_hint', 0, 'deterministic', '[]', 'partial', 'scored', '{}', '[]', 1, 1, 0, ?)")
    .run(randomUUID(), studyId, objectiveId, attemptId, now);
}

function canonicalSnapshot(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string) {
  const rows = (table: string) => sqlite.prepare(`SELECT * FROM ${table} WHERE study_id = ? ORDER BY rowid`).all(studyId);
  return {
    sourceRevisions: rows("source_revisions"),
    objectives: rows("objectives"),
    episodes: rows("episodes"),
    attempts: rows("attempts"),
    evidenceRecords: rows("evidence_records"),
    instructionPlans: rows("instruction_plans"),
    assessmentSessions: rows("assessment_sessions")
  };
}

function canonicalCounts(sqlite: ReturnType<typeof createDatabase>["sqlite"], studyId: string) {
  const count = (table: string) => Number((sqlite.prepare(`SELECT count(*) AS count FROM ${table} WHERE study_id = ?`).get(studyId) as { count: number }).count);
  return {
    objectives: count("objectives"),
    attempts: count("attempts"),
    evidence: count("evidence_records"),
    plans: count("instruction_plans"),
    assessments: count("assessment_sessions")
  };
}
