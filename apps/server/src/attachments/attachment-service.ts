import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import type Database from "better-sqlite3";
import sharp from "sharp";
import type { PublicAttachmentRef } from "@atlas/contracts";
import type { Clock, IdGenerator, PrivateFileSystem } from "../infrastructure/ports.js";

const maximumBytes = 10 * 1024 * 1024;
const maximumDimension = 8_192;
const maximumPixels = 25_000_000;
const allowedFormats = new Set(["jpeg", "png", "webp"]);

export class AttachmentService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly files: PrivateFileSystem,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly baseDirectory: string
  ) {}

  async stageQuestionScreenshot(studyId: string, bytes: Uint8Array): Promise<PublicAttachmentRef> {
    if (bytes.byteLength === 0 || bytes.byteLength > maximumBytes) throw new AttachmentValidationError("attachment_size_invalid");
    const existing = this.sqlite.prepare("SELECT count(*) AS count FROM attachments WHERE study_id = ? AND deleted_at IS NULL").get(studyId) as { count: number };
    if (existing.count >= 1) throw new AttachmentValidationError("one_attachment_limit");

    let metadata: sharp.Metadata;
    try {
      const decoder = sharp(bytes, { failOn: "warning", limitInputPixels: maximumPixels });
      metadata = await decoder.metadata();
      await decoder.clone().rotate().resize(1, 1, { fit: "fill" }).toBuffer();
    } catch {
      throw new AttachmentValidationError("attachment_decode_failed");
    }
    if (!metadata.format || !allowedFormats.has(metadata.format) || !metadata.width || !metadata.height) throw new AttachmentValidationError("attachment_type_invalid");
    if (metadata.width > maximumDimension || metadata.height > maximumDimension || metadata.width * metadata.height > maximumPixels) {
      throw new AttachmentValidationError("attachment_dimensions_invalid");
    }

    const id = this.ids.next();
    const path = safeAttachmentPath(this.baseDirectory, id);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const timestamp = this.clock.now().toISOString();
    await this.files.ensureDirectory(this.baseDirectory);
    await this.files.write(path, bytes);
    try {
      this.sqlite.prepare(
        "INSERT INTO attachments (id, study_id, media_kind, state, local_path, sha256, detected_mime, byte_size, width, height, created_at) VALUES (?, ?, 'question_screenshot', 'staged', ?, ?, ?, ?, ?, ?, ?)"
      ).run(id, studyId, path, digest, `image/${metadata.format}`, bytes.byteLength, metadata.width, metadata.height, timestamp);
    } catch (error) {
      await this.files.remove(path);
      throw error;
    }
    return { id, mediaKind: "question_screenshot", state: "staged", width: metadata.width, height: metadata.height };
  }

  getPublic(id: string): PublicAttachmentRef | null {
    const row = this.sqlite.prepare("SELECT id, media_kind, state, width, height FROM attachments WHERE id = ? AND deleted_at IS NULL").get(id) as { id: string; media_kind: "question_screenshot"; state: PublicAttachmentRef["state"]; width: number | null; height: number | null } | undefined;
    return row ? { id: row.id, mediaKind: row.media_kind, state: row.state, width: row.width, height: row.height } : null;
  }
}

export class AttachmentValidationError extends Error {
  constructor(readonly code: string) { super(code); this.name = "AttachmentValidationError"; }
}

function safeAttachmentPath(baseDirectory: string, id: string): string {
  const base = resolve(baseDirectory);
  const path = resolve(base, `${id}.image`);
  if (!path.startsWith(`${base}${sep}`)) throw new AttachmentValidationError("attachment_path_invalid");
  return path;
}
