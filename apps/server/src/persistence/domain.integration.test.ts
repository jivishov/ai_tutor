import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDatabase } from "../db.js";
import { StaleStudyVersionError } from "../domain/repository.js";
import { SqliteStudyTransactionBoundary } from "./sqlite-study-repository.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("domain persistence", () => {
  it("applies every migration to a clean database", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    migrate(db, { migrationsFolder });
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(({ name }) => name);
    for (const required of [
      "studies", "source_revisions", "objectives", "episodes", "attempts", "evidence_records", "domain_events", "outbox", "jobs",
      "attachments", "provider_handles", "cleanup_debt", "retention_schedule", "resources", "generated_artifacts", "atlas_layout_preferences"
    ]) expect(tables).toContain(required);
    sqlite.close();
  });

  it("persists presentation metadata only, never semantic Flow nodes", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const columns = (sqlite.prepare("PRAGMA table_info(atlas_layout_preferences)").all() as Array<{ name: string }>).map(({ name }) => name);
    expect(columns).toEqual([
      "study_id", "node_positions_json", "collapsed_node_ids_json", "selected_view", "viewport_json", "updated_at",
      "selected_route", "collapsed_region_ids_json", "reduced_motion", "focus_state_json"
    ]);
    expect(columns.join(" ")).not.toMatch(/objective|evidence|node_content|edge/);
    sqlite.close();
  });

  it("increments exactly once and rejects stale expected versions before mutation", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const repository = new SqliteStudyTransactionBoundary(sqlite);
    const studyId = randomUUID();
    repository.createStudy(studyId, "2026-07-14T00:00:00.000Z");
    const first = repository.applyAtVersion(studyId, 0, randomUUID(), ({ nextVersion }) => nextVersion);
    expect(first).toEqual({ value: 1, nextVersion: 1 });

    let staleCallbackRan = false;
    expect(() => repository.applyAtVersion(studyId, 0, randomUUID(), () => { staleCallbackRan = true; })).toThrow(StaleStudyVersionError);
    expect(staleCallbackRan).toBe(false);
    expect((sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId) as { version: number }).version).toBe(1);
    sqlite.close();
  });
});
