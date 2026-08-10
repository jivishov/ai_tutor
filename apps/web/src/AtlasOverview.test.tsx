// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { createElement, type ComponentType, type ReactNode } from "react";
import { publicAtlasOverviewProjectionSchema, type PublicAtlasOverviewProjection } from "@atlas/contracts";
import type { AtlasOverviewCanvasNode } from "./atlas-overview-layout.js";

const flowInstance = {
  fitView: vi.fn(async () => true),
  setViewport: vi.fn(async () => true),
  zoomIn: vi.fn(async () => true),
  zoomOut: vi.fn(async () => true)
};

vi.mock("@xyflow/react", () => ({
  ReactFlow: ({ nodes, nodeTypes, children }: { nodes: AtlasOverviewCanvasNode[]; nodeTypes: Record<string, ComponentType<Record<string, unknown>>>; children?: ReactNode }) => (
    <div data-testid="atlas-react-flow">{nodes.map((node) => {
      const NodeComponent = nodeTypes[node.type ?? "atlasLandmark"]!;
      return createElement(NodeComponent, { key: node.id, id: node.id, data: node.data, selected: node.selected ?? false, width: node.width, height: node.height });
    })}{children}</div>
  ),
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  Background: () => null,
  BackgroundVariant: { Dots: "dots" },
  Handle: () => null,
  MiniMap: () => null,
  NodeResizer: () => null,
  Position: { Left: "left", Right: "right" },
  applyNodeChanges: (_changes: unknown, nodes: AtlasOverviewCanvasNode[]) => nodes,
  useReactFlow: () => flowInstance
}));

import { AtlasOverview } from "./AtlasOverview.js";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(performance, "mark").mockImplementation(() => undefined as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AtlasOverview direct manipulation", () => {
  it("keeps navigation distinct from 24/80 pixel movement and persists bounded undo one rectangle at a time", async () => {
    const projection = fixture();
    const rectOperations: Array<{ nodeId: string; rect: { x: number; y: number; width: number; height: number } }> = [];
    let focusOperations = 0;
    let layoutRevision = 0;
    let preference = { schemaVersion: "atlas-overview-layout.v1" as const, nodeRects: {} as Record<string, { x: number; y: number; width: number; height: number }>, viewport: { x: 0, y: 0, zoom: 1 }, collapsedRegionIds: [], focusedNodeId: null as string | null };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/atlas-overview-layout") && (!init?.method || init.method === "GET")) return new Response(JSON.stringify({ layoutRevision, preference }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/atlas-overview-layout") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { operations: Array<{ kind: string; nodeId?: string; rect?: { x: number; y: number; width: number; height: number }; focusedNodeId?: string | null }> };
        for (const operation of body.operations) {
          if (operation.kind === "set_node_rect" && operation.nodeId && operation.rect) {
            rectOperations.push({ nodeId: operation.nodeId, rect: operation.rect });
            preference = { ...preference, nodeRects: { ...preference.nodeRects, [operation.nodeId]: operation.rect } };
          } else if (operation.kind === "set_focused_node") {
            preference = { ...preference, focusedNodeId: operation.focusedNodeId ?? null };
          }
        }
        focusOperations += body.operations.filter((operation) => operation.kind === "set_focused_node").length;
        layoutRevision += 1;
        return new Response(JSON.stringify({ layoutRevision, preference }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/atlas-overview")) return new Response(JSON.stringify(projection), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(null, { status: 404 });
    }));

    const { container } = render(<AtlasOverview studyId={projection.studyId} studyVersion={projection.studyVersion} csrfToken="csrf-test" reducedMotion={false} returnView="classic" onViewChange={vi.fn()} />);
    const current = await screen.findByLabelText("Current landmark. active.");
    expect(container.querySelectorAll(".atlas-overview-landmark .node-drag-surface")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Open current work" }).closest(".atlas-landmark-body")).toHaveClass("nodrag", "nopan", "nowheel");

    fireEvent.keyDown(current, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(rectOperations).toHaveLength(1));
    expect(rectOperations[0]).toMatchObject({ nodeId: projection.currentLandmarkId, rect: { x: 408, y: 0 } });

    const focusOperationsBeforeNavigation = focusOperations;
    fireEvent.keyDown(current, { key: "ArrowLeft" });
    await new Promise((resolve) => window.setTimeout(resolve, 25));
    expect(rectOperations).toHaveLength(1);
    expect(focusOperations).toBe(focusOperationsBeforeNavigation + 1);

    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo layout change" }));
    await waitFor(() => expect(rectOperations).toHaveLength(2));
    expect(rectOperations[1]).toMatchObject({ nodeId: projection.currentLandmarkId, rect: { x: 384, y: 0 } });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Undo layout change" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Canvas Help" }));
    expect(screen.getByLabelText("Atlas canvas help")).toHaveTextContent("Shift+Alt+Arrow moves by 80 pixels");
  });
});

function fixture(): PublicAtlasOverviewProjection {
  const studyId = "00000000-0000-4000-8000-000000000701";
  return publicAtlasOverviewProjectionSchema.parse({
    schemaVersion: "atlas-overview.v1",
    studyId,
    studyVersion: 12,
    canonicalEpisodePhase: "teaching",
    retrieval: { state: "available" },
    regions: [{ id: "current-path", title: "Current path", purpose: "Current work", landmarkIds: ["atlas:instruction:prior", "atlas:instruction:current"], collapsedByDefault: false }],
    landmarks: [
      { id: "atlas:instruction:prior", canonicalEntityId: "prior", kind: "instruction", regionId: "current-path", title: "Prior landmark", summary: "Completed work", status: "complete", sequence: 1, occurredAt: "2026-07-18T00:00:00.000Z", interactionEvidenceEligible: false, actions: [] },
      { id: "atlas:instruction:current", canonicalEntityId: "current", kind: "instruction", regionId: "current-path", title: "Current landmark", summary: "Current work", status: "active", sequence: 2, occurredAt: "2026-07-18T00:01:00.000Z", interactionEvidenceEligible: false, actions: [{ kind: "return_to_current", regionId: null }] }
    ],
    edges: [{ id: "atlas-edge:continues:prior:current", from: "atlas:instruction:prior", to: "atlas:instruction:current", relationship: "continues" }],
    currentLandmarkId: "atlas:instruction:current",
    actions: [
      { kind: "return_to_current", regionId: null },
      { kind: "open_guided", regionId: null },
      { kind: "open_outline", regionId: null },
      { kind: "open_flow", regionId: null }
    ]
  });
}
