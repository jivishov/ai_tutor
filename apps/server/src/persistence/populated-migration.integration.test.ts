import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { checkpointAndTruncateWal, createDatabase } from "../db.js";

const currentMigrations = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("populated Cycle 10 archive upgrade", () => {
  it("upgrades a populated 0013 archive without replacing or merging canonical rows", async () => {
    const root = await mkdtemp(join(tmpdir(), "atlas-cycle10-upgrade-"));
    const oldMigrations = resolve(root, "cycle10-migrations");
    await mkdir(resolve(oldMigrations, "meta"), { recursive: true });
    const migrationNames = await readdir(currentMigrations);
    for (let index = 0; index <= 13; index += 1) {
      const prefix = String(index).padStart(4, "0");
      const name = migrationNames.find((candidate) => candidate.startsWith(prefix));
      if (!name) throw new Error(`Missing migration ${prefix}`);
      await copyFile(resolve(currentMigrations, name), resolve(oldMigrations, basename(name)));
    }
    const journal = JSON.parse(await readFile(resolve(currentMigrations, "meta/_journal.json"), "utf8")) as { version: string; dialect: string; entries: Array<{ idx: number }> };
    await writeFile(resolve(oldMigrations, "meta/_journal.json"), `${JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= 13) }, null, 2)}\n`);

    const databaseFile = resolve(root, "atlas.db");
    const first = createDatabase(databaseFile);
    migrate(first.db, { migrationsFolder: oldMigrations });
    const studyId = randomUUID();
    const now = "2026-07-15T03:45:00.000Z";
    first.sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, confirmed_question, created_at, updated_at) VALUES (?, 10, 'active', 'teaching', 'Cycle 10 learner goal', 'Cycle 10 confirmed question', ?, ?)").run(studyId, now, now);
    first.sqlite.prepare("INSERT INTO flow_layout_preferences (study_id, schema_version, layout_revision, node_rects_json, viewport_json, collapsed_region_ids_json, updated_at) VALUES (?, 'flow-layout.v1', 7, '{}', '{\"x\":10,\"y\":20,\"zoom\":1}', '[]', ?)").run(studyId, now);
    first.sqlite.prepare("INSERT INTO flow_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, '{\"layoutRevision\":6}', '{\"layoutRevision\":7}', ?)").run(randomUUID(), studyId, now);
    checkpointAndTruncateWal(first.sqlite);
    first.sqlite.close();

    const upgraded = createDatabase(databaseFile);
    migrate(upgraded.db, { migrationsFolder: currentMigrations });
    expect(upgraded.sqlite.prepare("SELECT version, lifecycle, episode_phase, learner_goal, confirmed_question FROM studies WHERE id = ?").get(studyId)).toEqual({
      version: 10,
      lifecycle: "active",
      episode_phase: "teaching",
      learner_goal: "Cycle 10 learner goal",
      confirmed_question: "Cycle 10 confirmed question"
    });
    expect(upgraded.sqlite.prepare("SELECT layout_revision FROM flow_layout_preferences WHERE study_id = ?").get(studyId)).toEqual({ layout_revision: 7 });
    expect(upgraded.sqlite.prepare("SELECT count(*) AS count FROM flow_layout_commands WHERE study_id = ?").get(studyId)).toEqual({ count: 1 });
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'private_data_files'").get()).toEqual({ name: "private_data_files" });
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'coach_exchanges'").get()).toEqual({ name: "coach_exchanges" });
    expect(upgraded.sqlite.prepare("SELECT max(created_at) AS latest FROM __drizzle_migrations").get()).toEqual({ latest: 1_784_498_400_000 });
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'atlas_overview_layout_preferences'").get()).toEqual({ name: "atlas_overview_layout_preferences" });
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'atlas_overview_layout_commands'").get()).toEqual({ name: "atlas_overview_layout_commands" });
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'resource_explorations'").get()).toEqual({ name: "resource_explorations" });
    expect((upgraded.sqlite.prepare("PRAGMA table_info(resource_explorations)").all() as Array<{ name: string }>).map((column) => column.name)).toEqual([
      "id", "study_id", "objective_id", "command_id", "source_study_version", "status", "unavailable_reason",
      "normalized_topic", "candidate_set_json", "search_job_id", "synthesis_job_id", "result_count", "is_complete",
      "public_message", "created_at", "updated_at"
    ]);
    expect((upgraded.sqlite.prepare("PRAGMA foreign_key_list(resource_explorations)").all() as Array<{ from: string; table: string; on_delete: string }>)
      .map(({ from, table, on_delete }) => ({ from, table, on_delete })).sort((left, right) => left.from.localeCompare(right.from))).toEqual([
      { from: "objective_id", table: "objectives", on_delete: "CASCADE" },
      { from: "search_job_id", table: "jobs", on_delete: "SET NULL" },
      { from: "study_id", table: "studies", on_delete: "CASCADE" },
      { from: "synthesis_job_id", table: "jobs", on_delete: "SET NULL" }
    ]);
    expect((upgraded.sqlite.prepare("PRAGMA index_list(resource_explorations)").all() as Array<{ name: string }>).map((index) => index.name).sort()).toEqual([
      "resource_explorations_command_idx",
      "resource_explorations_study_updated_idx",
      "sqlite_autoindex_resource_explorations_1"
    ]);
    expect((upgraded.sqlite.prepare("PRAGMA table_info(resources)").all() as Array<{ name: string }>).map((column) => column.name)).toEqual(expect.arrayContaining([
      "exploration_id", "role", "position", "resource_kind", "description", "availability_checked_at"
    ]));
    const sourceRevisionId = randomUUID();
    const objectiveId = randomUUID();
    const explorationId = randomUUID();
    upgraded.sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, question_candidates_json, analysis_status, created_at) VALUES (?, ?, 1, 'text', '[]', 'ready', ?)")
      .run(sourceRevisionId, studyId, now);
    upgraded.sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, '{}', 'target', 'required', 'unassessed', 'not_scheduled', ?, ?)")
      .run(objectiveId, studyId, sourceRevisionId, now, now);
    upgraded.sqlite.prepare(`INSERT INTO resource_explorations
      (id, study_id, objective_id, command_id, source_study_version, status, unavailable_reason, normalized_topic, result_count, is_complete, public_message, created_at, updated_at)
      VALUES (?, ?, ?, ?, 10, 'unavailable', 'model_unavailable', 'bounded topic', 0, 0, 'Resources are unavailable.', ?, ?)`)
      .run(explorationId, studyId, objectiveId, randomUUID(), now, now);
    expect(upgraded.sqlite.prepare("SELECT status, unavailable_reason FROM resource_explorations WHERE id = ?").get(explorationId)).toEqual({
      status: "unavailable",
      unavailable_reason: "model_unavailable"
    });
    upgraded.sqlite.close();
  });
});
