import { publicSimulationArtifactSchema } from "@atlas/contracts";
import { validateSimulationSpec } from "@atlas/interactive-runtime";
import type { AtlasOverviewProjectionRecord } from "@atlas/pedagogy";

export type AtlasSimulationArtifactRow = {
  id: string;
  owner_entity_id: string | null;
  public_content_json: string | null;
  created_at: string;
};

export function toAtlasInteractiveRecord(row: AtlasSimulationArtifactRow, sequence: number): AtlasOverviewProjectionRecord {
  try {
    if (!row.public_content_json) throw new Error("missing_public_projection");
    const artifact = publicSimulationArtifactSchema.parse(JSON.parse(row.public_content_json));
    const validation = validateSimulationSpec(artifact.spec);
    if (!validation.valid) throw new Error("invalid_simulation_semantics");
    const templateLabels = {
      relationship_plot: "Relationship plot",
      causal_stepper: "Causal stepper",
      variable_system: "Variable system",
      restricted_spatial_3d: "Restricted spatial model"
    } as const;
    return {
      canonicalKey: `interactive:${row.id}`,
      canonicalEntityId: row.id,
      kind: "interactive",
      regionId: "explore",
      title: templateLabels[validation.spec.template],
      summary: "Validated declarative investigation · optional · not evidence · explicit parent response required.",
      status: "non_evidentiary",
      sequence,
      occurredAt: row.created_at
    };
  } catch {
    return {
      canonicalKey: `interactive:${row.id}`,
      canonicalEntityId: row.id,
      kind: "interactive",
      regionId: "explore",
      title: "Interactive unavailable",
      summary: "Legacy or invalid interactive content is represented only by a safe semantic fallback and is never executed.",
      status: "non_evidentiary",
      sequence,
      occurredAt: row.created_at
    };
  }
}
