import type Database from "better-sqlite3";
import sharp from "sharp";
import { cropRegionSchema, type CropRegion } from "@atlas/contracts";
import type { PrivateFileSystem } from "../infrastructure/ports.js";

export type SourceRenditionDescriptor = {
  ref: string;
  width: number;
  height: number;
};

export type SourceRendition = {
  bytes: Uint8Array;
  mimeType: "image/png";
  width: number;
  height: number;
};

export class SourceRenditionService {
  constructor(private readonly sqlite: Database.Database, private readonly files: PrivateFileSystem) {}

  async describe(studyId: string, sourceRevisionId: string): Promise<SourceRenditionDescriptor> {
    const rendition = await this.render(studyId, sourceRevisionId);
    return {
      ref: `/api/studies/${studyId}/sources/${sourceRevisionId}/rendition`,
      width: rendition.width,
      height: rendition.height
    };
  }

  async render(studyId: string, sourceRevisionId: string): Promise<SourceRendition> {
    const row = this.sqlite.prepare(`
      SELECT sr.crop_json, a.local_path
      FROM source_revisions sr
      JOIN attachments a ON a.id = sr.attachment_id
      JOIN studies s ON s.id = sr.study_id
      WHERE sr.id = ?
        AND sr.study_id = ?
        AND sr.source_kind = 'screenshot'
        AND sr.confirmed_at IS NOT NULL
        AND sr.superseded_at IS NULL
        AND a.deleted_at IS NULL
        AND a.state NOT IN ('deleting', 'cleanup_pending')
        AND s.lifecycle <> 'deleted'
    `).get(sourceRevisionId, studyId) as RenditionRow | undefined;
    if (!row) throw new SourceRenditionNotFoundError();
    if (this.isWithheldForRetrieval(studyId, sourceRevisionId)) throw new SourceRenditionWithheldError();

    let privateBytes: Uint8Array;
    try {
      privateBytes = await this.files.read(row.local_path);
    } catch {
      throw new SourceRenditionNotFoundError();
    }

    try {
      const oriented = await sharp(privateBytes, { failOn: "warning", limitInputPixels: 25_000_000 })
        .rotate()
        .toBuffer({ resolveWithObject: true });
      const crop = row.crop_json ? cropRegionSchema.parse(JSON.parse(row.crop_json)) : null;
      const region = cropRegion(oriented.info.width, oriented.info.height, crop);
      const output = await sharp(oriented.data, { failOn: "warning", limitInputPixels: 25_000_000 })
        .extract(region)
        .png()
        .toBuffer({ resolveWithObject: true });
      return { bytes: output.data, mimeType: "image/png", width: output.info.width, height: output.info.height };
    } catch (error) {
      if (error instanceof SourceRenditionNotFoundError || error instanceof SourceRenditionWithheldError) throw error;
      throw new SourceRenditionNotFoundError();
    }
  }

  private isWithheldForRetrieval(studyId: string, sourceRevisionId: string): boolean {
    return Boolean(this.sqlite.prepare(`
      SELECT 1
      FROM assessment_sessions assessment
      JOIN instruction_plans plan ON plan.id = assessment.instruction_plan_id
      WHERE assessment.study_id = ?
        AND plan.source_revision_id = ?
        AND plan.superseded_at IS NULL
        AND assessment.review_number IS NOT NULL
        AND assessment.status NOT IN ('demonstrated_now', 'review_failed')
      LIMIT 1
    `).get(studyId, sourceRevisionId));
  }
}

export class SourceRenditionNotFoundError extends Error {
  readonly code = "source_rendition_not_found" as const;
  constructor() {
    super("The confirmed source rendition is unavailable.");
    this.name = "SourceRenditionNotFoundError";
  }
}

export class SourceRenditionWithheldError extends Error {
  readonly code = "source_rendition_withheld" as const;
  constructor() {
    super("The original source is temporarily withheld during uncued retrieval.");
    this.name = "SourceRenditionWithheldError";
  }
}

function cropRegion(width: number, height: number, crop: CropRegion | null): { left: number; top: number; width: number; height: number } {
  if (!crop) return { left: 0, top: 0, width, height };
  const left = Math.floor(width * crop.left / 100);
  const right = Math.floor(width * crop.right / 100);
  const top = Math.floor(height * crop.top / 100);
  const bottom = Math.floor(height * crop.bottom / 100);
  return {
    left,
    top,
    width: Math.max(1, width - left - right),
    height: Math.max(1, height - top - bottom)
  };
}

type RenditionRow = {
  crop_json: string | null;
  local_path: string;
};
