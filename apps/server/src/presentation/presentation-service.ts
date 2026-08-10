import type Database from "better-sqlite3";
import {
  createDefaultPresentationPreference,
  presentationPreferenceEnvelopeSchema,
  presentationPreferenceSchema,
  updatePresentationPreferenceRequestSchema,
  type PresentationPreferenceEnvelope
} from "@atlas/contracts";
import type { Clock } from "../infrastructure/ports.js";
import { IntakeNotFoundError } from "../intake/intake-service.js";

export class PresentationService {
  constructor(private readonly sqlite: Database.Database, private readonly clock: Clock) {}

  get(studyId: string): PresentationPreferenceEnvelope | null {
    this.requireStudy(studyId);
    const row = this.sqlite.prepare("SELECT * FROM presentation_preferences WHERE study_id = ?").get(studyId) as PresentationRow | undefined;
    return row ? envelopeFromRow(row) : null;
  }

  update(studyId: string, rawInput: unknown): PresentationPreferenceEnvelope {
    const input = updatePresentationPreferenceRequestSchema.parse(rawInput);
    const requestJson = stableJson(input);
    return this.sqlite.transaction(() => {
      this.requireStudy(studyId);
      const prior = this.sqlite.prepare("SELECT study_id, request_json, response_json FROM presentation_preference_commands WHERE command_id = ?")
        .get(input.commandId) as PresentationCommandRow | undefined;
      if (prior) {
        if (prior.study_id !== studyId || prior.request_json !== requestJson) throw new PresentationCommandConflictError();
        return presentationPreferenceEnvelopeSchema.parse(JSON.parse(prior.response_json));
      }

      const current = this.get(studyId) ?? { presentationRevision: 0, preference: createDefaultPresentationPreference() };
      if (input.expectedPresentationRevision !== null && input.expectedPresentationRevision !== current.presentationRevision) {
        throw new PresentationRevisionConflictError(current);
      }
      const preference = presentationPreferenceSchema.parse(input.preference);
      const next = presentationPreferenceEnvelopeSchema.parse({ presentationRevision: current.presentationRevision + 1, preference });
      const now = this.clock.now().toISOString();
      this.sqlite.prepare(`
        INSERT INTO presentation_preferences (
          study_id, schema_version, presentation_revision, selected_route, selected_projection, reduced_motion, updated_at
        ) VALUES (?, 'presentation-preference.v1', ?, ?, ?, ?, ?)
        ON CONFLICT(study_id) DO UPDATE SET
          schema_version = excluded.schema_version,
          presentation_revision = excluded.presentation_revision,
          selected_route = excluded.selected_route,
          selected_projection = excluded.selected_projection,
          reduced_motion = excluded.reduced_motion,
          updated_at = excluded.updated_at
      `).run(studyId, next.presentationRevision, preference.selectedRoute, preference.selectedProjection, preference.reducedMotion ? 1 : 0, now);
      this.sqlite.prepare("INSERT INTO presentation_preference_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(input.commandId, studyId, requestJson, JSON.stringify(next), now);
      return next;
    }).immediate();
  }

  private requireStudy(studyId: string): void {
    const study = this.sqlite.prepare("SELECT id FROM studies WHERE id = ? AND lifecycle <> 'deleted'").get(studyId);
    if (!study) throw new IntakeNotFoundError("study");
  }
}

export class PresentationRevisionConflictError extends Error {
  readonly code = "presentation_revision_conflict" as const;
  constructor(readonly current: PresentationPreferenceEnvelope) {
    super("The presentation choice changed in another view.");
    this.name = "PresentationRevisionConflictError";
  }
}

export class PresentationCommandConflictError extends Error {
  readonly code = "presentation_command_conflict" as const;
  constructor() {
    super("This presentation command identifier was already used with a different payload.");
    this.name = "PresentationCommandConflictError";
  }
}

function envelopeFromRow(row: PresentationRow): PresentationPreferenceEnvelope {
  return presentationPreferenceEnvelopeSchema.parse({
    presentationRevision: row.presentation_revision,
    preference: {
      selectedRoute: row.selected_route,
      selectedProjection: row.selected_projection,
      reducedMotion: Boolean(row.reduced_motion)
    }
  });
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

type PresentationRow = {
  presentation_revision: number;
  selected_route: string;
  selected_projection: string;
  reduced_motion: number;
};

type PresentationCommandRow = { study_id: string; request_json: string; response_json: string };
