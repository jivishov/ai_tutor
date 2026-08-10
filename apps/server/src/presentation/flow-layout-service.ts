import type Database from "better-sqlite3";
import {
  createDefaultFlowLayoutPreference,
  flowLayoutEnvelopeSchema,
  flowLayoutPreferenceSchema,
  patchFlowLayoutRequestSchema,
  type FlowLayoutEnvelope,
  type FlowLayoutOperation,
  type FlowLayoutPreference,
  type FlowNodeRect
} from "@atlas/contracts";
import type { Clock } from "../infrastructure/ports.js";
import { IntakeNotFoundError } from "../intake/intake-service.js";

const maximumWorldCoordinate = 1_000_000;
const minimumNodeWidth = 160;
const maximumNodeWidth = 2_400;
const minimumNodeHeight = 96;
const maximumNodeHeight = 2_400;
const minimumZoom = 0.1;
const maximumZoom = 4;

export class FlowLayoutService {
  constructor(private readonly sqlite: Database.Database, private readonly clock: Clock) {}

  get(studyId: string): FlowLayoutEnvelope {
    this.requireStudy(studyId);
    return envelopeFromRow(this.sqlite.prepare("SELECT * FROM flow_layout_preferences WHERE study_id = ?").get(studyId) as FlowLayoutRow | undefined);
  }

  patch(studyId: string, rawInput: unknown): FlowLayoutEnvelope {
    const input = patchFlowLayoutRequestSchema.parse(rawInput);
    const requestJson = stableJson(input);

    return this.sqlite.transaction(() => {
      this.requireStudy(studyId);
      const priorCommand = this.sqlite.prepare("SELECT study_id, request_json, response_json FROM flow_layout_commands WHERE command_id = ?")
        .get(input.commandId) as FlowLayoutCommandRow | undefined;
      if (priorCommand) {
        if (priorCommand.study_id !== studyId || priorCommand.request_json !== requestJson) throw new FlowLayoutCommandConflictError();
        return flowLayoutEnvelopeSchema.parse(JSON.parse(priorCommand.response_json));
      }

      const row = this.sqlite.prepare("SELECT * FROM flow_layout_preferences WHERE study_id = ?").get(studyId) as FlowLayoutRow | undefined;
      const current = envelopeFromRow(row);
      if (current.layoutRevision !== input.expectedLayoutRevision) throw new FlowLayoutRevisionConflictError(current);

      const preference = applyOperations(current.preference, input.operations);
      const next = flowLayoutEnvelopeSchema.parse({ layoutRevision: current.layoutRevision + 1, preference });
      const now = this.clock.now().toISOString();
      this.sqlite.prepare(`
        INSERT INTO flow_layout_preferences (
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
        JSON.stringify({
          schemaVersion: "flow-layout-geometry.v1",
          nodeRects: next.preference.nodeRects,
          manualSizedNodeIds: next.preference.manualSizedNodeIds
        }),
        JSON.stringify(next.preference.viewport),
        JSON.stringify(next.preference.collapsedRegionIds),
        next.preference.focusedNodeId,
        now
      );
      this.sqlite.prepare("INSERT INTO flow_layout_commands (command_id, study_id, request_json, response_json, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(input.commandId, studyId, requestJson, JSON.stringify(next), now);
      return next;
    }).immediate();
  }

  private requireStudy(studyId: string): void {
    const study = this.sqlite.prepare("SELECT id FROM studies WHERE id = ? AND lifecycle <> 'deleted'").get(studyId);
    if (!study) throw new IntakeNotFoundError("study");
  }
}

export class FlowLayoutRevisionConflictError extends Error {
  readonly code = "flow_layout_revision_conflict" as const;
  constructor(readonly current: FlowLayoutEnvelope) {
    super("The Flow layout changed in another presentation action.");
    this.name = "FlowLayoutRevisionConflictError";
  }
}

export class FlowLayoutCommandConflictError extends Error {
  readonly code = "flow_layout_command_conflict" as const;
  constructor() {
    super("This layout command identifier was already used with a different payload.");
    this.name = "FlowLayoutCommandConflictError";
  }
}

function envelopeFromRow(row: FlowLayoutRow | undefined): FlowLayoutEnvelope {
  if (!row) return { layoutRevision: 0, preference: createDefaultFlowLayoutPreference() };
  return flowLayoutEnvelopeSchema.parse({
    layoutRevision: safeRevision(row.layout_revision),
    preference: preferenceFromRow(row)
  });
}

function preferenceFromRow(row: FlowLayoutRow): FlowLayoutPreference {
  try {
    const geometry = parseStoredGeometry(row.node_rects_json);
    const parsed = flowLayoutPreferenceSchema.safeParse({
      schemaVersion: row.schema_version,
      nodeRects: geometry.nodeRects,
      manualSizedNodeIds: geometry.manualSizedNodeIds,
      viewport: JSON.parse(row.viewport_json),
      collapsedRegionIds: JSON.parse(row.collapsed_region_ids_json),
      focusedNodeId: row.focused_node_id
    });
    return parsed.success ? normalizePreference(parsed.data) : createDefaultFlowLayoutPreference();
  } catch {
    return createDefaultFlowLayoutPreference();
  }
}

function applyOperations(current: FlowLayoutPreference, operations: FlowLayoutOperation[]): FlowLayoutPreference {
  let preference = normalizePreference(current);
  for (const operation of operations) {
    if (operation.kind === "reset_layout") {
      preference = createDefaultFlowLayoutPreference();
    } else if (operation.kind === "set_node_rect") {
      preference = { ...preference, nodeRects: { ...preference.nodeRects, [operation.nodeId]: normalizeRect(operation.rect) } };
    } else if (operation.kind === "set_node_sizing") {
      const manualSizedNodeIds = operation.mode === "manual"
        ? unique([...preference.manualSizedNodeIds, operation.nodeId])
        : preference.manualSizedNodeIds.filter((nodeId) => nodeId !== operation.nodeId);
      preference = { ...preference, manualSizedNodeIds };
    } else if (operation.kind === "set_viewport") {
      preference = {
        ...preference,
        viewport: {
          x: clamp(operation.viewport.x, -maximumWorldCoordinate, maximumWorldCoordinate),
          y: clamp(operation.viewport.y, -maximumWorldCoordinate, maximumWorldCoordinate),
          zoom: clamp(operation.viewport.zoom, minimumZoom, maximumZoom)
        }
      };
    } else if (operation.kind === "set_collapsed_regions") {
      preference = { ...preference, collapsedRegionIds: unique(operation.collapsedRegionIds).slice(0, 100) };
    } else {
      preference = { ...preference, focusedNodeId: operation.focusedNodeId };
    }
  }
  return flowLayoutPreferenceSchema.parse(preference);
}

function normalizePreference(preference: FlowLayoutPreference): FlowLayoutPreference {
  const nodeRects = Object.fromEntries(Object.entries(preference.nodeRects).slice(0, 500).map(([id, rect]) => [id, normalizeRect(rect)]));
  const manualSizedNodeIds = unique(preference.manualSizedNodeIds).filter((nodeId) => nodeRects[nodeId]).slice(0, 500);
  return flowLayoutPreferenceSchema.parse({
    schemaVersion: "flow-layout.v1",
    nodeRects,
    manualSizedNodeIds,
    viewport: {
      x: clamp(preference.viewport.x, -maximumWorldCoordinate, maximumWorldCoordinate),
      y: clamp(preference.viewport.y, -maximumWorldCoordinate, maximumWorldCoordinate),
      zoom: clamp(preference.viewport.zoom, minimumZoom, maximumZoom)
    },
    collapsedRegionIds: unique(preference.collapsedRegionIds).slice(0, 100),
    focusedNodeId: preference.focusedNodeId
  });
}

function parseStoredGeometry(raw: string): { nodeRects: unknown; manualSizedNodeIds: unknown } {
  const parsed = JSON.parse(raw) as unknown;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    if (record.schemaVersion === "flow-layout-geometry.v1") {
      return { nodeRects: record.nodeRects, manualSizedNodeIds: record.manualSizedNodeIds };
    }
  }
  return { nodeRects: parsed, manualSizedNodeIds: [] };
}

function normalizeRect(rect: FlowNodeRect): FlowNodeRect {
  return {
    x: clamp(rect.x, -maximumWorldCoordinate, maximumWorldCoordinate),
    y: clamp(rect.y, -maximumWorldCoordinate, maximumWorldCoordinate),
    width: clamp(rect.width, minimumNodeWidth, maximumNodeWidth),
    height: clamp(rect.height, minimumNodeHeight, maximumNodeHeight)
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

type FlowLayoutRow = {
  schema_version: string;
  layout_revision: number;
  node_rects_json: string;
  viewport_json: string;
  collapsed_region_ids_json: string;
  focused_node_id: string | null;
};

type FlowLayoutCommandRow = {
  study_id: string;
  request_json: string;
  response_json: string;
};
