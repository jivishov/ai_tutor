import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createDatabase } from "../db.js";
import { DeterministicIdGenerator, FakeClock, FakeOpenAIGateway } from "../infrastructure/fakes.js";
import { NodePrivateFileSystem } from "../infrastructure/node-file-system.js";
import { AttachmentCleanupService, credentialFingerprint } from "./cleanup-service.js";
import { AttachmentService, AttachmentValidationError } from "./attachment-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("private attachment lifecycle", () => {
  it("decodes and stages one image while exposing only an opaque DTO across restart", async () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = insertStudy(sqlite);
    const directory = await mkdtemp(join(tmpdir(), "atlas-attachment-"));
    const files = new NodePrivateFileSystem();
    const ids = new DeterministicIdGenerator();
    const clock = new FakeClock();
    const service = new AttachmentService(sqlite, files, ids, clock, directory);
    const png = await sharp({ create: { width: 320, height: 200, channels: 3, background: "#315d74" } }).png().toBuffer();
    const publicRef = await service.stageQuestionScreenshot(studyId, png);
    expect(publicRef).toMatchObject({ mediaKind: "question_screenshot", state: "staged", width: 320, height: 200 });
    expect(Object.keys(publicRef)).toEqual(["id", "mediaKind", "state", "width", "height"]);
    const privateRow = sqlite.prepare("SELECT local_path, sha256 FROM attachments WHERE id = ?").get(publicRef.id) as { local_path: string; sha256: string };
    expect((await readFile(privateRow.local_path)).byteLength).toBe(png.byteLength);
    expect(privateRow.sha256).toHaveLength(64);
    const restarted = new AttachmentService(sqlite, files, new DeterministicIdGenerator(), clock, directory);
    expect(restarted.getPublic(publicRef.id)).toEqual(publicRef);
    await expect(restarted.stageQuestionScreenshot(studyId, png)).rejects.toBeInstanceOf(AttachmentValidationError);
    sqlite.close();
  });

  it("rejects undecodable content and records private cleanup debt while deleting locally", async () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = insertStudy(sqlite);
    const directory = await mkdtemp(join(tmpdir(), "atlas-cleanup-"));
    const files = new NodePrivateFileSystem();
    const ids = new DeterministicIdGenerator();
    const clock = new FakeClock();
    const service = new AttachmentService(sqlite, files, ids, clock, directory);
    await expect(service.stageQuestionScreenshot(studyId, new TextEncoder().encode("not an image"))).rejects.toMatchObject({ code: "attachment_decode_failed" });
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#64735a" } }).png().toBuffer();
    const attachment = await service.stageQuestionScreenshot(studyId, png);
    const privateRow = sqlite.prepare("SELECT local_path FROM attachments WHERE id = ?").get(attachment.id) as { local_path: string };
    const apiKey = "sk-cleanup-secret-abcdefghijklmnopqrstuvwxyz";
    sqlite.prepare("INSERT INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at) VALUES (?, ?, 'openai', ?, ?, ?, ?)")
      .run(randomUUID(), attachment.id, "file-private-canary", credentialFingerprint(apiKey), "crop-a", clock.now().toISOString());
    sqlite.prepare("INSERT INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at) VALUES (?, ?, 'openai', ?, ?, ?, ?)")
      .run(randomUUID(), attachment.id, "file-private-canary-2", credentialFingerprint(apiKey), "crop-b", clock.now().toISOString());
    const gateway = new FakeOpenAIGateway();
    gateway.nextDeleteError = new Error("temporary");
    const cleanup = new AttachmentCleanupService(sqlite, files, gateway, ids, clock, () => apiKey);
    expect(await cleanup.remove(attachment.id)).toEqual({ localDeleted: true, remoteDeleted: false, cleanupPending: true });
    expect(gateway.deletions).toEqual(["file-private-canary", "file-private-canary-2"]);
    expect(await files.exists(privateRow.local_path)).toBe(false);
    await expect(cleanup.retryMatchingDebt("sk-wrong-key-abcdefghijklmnopqrstuvwxyz")).resolves.toBe(0);
    expect(await cleanup.retryMatchingDebt(apiKey)).toBe(1);
    expect((sqlite.prepare("SELECT count(*) AS count FROM cleanup_debt WHERE resolved_at IS NOT NULL").get() as { count: number }).count).toBe(1);
    sqlite.close();
  });
});

function insertStudy(sqlite: import("better-sqlite3").Database): string {
  const id = randomUUID();
  sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)")
    .run(id, "2026-07-14T00:00:00.000Z", "2026-07-14T00:00:00.000Z");
  return id;
}
