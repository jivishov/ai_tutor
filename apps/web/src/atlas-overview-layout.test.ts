import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createDefaultAtlasOverviewLayoutPreference, publicAtlasOverviewProjectionSchema } from "@atlas/contracts";
import { ATLAS_LAYOUT_UNDO_LIMIT, appendAtlasLayoutUndo, buildAtlasOverviewCanvas } from "./atlas-overview-layout.js";

describe("Atlas Overview canvas model", () => {
  it("defaults to named collapsed regions, expands a real 100-node history, and keeps only three detailed landmarks", () => {
    const projection = fixture();
    const preference = createDefaultAtlasOverviewLayoutPreference();
    const collapsed = buildAtlasOverviewCanvas(projection, preference);
    expect(collapsed.nodes).toHaveLength(3);
    expect(collapsed.nodes.filter((node) => node.id.startsWith("atlas:region:"))).toHaveLength(2);
    expect(collapsed.nodes.find((node) => node.id === projection.currentLandmarkId)?.data.current).toBe(true);
    expect(collapsed.nodes.every((node) => node.dragHandle === ".node-drag-surface" && node.draggable === true && node.deletable === false)).toBe(true);
    expect(new Set(collapsed.nodes.map((node) => `${node.position.x}:${node.position.y}`)).size).toBe(collapsed.nodes.length);
    expect(Math.max(...collapsed.nodes.map((node) => node.position.x))).toBeGreaterThan(0);
    expect(collapsed.edges.every((edge) => edge.deletable === false && edge.selectable === false && edge.focusable === false)).toBe(true);
    expect(collapsed.nodes.filter((node) => node.data.landmark).length + collapsed.nodes.reduce((total, node) => total + node.data.collapsedCount, 0)).toBe(100);

    const expanded = buildAtlasOverviewCanvas(projection, { ...preference, collapsedRegionIds: [] });
    expect(expanded.nodes.filter((node) => node.data.landmark)).toHaveLength(12);
    expect(expanded.nodes.filter((node) => node.data.landmark).length + expanded.nodes.reduce((total, node) => total + node.data.collapsedCount, 0)).toBe(100);
    expect(expanded.nodes.filter((node) => node.data.expanded)).toHaveLength(3);
    expect(Math.max(...expanded.nodes.map((node) => node.position.y))).toBeLessThan(1_000);
    expect(expanded.nodes.filter((node) => node.data.landmark?.kind === "interactive").every((node) => node.data.landmark?.interactionEvidenceEligible === false)).toBe(true);
    expect(new Set(expanded.edges.map((edge) => edge.id)).size).toBe(expanded.edges.length);
    const earlier = buildAtlasOverviewCanvas(projection, { ...preference, collapsedRegionIds: ["explore"] }, { history: 0 });
    expect(earlier.nodes.filter((node) => node.data.landmark).map((node) => node.id)).not.toEqual(expanded.nodes.filter((node) => node.data.landmark).map((node) => node.id));
  });

  it("bounds session-local layout undo to the documented 24 completed moves", () => {
    const history = Array.from({ length: 30 }, (_, index) => index).reduce<number[]>((current, entry) => appendAtlasLayoutUndo(current, entry), []);
    expect(history).toHaveLength(ATLAS_LAYOUT_UNDO_LIMIT);
    expect(history).toEqual(Array.from({ length: 24 }, (_, index) => index + 6));
  });
});

function fixture() {
  const landmarks = Array.from({ length: 100 }, (_, index) => ({
    id: `atlas:${index % 10 === 0 ? "interactive" : "instruction"}:node-${index}`,
    canonicalEntityId: `node-${index}`,
    kind: index % 10 === 0 ? "interactive" as const : "instruction" as const,
    regionId: index === 99 ? "current-path" : index % 10 === 0 ? "explore" : "history",
    title: `Landmark ${index}`,
    summary: index % 10 === 0 ? "Optional interaction · not evidence" : "Completed waypoint",
    status: index === 99 ? "active" as const : index % 10 === 0 ? "non_evidentiary" as const : "complete" as const,
    sequence: index,
    occurredAt: new Date(Date.UTC(2026, 6, 1, 0, index)).toISOString(),
    interactionEvidenceEligible: false as const,
    actions: index === 99 ? [{ kind: "return_to_current" as const, regionId: null }] : []
  }));
  return publicAtlasOverviewProjectionSchema.parse({
    schemaVersion: "atlas-overview.v1",
    studyId: randomUUID(),
    studyVersion: 100,
    canonicalEpisodePhase: "teaching",
    retrieval: { state: "available" },
    regions: [
      { id: "current-path", title: "Current", purpose: "Current work", landmarkIds: landmarks.filter((landmark) => landmark.regionId === "current-path").map((landmark) => landmark.id), collapsedByDefault: false },
      { id: "history", title: "History", purpose: "Completed history", landmarkIds: landmarks.filter((landmark) => landmark.regionId === "history").map((landmark) => landmark.id), collapsedByDefault: true },
      { id: "explore", title: "Explore", purpose: "Optional interactions", landmarkIds: landmarks.filter((landmark) => landmark.regionId === "explore").map((landmark) => landmark.id), collapsedByDefault: true }
    ],
    landmarks,
    edges: landmarks.slice(1).map((landmark, index) => ({ id: `atlas-edge:continues:${landmarks[index]!.id}:${landmark.id}`, from: landmarks[index]!.id, to: landmark.id, relationship: "continues" })),
    currentLandmarkId: landmarks[99]!.id,
    actions: [
      { kind: "return_to_current", regionId: null },
      { kind: "open_guided", regionId: null },
      { kind: "open_outline", regionId: null },
      { kind: "open_flow", regionId: null }
    ]
  });
}
