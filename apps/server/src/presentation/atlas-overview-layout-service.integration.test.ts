import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDefaultAtlasOverviewLayoutPreference } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { FakeClock } from "../infrastructure/fakes.js";
import { SqliteStudyTransactionBoundary } from "../persistence/sqlite-study-repository.js";
import {
  AtlasOverviewLayoutCommandConflictError,
  AtlasOverviewLayoutRevisionConflictError,
  AtlasOverviewLayoutService
} from "./atlas-overview-layout-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("independent Atlas Overview layout persistence", () => {
  it("revisions and idempotently replays layout without changing Flow or canonical learning state", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    const clock = new FakeClock();
    new SqliteStudyTransactionBoundary(sqlite).createStudy(studyId, clock.now().toISOString());
    const service = new AtlasOverviewLayoutService(sqlite, clock);
    expect(service.get(studyId)).toEqual({ layoutRevision: 0, preference: createDefaultAtlasOverviewLayoutPreference() });
    const request = {
      commandId: randomUUID(),
      expectedLayoutRevision: 0,
      operations: [
        { kind: "set_node_rect" as const, nodeId: "atlas:objective:current", rect: { x: 120, y: 80, width: 360, height: 160 } },
        { kind: "set_viewport" as const, viewport: { x: -140, y: 30, zoom: 0.85 } }
      ]
    };
    const first = service.patch(studyId, request);
    expect(service.patch(studyId, structuredClone(request))).toEqual(first);
    expect(() => service.patch(studyId, { ...request, operations: [{ kind: "reset_layout" }] })).toThrow(AtlasOverviewLayoutCommandConflictError);
    expect(sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId)).toEqual({ version: 0 });
    for (const table of ["domain_events", "outbox", "evidence_records", "attempts", "flow_layout_commands", "flow_layout_preferences", "atlas_layout_preferences"]) {
      expect((sqlite.prepare(`SELECT count(*) AS count FROM ${table} WHERE study_id = ?`).get(studyId) as { count: number }).count).toBe(0);
    }
    expect((sqlite.prepare("SELECT count(*) AS count FROM atlas_overview_layout_commands WHERE study_id = ?").get(studyId) as { count: number }).count).toBe(1);
    sqlite.close();
  });

  it("returns the current envelope on conflict, sanitizes corrupt rows, clamps extremes, bounds nodes, and resets atomically", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    const clock = new FakeClock();
    new SqliteStudyTransactionBoundary(sqlite).createStudy(studyId, clock.now().toISOString());
    const service = new AtlasOverviewLayoutService(sqlite, clock);
    const operations = Array.from({ length: 500 }, (_, index) => ({
      kind: "set_node_rect" as const,
      nodeId: `atlas:instruction:${index}`,
      rect: { x: index === 0 ? 9_000_000 : index, y: index === 0 ? -9_000_000 : index, width: index === 0 ? 9_000 : 240, height: index === 0 ? 1 : 120 }
    }));
    const first = service.patch(studyId, { commandId: randomUUID(), expectedLayoutRevision: 0, operations });
    expect(Object.keys(first.preference.nodeRects)).toHaveLength(500);
    expect(first.preference.nodeRects["atlas:instruction:0"]).toEqual({ x: 1_000_000, y: -1_000_000, width: 1_200, height: 88 });
    try {
      service.patch(studyId, { commandId: randomUUID(), expectedLayoutRevision: 0, operations: [{ kind: "reset_layout" }] });
      throw new Error("Expected an Atlas Overview layout revision conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(AtlasOverviewLayoutRevisionConflictError);
      expect((error as AtlasOverviewLayoutRevisionConflictError).current).toEqual(first);
    }
    sqlite.prepare("UPDATE atlas_overview_layout_preferences SET node_rects_json = '{broken', viewport_json = 'null' WHERE study_id = ?").run(studyId);
    expect(service.get(studyId)).toEqual({ layoutRevision: 1, preference: createDefaultAtlasOverviewLayoutPreference() });
    expect(service.patch(studyId, { commandId: randomUUID(), expectedLayoutRevision: 1, operations: [{ kind: "reset_layout" }] }))
      .toEqual({ layoutRevision: 2, preference: createDefaultAtlasOverviewLayoutPreference() });
    sqlite.close();
  });
});
