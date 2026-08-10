import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { buildServer } from "../app.js";
import { createDatabase } from "../db.js";
import type { PrivateFileSystem } from "../infrastructure/ports.js";
import { SourceRenditionNotFoundError, SourceRenditionService } from "./source-rendition-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("confirmed screenshot rendition boundary", () => {
  it("serves only the owned confirmed crop with stripped metadata and defensive headers", async () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    const otherStudyId = randomUUID();
    const sourceRevisionId = randomUUID();
    const attachmentId = randomUUID();
    const now = "2026-07-14T12:00:00.000Z";
    sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'diagnosing', ?, ?)").run(studyId, now, now);
    sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)").run(otherStudyId, now, now);
    const privatePath = "C:\\private\\PRIVATE-RENDITION-CANARY.image";
    const original = await sharp({ create: { width: 100, height: 80, channels: 3, background: "#315d74" } })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: "PRIVATE-METADATA-CANARY" } } })
      .toBuffer();
    const files = new MemoryPrivateFileSystem(new Map([[privatePath, original]]));
    sqlite.prepare("INSERT INTO attachments (id, study_id, media_kind, state, local_path, sha256, detected_mime, byte_size, width, height, created_at) VALUES (?, ?, 'question_screenshot', 'staged', ?, ?, 'image/jpeg', ?, 100, 80, ?)")
      .run(attachmentId, studyId, privatePath, "f".repeat(64), original.byteLength, now);
    sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, attachment_id, transcription, question_candidates_json, selected_question, learner_goal, crop_json, analysis_status, confirmed_at, created_at) VALUES (?, ?, 1, 'screenshot', ?, 'Confirmed text', '[]', 'What relationship is preserved?', 'Explain why it is preserved.', ?, 'ready', ?, ?)")
      .run(sourceRevisionId, studyId, attachmentId, JSON.stringify({ top: 25, right: 25, bottom: 25, left: 25 }), now, now);

    const service = new SourceRenditionService(sqlite, files);
    const rendition = await service.render(studyId, sourceRevisionId);
    expect(rendition).toMatchObject({ mimeType: "image/png", width: 50, height: 40 });
    expect(Buffer.from(rendition.bytes).equals(original)).toBe(false);
    const metadata = await sharp(rendition.bytes).metadata();
    expect(metadata.format).toBe("png");
    expect(metadata.exif).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(JSON.stringify(metadata)).not.toContain("PRIVATE-METADATA-CANARY");
    expect(await service.describe(studyId, sourceRevisionId)).toEqual({
      ref: `/api/studies/${studyId}/sources/${sourceRevisionId}/rendition`, width: 50, height: 40
    });
    await expect(service.render(otherStudyId, sourceRevisionId)).rejects.toBeInstanceOf(SourceRenditionNotFoundError);

    const app = await buildServer({ serveWeb: false, dependencies: { sqlite, files } });
    const response = await app.inject({ method: "GET", url: `/api/studies/${studyId}/sources/${sourceRevisionId}/rendition` });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/png");
    expect(response.headers["content-disposition"]).toBe('inline; filename="confirmed-question.png"');
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body).not.toContain(privatePath);
    expect(response.body).not.toContain("f".repeat(64));
    const denied = await app.inject({ method: "GET", url: `/api/studies/${otherStudyId}/sources/${sourceRevisionId}/rendition` });
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toContain(privatePath);
    const objectiveId = randomUUID();
    const episodeId = randomUUID();
    const planId = randomUUID();
    sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, '{}', 'target', 'required', 'demonstrated_now', 'review_due_1', ?, ?)")
      .run(objectiveId, studyId, sourceRevisionId, now, now);
    sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'checking', 1, ?)")
      .run(episodeId, studyId, objectiveId, now);
    sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'target_instruction', 'fixture', 'Fixture plan', 'complete', ?, ?)")
      .run(planId, studyId, sourceRevisionId, objectiveId, episodeId, now, now);
    sqlite.prepare("INSERT INTO assessment_sessions (id, study_id, objective_id, instruction_plan_id, review_number, episode_id, blueprint_json, status, round_number, items_answered_this_round, remediation_cycle_count, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, '{}', 'active', 2, 0, 0, 'guided', ?, ?)")
      .run(randomUUID(), studyId, objectiveId, planId, episodeId, now, now);
    const withheld = await app.inject({ method: "GET", url: `/api/studies/${studyId}/sources/${sourceRevisionId}/rendition` });
    expect(withheld.statusCode).toBe(403);
    expect(withheld.body).not.toContain("What relationship is preserved?");
    expect(withheld.body).not.toContain("Explain why it is preserved.");
    sqlite.prepare("UPDATE assessment_sessions SET status = 'demonstrated_now' WHERE study_id = ?").run(studyId);
    expect((await app.inject({ method: "GET", url: `/api/studies/${studyId}/sources/${sourceRevisionId}/rendition` })).statusCode).toBe(200);
    sqlite.prepare("UPDATE attachments SET deleted_at = ? WHERE id = ?").run(now, attachmentId);
    expect((await app.inject({ method: "GET", url: `/api/studies/${studyId}/sources/${sourceRevisionId}/rendition` })).statusCode).toBe(404);
    await app.close();
  });
});

class MemoryPrivateFileSystem implements PrivateFileSystem {
  constructor(private readonly entries: Map<string, Uint8Array>) {}
  async write(path: string, bytes: Uint8Array): Promise<void> { this.entries.set(path, bytes); }
  async read(path: string): Promise<Uint8Array> {
    const bytes = this.entries.get(path);
    if (!bytes) throw new Error("missing");
    return bytes;
  }
  async remove(path: string): Promise<void> { this.entries.delete(path); }
  async exists(path: string): Promise<boolean> { return this.entries.has(path); }
  async ensureDirectory(): Promise<void> {}
}
