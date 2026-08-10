import type Database from "better-sqlite3";
import {
  atlasOverviewLayoutEnvelopeSchema,
  atlasOverviewLayoutPreferenceSchema,
  createDefaultAtlasOverviewLayoutPreference,
  patchAtlasOverviewLayoutRequestSchema,
  type AtlasOverviewLayoutEnvelope,
  type AtlasOverviewLayoutOperation,
  type AtlasOverviewLayoutPreference,
  type AtlasOverviewNodeRect
} from "@atlas/contracts";
import type { Clock } from "../infrastructure/ports.js";
import { IntakeNotFoundError } from "../intake/intake-service.js";

const maximumWorldCoordinate = 1_000_000;
const minimumNodeWidth = 144;
const maximumNodeWidth = 1_200;
const minimumNodeHeight = 88;
const maximumNodeHeight = 1_200;
const minimumZoom = 0.1;
const maximumZoom = 4;

export class AtlasOverviewLayoutService {
  constructor(private readonly sqlite: Database.Database, private readonly clock: Clock) {}

  get(studyId: string): AtlasOverviewLayoutEnvelope {
    this.requireStudy(studyId);
    return envelopeFromRow(this.sqlite.prepare("SELECT * FROM atlas_overview_layout_preferences WHERE study_id = ?").get(studyId) as AtlasOverviewLayoutRow | undefined);
  }

  patch(studyId: string, rawInput: unknown): AtlasOverviewLayoutEnvelope {
    const input = patchAtlasOverviewLayoutRequestSchema.parse(rawInput);
    const requestJson = stableJson(input);
    return this.sqlite.transaction(() => {
      this.requireStudy(studyId);
      const prior = this.sqlite.prepare("SELECT study_id, request_json, response_json FROM atlas_overview_layout_commands WHERE command_id = ?")
        .get(input.commandId) as AtlasOverviewLayoutCommandRow | undefined;
      if (prior) {
        if (prior.study_id !== studyId || prior.request_json !== requestJson) throw new AtlasOverviewLayoutCommandConflictError();
        return atlasOverviewLayoutEnvelopeSchema.parse(JSON.parse(prior.response_json));
      }

      const current = envelopeFromRow(this.sqlite.prepare("SELECT * FROM atlas_overview_layout_preferences WHERE study_id = ?").get(studyId) as AtlasOverviewLayoutRow | undefined);
      if (current.layoutRevision !== input.expectedLayoutRevision) throw new AtlasOverviewLayoutRevisionConflictError(current);
      const next = atlasOverviewLayoutEnvelopeSchema.parse({
        layoutRevision: current.layoutRevision + 1,
        preference: applyOperations(current.preference, input.operations)
      });
      const now = this.clock.now().toISOString();
      this.sqlite.prepare(`
        INSERT INTO atlas_overview_layout_preferences (
          study_id, schema_version, layout_revision, node_rects_json, viewport_json, collapsed_region_ids_json, focused_node_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(study_id) DO UPDATE SET
          schema_version = excluded.schema_version,
          layout_revision = excluded.layout_revision,
          node_rects_json = excluded.node_rects_json,
          viewport_json = excluded.viewport_json,
          collapsed_region_ids_json = excluded.collapsed_region_ids_json,
          focused_node_id = excluded.focused_node_id,
          updated_at = excluded.updated_at
      `).run(
        studyId,
        next.preference.schemaVersion,
        next.layoutRevision,
        JSON.stringify(next.preference.nodeRects),
        JSON.stringify(next.preference.viewport),
        JSON.stringify(next.preference.collapsedRegionIds),
        next.preference.focusedNodeId,
        now
      );
      this.sqlite.prepare("INSERT INTO atlas_overview_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(input.commandId, studyId, requestJson, JSON.stringify(next), now);
      return next;
    }).immediate();
  }

  private requireStudy(studyId: string): void {
    const study = this.sqlite.prepare("SELECT id FROM studies WHERE id = ? AND lifecycle <> 'deleted'").get(studyId);
    if (!study) throw new IntakeNotFoundError("study");
  }
}

export class AtlasOverviewLayoutRevisionConflictError extends Error {
  readonly code = "atlas_overview_layout_revision_conflict" as const;
  constructor(readonly current: AtlasOverviewLayoutEnvelope) {
    super("The Atlas Overview layout changed in another presentation action.");
    this.name = "AtlasOverviewLayoutRevisionConflictError";
  }
}

export class AtlasOverviewLayoutCommandConflictError extends Error {
  readonly code = "atlas_overview_layout_command_conflict" as const;
  constructor() {
    super("This Atlas Overview layout command identifier was already used with a different payload.");
    this.name = "AtlasOverviewLayoutCommandConflictError";
  }
}

function envelopeFromRow(row: AtlasOverviewLayoutRow | undefined): AtlasOverviewLayoutEnvelope {
  if (!row) return { layoutRevision: 0, preference: createDefaultAtlasOverviewLayoutPreference() };
  return atlasOverviewLayoutEnvelopeSchema.parse({ layoutRevision: safeRevision(row.layout_revision), preference: preferenceFromRow(row) });
}

function preferenceFromRow(row: AtlasOverviewLayoutRow): AtlasOverviewLayoutPreference {
  try {
    const parsed = atlasOverviewLayoutPreferenceSchema.safeParse({
      schemaVersion: row.schema_version,
      nodeRects: JSON.parse(row.node_rects_json),
      viewport: JSON.parse(row.viewport_json),
      collapsedRegionIds: JSON.parse(row.collapsed_region_ids_json),
      focusedNodeId: row.focused_node_id
    });
    return parsed.success ? normalizePreference(parsed.data) : createDefaultAtlasOverviewLayoutPreference();
  } catch {
    return createDefaultAtlasOverviewLayoutPreference();
  }
}

function applyOperations(current: AtlasOverviewLayoutPreference, operations: AtlasOverviewLayoutOperation[]): AtlasOverviewLayoutPreference {
  let preference = normalizePreference(current);
  for (const operation of operations) {
    if (operation.kind === "reset_layout") preference = createDefaultAtlasOverviewLayoutPreference();
    else if (operation.kind === "set_node_rect") {
      const nodeRects = { ...preference.nodeRects, [operation.nodeId]: normalizeRect(operation.rect) };
      preference = { ...preference, nodeRects: Object.fromEntries(Object.entries(nodeRects).slice(-500)) };
    }
    else if (operation.kind === "set_viewport") preference = { ...preference, viewport: normalizeViewport(operation.viewport) };
    else if (operation.kind === "set_collapsed_regions") preference = { ...preference, collapsedRegionIds: unique(operation.collapsedRegionIds).slice(0, 24) };
    else preference = { ...preference, focusedNodeId: operation.focusedNodeId };
  }
  return atlasOverviewLayoutPreferenceSchema.parse(preference);
}

function normalizePreference(preference: AtlasOverviewLayoutPreference): AtlasOverviewLayoutPreference {
  return atlasOverviewLayoutPreferenceSchema.parse({
    schemaVersion: "atlas-overview-layout.v1",
    nodeRects: Object.fromEntries(Object.entries(preference.nodeRects).slice(0, 500).map(([id, rect]) => [id, normalizeRect(rect)])),
    viewport: normalizeViewport(preference.viewport),
    collapsedRegionIds: unique(preference.collapsedRegionIds).slice(0, 24),
    focusedNodeId: preference.focusedNodeId
  });
}

function normalizeRect(rect: AtlasOverviewNodeRect): AtlasOverviewNodeRect {
  return {
    x: clamp(rect.x, -maximumWorldCoordinate, maximumWorldCoordinate),
    y: clamp(rect.y, -maximumWorldCoordinate, maximumWorldCoordinate),
    width: clamp(rect.width, minimumNodeWidth, maximumNodeWidth),
    height: clamp(rect.height, minimumNodeHeight, maximumNodeHeight)
  };
}

function normalizeViewport(viewport: { x: number; y: number; zoom: number }) {
  return {
    x: clamp(viewport.x, -maximumWorldCoordinate, maximumWorldCoordinate),
    y: clamp(viewport.y, -maximumWorldCoordinate, maximumWorldCoordinate),
    zoom: clamp(viewport.zoom, minimumZoom, maximumZoom)
  };
}

function safeRevision(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

type AtlasOverviewLayoutRow = {
  schema_version: string;
  layout_revision: number;
  node_rects_json: string;
  viewport_json: string;
  collapsed_region_ids_json: string;
  focused_node_id: string | null;
};

type AtlasOverviewLayoutCommandRow = { study_id: string; request_json: string; response_json: string };
