import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDefaultFlowLayoutPreference } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { FakeClock } from "../infrastructure/fakes.js";
import { SqliteStudyTransactionBoundary } from "../persistence/sqlite-study-repository.js";
import {
  FlowLayoutCommandConflictError,
  FlowLayoutRevisionConflictError,
  FlowLayoutService
} from "./flow-layout-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("presentation-only Flow layout persistence", () => {
  it("revisions and replays layout batches without touching canonical state, events, evidence, or outbox", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    const clock = new FakeClock();
    new SqliteStudyTransactionBoundary(sqlite).createStudy(studyId, clock.now().toISOString());
    const service = new FlowLayoutService(sqlite, clock);
    expect(service.get(studyId)).toEqual({ layoutRevision: 0, preference: createDefaultFlowLayoutPreference() });
    const commandId = randomUUID();
    const request = {
      commandId,
      expectedLayoutRevision: 0,
      operations: [
        { kind: "set_node_rect" as const, nodeId: "instruction:current", rect: { x: 120, y: 80, width: 620, height: 500 } },
        { kind: "set_node_sizing" as const, nodeId: "instruction:current", mode: "manual" as const },
        { kind: "set_viewport" as const, viewport: { x: -140, y: 30, zoom: 0.85 } }
      ]
    };
    const first = service.patch(studyId, request);
    expect(first).toMatchObject({ layoutRevision: 1, preference: { nodeRects: { "instruction:current": request.operations[0]!.rect }, manualSizedNodeIds: ["instruction:current"], viewport: request.operations[2]!.viewport } });
    expect(JSON.parse((sqlite.prepare("SELECT node_rects_json FROM flow_layout_preferences WHERE study_id = ?").get(studyId) as { node_rects_json: string }).node_rects_json)).toMatchObject({ schemaVersion: "flow-layout-geometry.v1", manualSizedNodeIds: ["instruction:current"] });
    expect(service.patch(studyId, structuredClone(request))).toEqual(first);
    expect(() => service.patch(studyId, { ...request, operations: [{ kind: "reset_layout" }] })).toThrow(FlowLayoutCommandConflictError);
    expect((sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId) as { version: number }).version).toBe(0);
    for (const table of ["domain_events", "outbox", "evidence_records", "attempts"]) {
      expect((sqlite.prepare(`SELECT count(*) AS count FROM ${table} WHERE study_id = ?`).get(studyId) as { count: number }).count).toBe(0);
    }
    expect((sqlite.prepare("SELECT count(*) AS count FROM flow_layout_commands WHERE study_id = ?").get(studyId) as { count: number }).count).toBe(1);
    sqlite.close();
  });

  it("returns the current envelope on revision conflict, safely defaults corrupt JSON, clamps extremes, and resets", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    const clock = new FakeClock();
    new SqliteStudyTransactionBoundary(sqlite).createStudy(studyId, clock.now().toISOString());
    const service = new FlowLayoutService(sqlite, clock);
    const first = service.patch(studyId, {
      commandId: randomUUID(), expectedLayoutRevision: 0,
      operations: [{ kind: "set_node_rect", nodeId: "trailhead:source", rect: { x: 9_000_000, y: -9_000_000, width: 99_000, height: 1 } }]
    });
    expect(first.preference.nodeRects["trailhead:source"]).toEqual({ x: 1_000_000, y: -1_000_000, width: 2_400, height: 96 });
    sqlite.prepare("UPDATE flow_layout_preferences SET node_rects_json = ? WHERE study_id = ?").run(JSON.stringify(first.preference.nodeRects), studyId);
    expect(service.get(studyId).preference).toMatchObject({ nodeRects: first.preference.nodeRects, manualSizedNodeIds: [] });
    try {
      service.patch(studyId, { commandId: randomUUID(), expectedLayoutRevision: 0, operations: [{ kind: "reset_layout" }] });
      throw new Error("Expected a layout revision conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(FlowLayoutRevisionConflictError);
      expect((error as FlowLayoutRevisionConflictError).current).toEqual(first);
    }
    sqlite.prepare("UPDATE flow_layout_preferences SET node_rects_json = '{broken', viewport_json = 'null' WHERE study_id = ?").run(studyId);
    expect(service.get(studyId)).toEqual({ layoutRevision: 1, preference: createDefaultFlowLayoutPreference() });
    const reset = service.patch(studyId, { commandId: randomUUID(), expectedLayoutRevision: 1, operations: [{ kind: "reset_layout" }] });
    expect(reset).toEqual({ layoutRevision: 2, preference: createDefaultFlowLayoutPreference() });
    sqlite.close();
  });
});
