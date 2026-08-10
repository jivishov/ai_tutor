import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  Background,
  BackgroundVariant,
  Handle,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  type NodeChange,
  type NodeProps,
  type Viewport
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  publicAtlasOverviewProjectionSchema,
  type AtlasOverviewNodeRect,
  type AtlasOverviewLandmark,
  type PublicAtlasOverviewProjection
} from "@atlas/contracts";
import { AtlasOverviewLayoutProvider, useAtlasOverviewLayoutManager } from "./atlas-overview-layout-manager.js";
import { appendAtlasLayoutUndo, buildAtlasOverviewCanvas, type AtlasOverviewCanvasNode } from "./atlas-overview-layout.js";
import { SemanticLandmarkStatus } from "./SemanticLandmarkStatus.js";
import type { StudyView } from "./ViewControl.js";
import "./atlas-overview.css";

const atlasNodeTypes = { atlasLandmark: AtlasLandmarkNode };
const ATLAS_WINDOW_STEP = 1;
const ATLAS_MINIMUM_NODE_WIDTH = 220;
const ATLAS_MINIMUM_NODE_HEIGHT = 128;
const ATLAS_MAXIMUM_NODE_HEIGHT = 1_200;
type AtlasLayoutUndoEntry = { nodeId: string; rect: AtlasOverviewNodeRect };
type AtlasNodeContextValue = {
  focusedNodeId: string;
  selectNode: (nodeId: string) => void;
  navigate: (nodeId: string, event: ReactKeyboardEvent<HTMLElement>) => void;
  toggleRegion: (regionId: string) => void;
  browseRegion: (regionId: string, offset: number) => void;
  openCurrent: () => void;
  resizeStart: (nodeId: string) => void;
  resize: (nodeId: string, rect: AtlasOverviewNodeRect) => void;
  resizeEnd: (nodeId: string) => void;
  fitContent: (nodeId: string, size: { width: number; height: number }) => void;
};
const AtlasNodeContext = createContext<AtlasNodeContextValue | null>(null);

export function AtlasOverview(props: {
  studyId: string;
  studyVersion: number;
  csrfToken: string;
  reducedMotion: boolean;
  returnView: Exclude<StudyView, "atlas">;
  onViewChange: (view: Exclude<StudyView, "atlas">) => void;
  viewDisabled?: boolean;
}) {
  const [projection, setProjection] = useState<PublicAtlasOverviewProjection | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/studies/${props.studyId}/atlas-overview`, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("The server could not derive Atlas Overview from canonical study history.");
      const parsed = publicAtlasOverviewProjectionSchema.parse(await response.json());
      if (!controller.signal.aborted) setProjection(parsed);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Atlas Overview is temporarily unavailable.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [props.studyId]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load, props.studyVersion]);

  if (loading) return <AtlasOverviewShell {...props}><div className="atlas-overview-loading" role="status"><span className="status-pulse" aria-hidden="true" />Deriving the safe history projection…</div></AtlasOverviewShell>;
  if (error || !projection) return <AtlasOverviewShell {...props}><div className="atlas-overview-error" role="alert"><strong>Atlas Overview paused.</strong><span>{error ?? "The projection was unavailable."}</span><button type="button" onClick={() => void load()}>Retry projection</button></div></AtlasOverviewShell>;
  if (projection.retrieval.state === "withheld_for_retrieval") {
    return <AtlasOverviewShell {...props}><section className="atlas-retrieval-redaction" data-atlas-overview-ready aria-labelledby="atlas-retrieval-title"><div className="atlas-retrieval-marker" aria-hidden="true">◷</div><p>Uncued retrieval</p><h2 id="atlas-retrieval-title">Fresh retrieval in progress.</h2><p>{projection.landmarks[0]!.summary}</p><strong>{projection.retrieval.explanation}</strong><button type="button" className="primary-action" disabled={props.viewDisabled} onClick={() => props.onViewChange(props.returnView)}>Return to current retrieval</button></section></AtlasOverviewShell>;
  }
  return (
    <AtlasOverviewShell {...props} canvasMode>
      <AtlasOverviewLayoutProvider studyId={props.studyId} csrfToken={props.csrfToken} enabled>
        <ReactFlowProvider>
          <AtlasOverviewCanvas {...props} projection={projection} onReload={load} />
        </ReactFlowProvider>
      </AtlasOverviewLayoutProvider>
    </AtlasOverviewShell>
  );
}

function AtlasOverviewShell({ returnView, onViewChange, viewDisabled, canvasMode = false, children }: {
  returnView: Exclude<StudyView, "atlas">;
  onViewChange: (view: Exclude<StudyView, "atlas">) => void;
  viewDisabled?: boolean;
  canvasMode?: boolean;
  children: ReactNode;
}) {
  return <section className={`atlas-overview-shell${canvasMode ? " canvas-mode" : ""}`}>{canvasMode ? null : <header className="atlas-overview-heading"><div><p className="eyebrow">Long-history projection</p><h1 tabIndex={-1}>Atlas Overview</h1><p>Server-derived learning history. Layout changes never alter evidence or study state.</p></div><button type="button" className="text-button" disabled={viewDisabled} onClick={() => onViewChange(returnView)}>Return to current work</button></header>}{children}</section>;
}

function AtlasOverviewCanvas({ projection, returnView, onViewChange, viewDisabled = false, reducedMotion, onReload }: {
  projection: PublicAtlasOverviewProjection;
  returnView: Exclude<StudyView, "atlas">;
  onViewChange: (view: Exclude<StudyView, "atlas">) => void;
  viewDisabled?: boolean;
  reducedMotion: boolean;
  onReload: () => Promise<void>;
}) {
  const layout = useAtlasOverviewLayoutManager();
  const reactFlow = useReactFlow<AtlasOverviewCanvasNode>();
  const [nodes, setNodes] = useState<AtlasOverviewCanvasNode[]>([]);
  const [edges, setEdges] = useState<ReturnType<typeof buildAtlasOverviewCanvas>["edges"]>([]);
  const nodesRef = useRef<AtlasOverviewCanvasNode[]>([]);
  const [focusedNodeId, setFocusedNodeId] = useState(projection.currentLandmarkId);
  const [regionWindowOffsets, setRegionWindowOffsets] = useState<Record<string, number>>({});
  const [showHint, setShowHint] = useState(true);
  const [showCanvasHelp, setShowCanvasHelp] = useState(false);
  const [showOverview, setShowOverview] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  const initializedRef = useRef(false);
  const programmaticMoveRef = useRef(false);
  const requestedFocusedNodeIdRef = useRef<string | null>(null);
  const undoRef = useRef<AtlasLayoutUndoEntry[]>([]);
  const gestureStartRef = useRef<AtlasLayoutUndoEntry | null>(null);
  const repairedLayoutKeyRef = useRef<string | null>(null);
  const canvas = useMemo(() => layout.envelope ? buildAtlasOverviewCanvas(projection, layout.envelope.preference, regionWindowOffsets) : null, [layout.envelope, projection, regionWindowOffsets]);

  useEffect(() => {
    if (!canvas?.layoutRepairs.length) {
      repairedLayoutKeyRef.current = null;
      return;
    }
    const repairKey = JSON.stringify(canvas.layoutRepairs);
    if (repairedLayoutKeyRef.current === repairKey) return;
    repairedLayoutKeyRef.current = repairKey;
    layout.commit(canvas.layoutRepairs);
  }, [canvas, layout]);

  useEffect(() => {
    if (!canvas) return;
    let canceled = false;
    let frame = 0;
    const selected = new Map(nodesRef.current.map((node) => [node.id, node.selected ?? false]));
    const target = canvas.nodes.map((next) => ({ ...next, selected: selected.get(next.id) ?? false }));
    const targetIds = new Set(target.map((node) => node.id));
    const stale = nodesRef.current.filter((node) => !targetIds.has(node.id));
    const currentIds = new Set(nodesRef.current.map((node) => node.id));
    const incoming = target.filter((node) => !currentIds.has(node.id));
    const accept = (next: AtlasOverviewCanvasNode[]) => {
      if (canceled) return;
      nodesRef.current = next;
      setNodes(next);
      const visible = new Set(next.map((node) => node.id));
      setEdges(canvas.edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target)));
    };
    if (stale.length > 4 && stale.length === incoming.length && target.length === nodesRef.current.length) {
      const common = target.filter((node) => currentIds.has(node.id));
      let count = 0;
      const replaceBatch = () => {
        count = Math.min(incoming.length, count + 2);
        accept([...common, ...incoming.slice(0, count), ...stale.slice(count)]);
        if (count < incoming.length) frame = requestAnimationFrame(replaceBatch);
      };
      replaceBatch();
    } else if (target.length - nodesRef.current.length > 4) {
      const retainedCount = nodesRef.current.filter((node) => targetIds.has(node.id)).length;
      let count = Math.min(target.length, Math.max(4, retainedCount));
      const addBatch = () => {
        accept(target.slice(0, count));
        if (count < target.length) {
          count = Math.min(target.length, count + 4);
          frame = requestAnimationFrame(addBatch);
        }
      };
      addBatch();
    } else if (stale.length > 4) {
      let remaining = stale.length;
      const removeBatch = () => {
        accept([...target, ...stale.slice(0, remaining)]);
        if (remaining > 0) {
          remaining = Math.max(0, remaining - 4);
          frame = requestAnimationFrame(removeBatch);
        }
      };
      removeBatch();
    } else {
      accept(target);
    }
    const visible = new Set(canvas.nodes.map((node) => node.id));
    const saved = layout.envelope?.preference.focusedNodeId;
    const nextFocus = saved && visible.has(saved) ? saved : visible.has(focusedNodeId) ? focusedNodeId : projection.currentLandmarkId;
    if (nextFocus !== focusedNodeId) setFocusedNodeId(nextFocus);
    return () => { canceled = true; cancelAnimationFrame(frame); };
  }, [canvas, focusedNodeId, layout.envelope?.preference.focusedNodeId, projection.currentLandmarkId]);

  useEffect(() => {
    if (!canvas || !layout.envelope || !nodes.length || initializedRef.current) return;
    initializedRef.current = true;
    const frame = requestAnimationFrame(() => {
      programmaticMoveRef.current = true;
      const hasSavedNodeGeometry = Object.keys(layout.envelope!.preference.nodeRects).length > 0;
      const operation = layout.envelope!.layoutRevision > 0 && hasSavedNodeGeometry && canvas.layoutRepairs.length === 0
        ? reactFlow.setViewport(layout.envelope!.preference.viewport, { duration: 0 })
        : reactFlow.fitView({ padding: 0.14, duration: 0, maxZoom: 1.15 });
      void operation.finally(() => { programmaticMoveRef.current = false; });
      focusNode(focusedNodeId);
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, focusedNodeId, layout.envelope, nodes.length, reactFlow]);

  useEffect(() => {
    performance.mark("atlas-overview-ready");
  }, []);

  useEffect(() => {
    requestedFocusedNodeIdRef.current = layout.envelope?.preference.focusedNodeId ?? null;
  }, [layout.envelope?.preference.focusedNodeId]);

  const onNodesChange = useCallback((changes: NodeChange<AtlasOverviewCanvasNode>[]) => {
    const allowed = changes.filter((change) => change.type === "position" || change.type === "dimensions" || change.type === "select");
    if (!allowed.length) return;
    const next = applyNodeChanges(allowed, nodesRef.current);
    nodesRef.current = next;
    setNodes(next);
  }, []);

  const pushUndo = useCallback((entry: AtlasLayoutUndoEntry) => {
    undoRef.current = appendAtlasLayoutUndo(undoRef.current, entry);
    setUndoCount(undoRef.current.length);
  }, []);

  const moveNodeByKeyboard = useCallback((nodeId: string, dx: number, dy: number) => {
    const target = nodesRef.current.find((node) => node.id === nodeId);
    if (!target || target.draggable === false) return;
    const before = atlasNodeRect(target);
    const next = nodesRef.current.map((node) => node.id === nodeId ? { ...node, position: { x: node.position.x + dx, y: node.position.y + dy } } : node);
    const moved = next.find((node) => node.id === nodeId)!;
    nodesRef.current = next;
    setNodes(next);
    pushUndo({ nodeId, rect: before });
    layout.commit([{ kind: "set_node_rect", nodeId, rect: atlasNodeRect(moved) }]);
    setShowHint(false);
  }, [layout, pushUndo]);

  const undoLayout = useCallback(() => {
    const prior = undoRef.current.pop();
    if (!prior) return;
    setUndoCount(undoRef.current.length);
    const next = nodesRef.current.map((node) => node.id === prior.nodeId ? withAtlasRect(node, prior.rect) : node);
    nodesRef.current = next;
    setNodes(next);
    layout.commit([{ kind: "set_node_rect", nodeId: prior.nodeId, rect: prior.rect }]);
    focusNode(prior.nodeId);
  }, [layout]);

  const selectNode = useCallback((nodeId: string) => {
    setFocusedNodeId(nodeId);
    const next = nodesRef.current.map((node) => ({ ...node, selected: node.id === nodeId }));
    nodesRef.current = next;
    setNodes(next);
    if (requestedFocusedNodeIdRef.current === nodeId && layout.saveState !== "error") return;
    requestedFocusedNodeIdRef.current = nodeId;
    layout.commit([{ kind: "set_focused_node", focusedNodeId: nodeId }]);
  }, [layout]);

  const navigate = useCallback((nodeId: string, event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || !canvas) return;
    if (event.altKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const amount = event.shiftKey ? 80 : 24;
      moveNodeByKeyboard(nodeId, event.key === "ArrowLeft" ? -amount : event.key === "ArrowRight" ? amount : 0, event.key === "ArrowUp" ? -amount : event.key === "ArrowDown" ? amount : 0);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "Enter"].includes(event.key)) return;
    if (event.key === "Enter") {
      if (nodeId === projection.currentLandmarkId) {
        event.preventDefault();
        onViewChange(returnView);
      }
      return;
    }
    event.preventDefault();
    const ordered = canvas.nodes.map((node) => node.id);
    const currentIndex = Math.max(0, ordered.indexOf(nodeId));
    const nextId = event.key === "Home"
      ? projection.currentLandmarkId
      : ordered[Math.min(ordered.length - 1, Math.max(0, currentIndex + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1)))]!;
    selectNode(nextId);
    programmaticMoveRef.current = true;
    void reactFlow.fitView({ nodes: [{ id: nextId }], padding: 0.4, duration: reducedMotion ? 0 : 120, maxZoom: 1.2 })
      .finally(() => { programmaticMoveRef.current = false; focusNode(nextId); });
  }, [canvas, moveNodeByKeyboard, onViewChange, projection.currentLandmarkId, reactFlow, reducedMotion, returnView, selectNode]);

  function focusNode(nodeId: string): void {
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-atlas-node-id="${CSS.escape(nodeId)}"]`)?.focus({ preventScroll: true }));
  }

  function toggleRegion(regionId: string): void {
    if (!layout.envelope) return;
    const current = new Set(layout.envelope.preference.collapsedRegionIds);
    if (current.has(regionId)) {
      for (const region of projection.regions) if (region.id !== regionId && region.id !== "current-path" && region.id !== "current-retrieval") current.add(region.id);
      current.delete(regionId);
    } else {
      current.add(regionId);
    }
    layout.commit([{ kind: "set_collapsed_regions", collapsedRegionIds: [...current].sort() }]);
    requestAnimationFrame(() => focusNode(current.has(regionId) ? `atlas:region:${regionId}` : projection.currentLandmarkId));
  }

  function browseRegion(regionId: string, offset: number): void {
    setRegionWindowOffsets((current) => ({ ...current, [regionId]: Math.max(0, offset) }));
    requestAnimationFrame(() => focusNode(`atlas:region:${regionId}:window`));
  }

  function beginNodeDrag(_event: unknown, node: AtlasOverviewCanvasNode): void {
    gestureStartRef.current = { nodeId: node.id, rect: atlasNodeRect(nodesRef.current.find((candidate) => candidate.id === node.id) ?? node) };
    setShowHint(false);
    setMoreOpen(false);
  }

  function finishNodeDrag(_event: unknown, node: AtlasOverviewCanvasNode): void {
    const prior = gestureStartRef.current;
    gestureStartRef.current = null;
    const current = nodesRef.current.find((candidate) => candidate.id === node.id) ?? node;
    const finalRect = atlasNodeRect({ ...current, position: node.position });
    const next = nodesRef.current.map((candidate) => candidate.id === node.id ? withAtlasRect(candidate, finalRect) : candidate);
    nodesRef.current = next;
    setNodes(next);
    if (!prior || prior.nodeId !== node.id || sameAtlasRect(prior.rect, finalRect)) return;
    pushUndo(prior);
    layout.commit([{ kind: "set_node_rect", nodeId: node.id, rect: finalRect }]);
  }

  function beginNodeResize(nodeId: string): void {
    const node = nodesRef.current.find((candidate) => candidate.id === nodeId);
    if (!node) return;
    gestureStartRef.current = { nodeId, rect: atlasNodeRect(node) };
    setShowHint(false);
    setMoreOpen(false);
  }

  function resizeNode(nodeId: string, rect: AtlasOverviewNodeRect): void {
    const next = nodesRef.current.map((node) => node.id === nodeId ? withAtlasRect(node, rect) : node);
    nodesRef.current = next;
    setNodes(next);
  }

  function finishNodeResize(nodeId: string): void {
    const prior = gestureStartRef.current;
    gestureStartRef.current = null;
    const target = nodesRef.current.find((node) => node.id === nodeId);
    if (!prior || prior.nodeId !== nodeId || !target) return;
    const finalRect = atlasNodeRect(target);
    if (sameAtlasRect(prior.rect, finalRect)) return;
    pushUndo(prior);
    layout.commit([{ kind: "set_node_rect", nodeId, rect: finalRect }]);
  }

  function fitNodeContent(nodeId: string, size: { width: number; height: number }): void {
    const target = nodesRef.current.find((node) => node.id === nodeId);
    if (!target) return;
    const before = atlasNodeRect(target);
    const finalRect = { ...before, width: size.width, height: size.height };
    if (sameAtlasRect(before, finalRect)) return;
    resizeNode(nodeId, finalRect);
    pushUndo({ nodeId, rect: before });
    layout.commit([{ kind: "set_node_rect", nodeId, rect: finalRect }]);
  }

  function fitCurrent(): void {
    programmaticMoveRef.current = true;
    void reactFlow.fitView({ nodes: [{ id: projection.currentLandmarkId }], padding: 0.35, duration: reducedMotion ? 0 : 180, maxZoom: 1.2 })
      .finally(() => { programmaticMoveRef.current = false; focusNode(projection.currentLandmarkId); });
  }

  function home(): void {
    programmaticMoveRef.current = true;
    void reactFlow.fitView({ padding: 0.16, duration: reducedMotion ? 0 : 180, maxZoom: 1 })
      .finally(() => { programmaticMoveRef.current = false; });
  }

  if (!canvas || !layout.envelope) return <div className="atlas-overview-loading" role="status">Loading independent Atlas layout…</div>;
  const expandedCount = canvas.nodes.filter((node) => node.data.expanded).length;
  const additionalCount = Math.max(0, canvas.visibleLandmarkCount - expandedCount);
  const renderComplete = nodes.length === canvas.nodes.length && nodes.every((node) => canvas.nodes.some((candidate) => candidate.id === node.id));
  return (
    <AtlasNodeContext.Provider value={{ focusedNodeId, selectNode, navigate, toggleRegion, browseRegion, openCurrent: () => onViewChange(returnView), resizeStart: beginNodeResize, resize: resizeNode, resizeEnd: finishNodeResize, fitContent: fitNodeContent }}>
    <section className="atlas-overview-canvas" data-atlas-overview-ready data-atlas-render-complete={renderComplete} aria-labelledby="atlas-overview-canvas-title">
      <h1 className="sr-only" id="atlas-overview-canvas-title">Atlas Overview: {projection.landmarks.find((landmark) => landmark.id === projection.currentLandmarkId)?.title}</h1>
      <div className="atlas-canvas-menu">
        {layout.saveState === "error" ? <button className="atlas-save-state error" type="button" onClick={() => void layout.reload()}>Layout not saved · Retry</button> : null}
        <div className="atlas-more-wrap">
          <button className="atlas-icon-button" type="button" aria-expanded={moreOpen} aria-controls="atlas-more-menu" onClick={() => setMoreOpen((open) => !open)}>More</button>
          {moreOpen ? <div id="atlas-more-menu" className="atlas-more-menu">
            <div className="atlas-menu-summary"><strong>Atlas Overview</strong><span>{projection.canonicalEpisodePhase.replaceAll("_", " ")} · {projection.landmarks.length} durable landmarks</span></div>
            <div className="atlas-overview-route-actions" role="group" aria-label="Return to canonical study surface">
              <button type="button" disabled={viewDisabled} onClick={() => { onViewChange(returnView); setMoreOpen(false); }}>Current work</button>
              <button type="button" disabled={viewDisabled} onClick={() => { onViewChange("classic"); setMoreOpen(false); }}>Classic</button>
              <button type="button" disabled={viewDisabled} onClick={() => { onViewChange("outline"); setMoreOpen(false); }}>Outline</button>
              <button type="button" disabled={viewDisabled} onClick={() => { onViewChange("flow"); setMoreOpen(false); }}>Flow</button>
            </div>
            <div className="atlas-region-controls" role="group" aria-label="Atlas history regions">
              {projection.regions.map((region) => {
                const collapsed = layout.envelope!.preference.collapsedRegionIds.includes(region.id);
                return <button key={region.id} type="button" aria-pressed={!collapsed} onClick={() => { toggleRegion(region.id); setMoreOpen(false); }}>{collapsed ? "Expand" : "Collapse"} {region.title} <span>{region.landmarkIds.length}</span></button>;
              })}
            </div>
            <div className="atlas-layout-actions" role="group" aria-label="Atlas layout actions">
              <button type="button" disabled={undoCount === 0} onClick={() => { undoLayout(); setMoreOpen(false); }}>Undo layout change</button>
              <button type="button" onClick={() => { undoRef.current = []; setUndoCount(0); layout.commit([{ kind: "reset_layout" }]); initializedRef.current = false; setShowOverview(false); setMoreOpen(false); }}>Tidy canvas</button>
              <button type="button" onClick={() => { void onReload(); setMoreOpen(false); }}>Refresh history</button>
            </div>
          </div> : null}
        </div>
      </div>
      <div className="atlas-overview-stage">
        <ReactFlow<AtlasOverviewCanvasNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={atlasNodeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStart={beginNodeDrag}
          onNodeDrag={() => setShowHint(false)}
          onNodeDragStop={finishNodeDrag}
          onMoveEnd={(_event, viewport: Viewport) => { if (!programmaticMoveRef.current) layout.commit([{ kind: "set_viewport", viewport }]); }}
          onPaneClick={() => setMoreOpen(false)}
          minZoom={0.2}
          maxZoom={2.2}
          deleteKeyCode={null}
          nodesConnectable={false}
          connectOnClick={false}
          elementsSelectable
          onlyRenderVisibleElements
          panOnScroll
          zoomOnPinch
          proOptions={{ hideAttribution: true }}
          aria-label="Atlas Overview long-history canvas"
        >
          <Background variant={BackgroundVariant.Dots} gap={28} size={1} color="rgba(43, 61, 68, 0.18)" />
          {showOverview ? <MiniMap pannable zoomable ariaLabel="Atlas Overview minimap" nodeColor={(node) => node.id === projection.currentLandmarkId ? "#2f6682" : node.id.startsWith("atlas:region:") ? "#9a793f" : "#718676"} maskColor="rgba(246, 242, 231, 0.78)" /> : null}
        </ReactFlow>
        {showHint ? <div className="atlas-canvas-hint" role="status"><span>Drag a landmark by its Move row. Select it to resize.</span><button type="button" aria-label="Dismiss movement hint" onClick={() => setShowHint(false)}>Dismiss</button></div> : null}
        <p className="sr-only" id="atlas-keyboard-instructions">Plain arrow keys navigate between landmarks. Alt plus an arrow moves the focused landmark by 24 pixels. Shift plus Alt plus an arrow moves it by 80 pixels. Select a landmark to reveal resize handles, Taller, and Fit. Layout undo is session-only and saves the restored landmark rectangle.</p>
        <div className="atlas-overview-controls" role="group" aria-label="Atlas Overview canvas controls">
          <button type="button" aria-label="Zoom out" onClick={() => { setShowHint(false); void reactFlow.zoomOut({ duration: reducedMotion ? 0 : 160 }); }}>−</button>
          <button type="button" aria-label="Zoom in" onClick={() => { setShowHint(false); void reactFlow.zoomIn({ duration: reducedMotion ? 0 : 160 }); }}>+</button>
          <button type="button" onClick={fitCurrent}>Fit current</button>
          <button type="button" onClick={home}>Home</button>
          <button type="button" aria-pressed={showOverview} onClick={() => setShowOverview((shown) => !shown)}>Overview</button>
          <button type="button" aria-expanded={showCanvasHelp} aria-controls="atlas-canvas-help" onClick={() => setShowCanvasHelp((shown) => !shown)}>Canvas Help</button>
        </div>
        {showCanvasHelp ? <aside id="atlas-canvas-help" className="atlas-canvas-help" aria-label="Atlas canvas help"><strong>Arrange the Atlas</strong><p>Drag a card to move it. Select it, then drag a handle or choose Taller. Choose Fit to size it to its content. Plain arrow keys navigate; Alt+Arrow moves by 24 pixels, and Shift+Alt+Arrow moves by 80 pixels. Undo is in More.</p><button type="button" onClick={() => setShowCanvasHelp(false)}>Close help</button></aside> : null}
        <p className="atlas-canvas-caption">Atlas Overview · <span className="atlas-overview-density" aria-label="Default Atlas density"><strong>{expandedCount}</strong> expanded · <strong>{additionalCount}</strong> additional visible</span></p>
      </div>
      <span className="sr-only" role="status" aria-live="polite">Layout {layout.saveState}{layout.error ? ` · ${layout.error}` : ""}. Study version {projection.studyVersion} unchanged.</span>
    </section>
    </AtlasNodeContext.Provider>
  );
}

function AtlasLandmarkNode({ id, data, selected, width, height }: NodeProps<AtlasOverviewCanvasNode>) {
  const context = useContext(AtlasNodeContext);
  const statusRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  if (!context) return null;
  const landmark = data.landmark;
  const collapsed = landmark === null;
  const currentWidth = width ?? (data.expanded ? 336 : 232);
  const currentHeight = height ?? (data.expanded ? 220 : 132);
  const maximumWidth = Math.max(280, Math.min(760, window.innerWidth - 72));
  const fitContent = () => {
    if (!statusRef.current || !bodyRef.current) return;
    const naturalHeight = Math.ceil(statusRef.current.getBoundingClientRect().height + bodyRef.current.scrollHeight + 4);
    context.fitContent(id, { width: currentWidth, height: Math.min(ATLAS_MAXIMUM_NODE_HEIGHT, Math.max(ATLAS_MINIMUM_NODE_HEIGHT, naturalHeight)) });
  };
  return (
    <div
      className={`atlas-overview-landmark ${collapsed ? "collapsed-region" : landmark.kind} ${landmark?.status ?? "collapsed"} ${data.current ? "current" : ""} ${data.expanded ? "expanded" : "compact"}`}
      data-atlas-node-id={id}
      role="group"
      tabIndex={context.focusedNodeId === id ? 0 : -1}
      aria-current={data.current ? "step" : undefined}
      aria-describedby="atlas-keyboard-instructions"
      aria-label={collapsed ? `${data.region.title}. ${data.collapsedCount} landmarks collapsed.` : `${landmark.title}. ${landmark.status.replaceAll("_", " ")}.`}
      onFocus={() => context.selectNode(id)}
      onKeyDown={(event) => context.navigate(id, event)}
    >
      <NodeResizer
        nodeId={id}
        isVisible={selected}
        minWidth={ATLAS_MINIMUM_NODE_WIDTH}
        minHeight={ATLAS_MINIMUM_NODE_HEIGHT}
        maxWidth={maximumWidth}
        maxHeight={ATLAS_MAXIMUM_NODE_HEIGHT}
        handleClassName="atlas-resize-handle"
        lineClassName="atlas-resize-line"
        onResizeStart={() => context.resizeStart(id)}
        onResize={(_event, params) => context.resize(id, { x: params.x, y: params.y, width: params.width, height: params.height })}
        onResizeEnd={() => context.resizeEnd(id)}
      />
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <header ref={statusRef} className="atlas-landmark-status-row node-drag-surface" title={`Drag to move ${collapsed ? data.region.title : landmark.title}`}>
        <span className="atlas-drag-label" aria-hidden="true"><span>⠿</span><small>Move</small></span>
        <SemanticLandmarkStatus kind={collapsed ? "review" : landmark.kind} label={collapsed ? data.aggregateMode === "window" ? "Bounded history window" : "Named history region" : statusLabel(landmark)} />
        <div className="atlas-size-controls nodrag nopan nowheel">
          <span className="atlas-node-size" aria-hidden="true">{Math.round(currentWidth)} × {Math.round(currentHeight)}</span>
          {selected && currentHeight < ATLAS_MAXIMUM_NODE_HEIGHT ? <button type="button" aria-label={`Make ${collapsed ? data.region.title : landmark.title} taller`} onClick={() => context.fitContent(id, { width: currentWidth, height: Math.min(ATLAS_MAXIMUM_NODE_HEIGHT, currentHeight + 160) })}>Taller</button> : null}
          {selected ? <button type="button" onClick={fitContent}>Fit</button> : null}
        </div>
      </header>
      <div ref={bodyRef} className="atlas-landmark-body nodrag nopan nowheel">
        {collapsed ? <><h3>{data.region.title}</h3><p>{data.collapsedCount} landmarks resting</p>{data.aggregateMode === "window" ? <div className="atlas-window-actions">{data.omittedBefore > 0 ? <button type="button" className="nodrag nopan nowheel" onClick={() => context.browseRegion(data.region.id, Math.max(0, data.windowOffset - ATLAS_WINDOW_STEP))}>Earlier landmarks</button> : null}{data.omittedAfter > 0 ? <button type="button" className="nodrag nopan nowheel" onClick={() => context.browseRegion(data.region.id, data.windowOffset + ATLAS_WINDOW_STEP)}>Later landmarks</button> : null}</div> : <button type="button" className="nodrag nopan nowheel" onClick={() => context.toggleRegion(data.region.id)}>Expand region</button>}</> : <><h3>{landmark.title}</h3>{data.expanded ? <p>{landmark.summary}</p> : null}<small>{landmark.kind === "evidence" ? "Evidence record" : "Opening this landmark creates no evidence"}</small>{data.current ? <button type="button" className="nodrag nopan nowheel" onClick={context.openCurrent}>Open current work</button> : null}</>}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

function statusLabel(landmark: AtlasOverviewLandmark): string {
  if (landmark.status === "complete" && landmark.kind === "objective") return "Demonstrated now or after recorded review";
  if (landmark.status === "due") return "Review due";
  if (landmark.status === "needs_revisit") return "Needs revisit";
  if (landmark.status === "non_evidentiary") return "Optional · not evidence";
  return landmark.status.replaceAll("_", " ");
}

function atlasNodeRect(node: AtlasOverviewCanvasNode): AtlasOverviewNodeRect {
  return {
    x: node.position.x,
    y: node.position.y,
    width: numericDimension(node.style?.width) || node.measured?.width || node.width || 232,
    height: numericDimension(node.style?.height) || node.measured?.height || node.height || 132
  };
}

function withAtlasRect(node: AtlasOverviewCanvasNode, rect: AtlasOverviewNodeRect): AtlasOverviewCanvasNode {
  const unmeasured = { ...node };
  delete unmeasured.measured;
  delete unmeasured.width;
  delete unmeasured.height;
  return { ...unmeasured, position: { x: rect.x, y: rect.y }, style: { ...node.style, width: rect.width, height: rect.height } };
}

function numericDimension(value: number | string | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sameAtlasRect(left: AtlasOverviewNodeRect, right: AtlasOverviewNodeRect): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}
