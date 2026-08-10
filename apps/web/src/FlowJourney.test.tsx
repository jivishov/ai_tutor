// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { createElement, useEffect, type ComponentType, type ReactNode } from "react";
import type { PublicFlowProjection } from "@atlas/contracts";
import type { JourneyCanvasNode } from "./flow-layout.js";

const flowInstance = {
  fitView: vi.fn(async () => true),
  setViewport: vi.fn(async () => true),
  getViewport: vi.fn(() => ({ x: 0, y: 0, zoom: 1 })),
  getNode: vi.fn(() => null),
  flowToScreenPosition: vi.fn((point: { x: number; y: number }) => point),
  zoomIn: vi.fn(async () => true),
  zoomOut: vi.fn(async () => true)
};

vi.mock("@xyflow/react", async () => {
  function MockReactFlow(props: {
    nodes: JourneyCanvasNode[];
    nodeTypes: Record<string, ComponentType<Record<string, unknown>>>;
    onInit?: ((instance: typeof flowInstance) => void) | undefined;
    children?: ReactNode;
  }) {
    const { children, nodes, nodeTypes, onInit } = props;
    useEffect(() => { onInit?.(flowInstance); }, [onInit]);
    return <div data-testid="react-flow">{nodes.map((node) => {
      const NodeComponent = nodeTypes[node.type ?? "journey"]!;
      const width = typeof node.style?.width === "number" ? node.style.width : 320;
      const height = typeof node.style?.height === "number" ? node.style.height : 240;
      return createElement(NodeComponent, { key: node.id, id: node.id, data: node.data, selected: node.selected ?? false, width, height });
    })}{children}</div>;
  }
  return {
    ReactFlow: MockReactFlow,
    ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
    Background: () => null,
    BackgroundVariant: { Dots: "dots" },
    BaseEdge: () => null,
    EdgeLabelRenderer: ({ children }: { children: ReactNode }) => children,
    Handle: () => null,
    MiniMap: () => null,
    NodeResizer: ({ nodeId, onResizeStart, onResize, onResizeEnd }: { nodeId: string; onResizeStart?: () => void; onResize?: (event: unknown, params: { x: number; y: number; width: number; height: number }) => void; onResizeEnd?: () => void }) => <button type="button" aria-label={`Test resize ${nodeId}`} onClick={() => { onResizeStart?.(); onResize?.({}, { x: 48, y: 64, width: 460, height: 360 }); onResizeEnd?.(); }}>Resize</button>,
    Position: { Left: "left", Right: "right" },
    applyNodeChanges: (_changes: unknown, nodes: JourneyCanvasNode[]) => nodes,
    getBezierPath: () => ["M0 0", 0, 0],
    getViewportForBounds: () => ({ x: 0, y: 0, zoom: 1 }),
    useNodesInitialized: () => true,
    useReactFlow: () => flowInstance
  };
});

import { FlowJourney } from "./FlowJourney.js";
import { FlowLayoutProvider } from "./flow-layout-manager.js";

beforeEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} disconnect() {} } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FlowJourney privacy and ownership", () => {
  it("renders the parent-owned active form inside the active waypoint without serializing canonical task content into node data", async () => {
    const projection = makeProjection(false);
    mockApi(projection);
    const { container } = renderJourney(projection, <form><label htmlFor="parent-answer">Parent-owned answer</label><textarea id="parent-answer" defaultValue="PARENT_DRAFT" /></form>);

    expect(await screen.findByRole("textbox", { name: "Parent-owned answer" }, { timeout: 5_000 })).toHaveValue("PARENT_DRAFT");
    expect(screen.getByText("What stays equivalent?")).toBeVisible();
    expect(container.innerHTML).not.toContain("SERVER_TASK_CONTENT_CANARY");
    expect(container.innerHTML).not.toMatch(/local_path|sha256|vendor_file_id|file-private/i);
    expect(screen.getAllByRole("article").filter((article) => article.getAttribute("aria-current") === "step")).toHaveLength(1);
    expect(screen.getByLabelText("Scrollable waypoint content for Active reasoning")).toHaveClass("nodrag", "nopan", "nowheel");
  });

  it("withholds source, goal, target, and rendition context during uncued retrieval", async () => {
    const projection = makeProjection(true);
    mockApi(projection);
    const { container } = renderJourney(projection, <div>Retrieval response</div>);

    expect(await screen.findByText("Source context is resting.")).toBeVisible();
    expect(container.innerHTML).not.toContain("PRIVATE_SOURCE_QUESTION");
    expect(container.innerHTML).not.toContain("PRIVATE_LEARNER_GOAL");
    expect(container.querySelector(".flow-source-context img")).toBeNull();
  });

  it("keeps a mismatched parent panel out of the active node until canonical projection catches up", async () => {
    const projection = makeProjection(false);
    mockApi(projection);
    renderJourney(projection, <div>STALE_PARENT_PANEL</div>, "different-entity");

    expect(await screen.findByText("Updating waypoint…")).toBeVisible();
    expect(screen.queryByText("STALE_PARENT_PANEL")).toBeNull();
  });

  it("preserves native arrow and undo keystrokes inside the parent-owned response control", async () => {
    const projection = makeProjection(false);
    mockApi(projection);
    renderJourney(projection, <form><label htmlFor="native-answer">Native answer</label><textarea id="native-answer" /></form>);
    const input = await screen.findByRole("textbox", { name: "Native answer" });

    const arrow = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    const undo = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    expect(input.dispatchEvent(arrow)).toBe(true);
    expect(arrow.defaultPrevented).toBe(false);
    expect(input.dispatchEvent(undo)).toBe(true);
    expect(undo.defaultPrevented).toBe(false);
  });

  it("exposes consistent drag chrome for every visible node and keeps Canvas Help recoverable", async () => {
    const projection = makeProjection(false);
    mockApi(projection);
    const addEventListener = vi.spyOn(window, "addEventListener");
    const { container } = renderJourney(projection, <button type="button">Protected action</button>);

    expect(await screen.findByText("Drag a waypoint by its Move header. Drag open canvas to pan.")).toBeVisible();
    await waitFor(() => expect(container.querySelectorAll(".journey-landmark .node-drag-surface")).toHaveLength(3));
    expect(container.querySelector(".journey-landmark.preview .node-drag-surface")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Protected action" }).closest(".journey-node-body")).toHaveClass("nodrag", "nopan", "nowheel");
    expect(addEventListener.mock.calls.some(([type]) => type === "pointermove" || type === "pointerup" || type === "pointercancel")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss movement hint" }));
    expect(screen.queryByText("Drag a waypoint by its Move header. Drag open canvas to pan.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Canvas Help" }));
    expect(screen.getByLabelText("Flow canvas help")).toHaveTextContent("Shift+Alt+Arrow by 80 pixels");
  });

  it("switches canonical nodes from automatic sizing to manual resizing and back to Fit content", async () => {
    const projection = makeProjection(false);
    const sizingModes: string[] = [];
    mockApi(projection, (operations) => {
      sizingModes.push(...operations.filter((operation) => operation.kind === "set_node_sizing").map((operation) => String((operation as { mode?: string }).mode)));
    });
    renderJourney(projection, <button type="button">Protected action</button>);

    const active = await screen.findByLabelText("Active waypoint: Active reasoning");
    fireEvent.focus(active);
    expect(screen.queryByRole("button", { name: "Fit" })).toBeNull();
    expect(screen.queryByTitle(/Compact|Wide|Tall/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make Active reasoning taller" }));
    await waitFor(() => expect(sizingModes).toContain("manual"));
    const fit = await screen.findByRole("button", { name: "Fit" });
    fireEvent.click(fit);
    await waitFor(() => expect(sizingModes).toEqual(expect.arrayContaining(["manual", "auto"])));
  });

  it("persists one focused-node change for one plain-arrow navigation", async () => {
    const projection = makeProjection(false);
    let focusOperations = 0;
    mockApi(projection, (operations) => {
      focusOperations += operations.filter((operation) => operation.kind === "set_focused_node").length;
    });
    renderJourney(projection, <button type="button">Protected action</button>);

    const active = await screen.findByLabelText("Active waypoint: Active reasoning");
    await waitFor(() => expect(focusOperations).toBeGreaterThan(0));
    await new Promise((resolve) => window.setTimeout(resolve, 25));
    const before = focusOperations;
    fireEvent.keyDown(active, { key: "ArrowLeft" });
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    expect(focusOperations).toBe(before + 1);
  });
});

function renderJourney(projection: PublicFlowProjection, panel: ReactNode, entityId = "active-entity") {
  return render(
    <FlowLayoutProvider studyId={projection.studyId} csrfToken="csrf-test">
      <FlowJourney studyId={projection.studyId} studyVersion={projection.studyVersion} reducedMotion={false} activePanel={panel} activePanelEntityId={entityId} focusTargetId="parent-answer" onViewChange={vi.fn()} />
    </FlowLayoutProvider>
  );
}

function mockApi(projection: PublicFlowProjection, onLayoutPatch?: (operations: Array<{ kind: string; nodeId?: string; rect?: { x: number; y: number; width: number; height: number } }>) => void): void {
  let layoutRevision = 0;
  let preference = { schemaVersion: "flow-layout.v1" as const, nodeRects: {} as Record<string, { x: number; y: number; width: number; height: number }>, manualSizedNodeIds: [] as string[], viewport: { x: 0, y: 0, zoom: 1 }, collapsedRegionIds: ["earlier-completed"], focusedNodeId: null as string | null };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/flow-layout") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { operations: Array<{ kind: string; nodeId?: string; rect?: { x: number; y: number; width: number; height: number }; mode?: "auto" | "manual"; focusedNodeId?: string | null }> };
      onLayoutPatch?.(body.operations);
      for (const operation of body.operations) {
        if (operation.kind === "set_node_rect" && operation.nodeId && operation.rect) preference = { ...preference, nodeRects: { ...preference.nodeRects, [operation.nodeId]: operation.rect } };
        else if (operation.kind === "set_node_sizing" && operation.nodeId && operation.mode) preference = { ...preference, manualSizedNodeIds: operation.mode === "manual" ? [...new Set([...preference.manualSizedNodeIds, operation.nodeId])] : preference.manualSizedNodeIds.filter((nodeId) => nodeId !== operation.nodeId) };
        else if (operation.kind === "set_focused_node") preference = { ...preference, focusedNodeId: operation.focusedNodeId ?? null };
      }
      layoutRevision += 1;
      return new Response(JSON.stringify({ layoutRevision, preference }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.endsWith("/flow-layout")) return new Response(JSON.stringify({ layoutRevision, preference }), { status: 200, headers: { "content-type": "application/json" } });
    if (url.endsWith("/flow")) return new Response(JSON.stringify(projection), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(null, { status: 404 });
  }));
}

function makeProjection(withheld: boolean): PublicFlowProjection {
  return {
    studyId: "00000000-0000-4000-8000-000000000401",
    studyVersion: 9,
    presentationRoute: "flow",
    canonicalEpisodePhase: withheld ? "checking" : "teaching",
    sourceContext: withheld ? { visibility: "withheld_for_retrieval" } : {
      visibility: "visible",
      confirmedQuestion: "What stays equivalent?",
      learnerGoal: "Explain equivalent changes.",
      screenshotRendition: null
    },
    objectiveContext: {
      learnerGoal: withheld ? null : "Explain equivalent changes.",
      targetCapability: withheld ? null : "Justify equivalent operations.",
      objectiveId: withheld ? null : "00000000-0000-4000-8000-000000000402",
      supportedFacetIds: [],
      unresolvedFacetIds: []
    },
    routeRationale: withheld ? "Context is withheld until retrieval is complete." : "Use the confirmed target.",
    nodes: [{
      id: "trailhead:source",
      canonicalEntityId: "source-entity",
      kind: "trailhead",
      phase: "trailhead",
      learningFunction: "engagement",
      status: "complete",
      title: "Confirmed target",
      purpose: "Keep source and goal distinct.",
      sequence: 0,
      hook: null,
      content: [],
      studentProduct: null,
      assistanceLevel: null
    }, {
      id: "instruction:active",
      canonicalEntityId: "active-entity",
      kind: withheld ? "retrieval" : "instruction",
      phase: withheld ? "delayed_retrieval" : "explain_model",
      learningFunction: withheld ? "retrieval" : "instruction",
      status: "active",
      title: "Active reasoning",
      purpose: "Use the active parent-owned form.",
      sequence: 1,
      hook: null,
      content: [{ kind: "paragraph", text: "SERVER_TASK_CONTENT_CANARY" }],
      studentProduct: null,
      assistanceLevel: null
    }],
    coachChildren: [],
    edges: [{ id: "edge:active", from: "trailhead:source", to: "instruction:active", relationship: "continues" }],
    activeNodeId: "instruction:active",
    safePreview: { id: "preview:purpose", phase: "guided_application", learningFunction: "guided_practice", title: "Next purpose", purpose: "Practice after the active response." }
  };
}
