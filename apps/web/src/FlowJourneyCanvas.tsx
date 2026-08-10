import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  getBezierPath,
  getViewportForBounds,
  useReactFlow,
  useNodesInitialized,
  type EdgeProps,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
  type Viewport
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  publicFlowProjectionSchema,
  type FlowLayoutOperation,
  type FlowLayoutPreference,
  type FlowNodeRect,
  type PublicFlowNode,
  type PublicFlowProjection
} from "@atlas/contracts";
import {
  buildFlowCanvasModel,
  constrainJourneyMove,
  FLOW_MAXIMUM_MANUAL_HEIGHT,
  journeyNodeRects,
  type JourneyCanvasNode
} from "./flow-layout.js";
import { useFlowLayoutManager } from "./flow-layout-context.js";
import { TrustedLocalMedia } from "./trusted-local-media.js";
import type { StudyView } from "./ViewControl.js";
import { SemanticLandmarkStatus, type SemanticLandmarkKind } from "./SemanticLandmarkStatus.js";

type ActivePanelContextValue = {
  projection: PublicFlowProjection;
  activePanel: ReactNode;
  activeFooter: ReactNode;
  panelMatches: boolean;
  focusTargetId: string;
  focusedNodeId: string;
  reducedMotion: boolean;
  selectNode: (nodeId: string) => void;
  navigate: (nodeId: string, event: ReactKeyboardEvent<HTMLElement>) => void;
  resizeStart: () => void;
  resize: (nodeId: string, rect: FlowNodeRect) => void;
  resizeSize: (nodeId: string, size: { width: number; height: number }) => void;
  resizeEnd: (nodeId: string) => void;
  fitContent: (nodeId: string, size: { width: number; height: number }) => void;
  isManualSized: (nodeId: string, canonicalNodeId: string | null) => boolean;
  openOutline: () => void;
};

type FlowLayoutSnapshot = {
  rects: Record<string, FlowNodeRect>;
  manualSizedNodeIds: string[];
};

// Flow can remount while a study advances from assessment to instruction. Keep
// only the last runtime-active waypoint here so that transition remains visible;
// persisted focus and viewport preferences still own page-reload restoration.
const runtimeActiveNodeByStudy = new Map<string, { nodeId: string; studyVersion: number }>();

const ActivePanelContext = createContext<ActivePanelContextValue | null>(null);
const journeyNodeTypes = { journey: JourneyLandmarkNode };
const journeyEdgeTypes = { atlas: AtlasEdge };

export function FlowJourneyCanvas(props: {
  studyId: string;
  studyVersion: number;
  reducedMotion: boolean;
  activePanel: ReactNode;
  activePanelEntityId: string;
  activeFooter?: ReactNode;
  focusTargetId: string;
  onViewChange: (view: StudyView) => void;
  viewDisabled?: boolean;
}) {
  return (
    <ReactFlowProvider>
      <FlowJourneyContent {...props} />
    </ReactFlowProvider>
  );
}

function FlowJourneyContent({
  studyId,
  studyVersion,
  reducedMotion: requestedReducedMotion,
  activePanel,
  activePanelEntityId,
  activeFooter = null,
  focusTargetId,
  onViewChange,
  viewDisabled = false
}: {
  studyId: string;
  studyVersion: number;
  reducedMotion: boolean;
  activePanel: ReactNode;
  activePanelEntityId: string;
  activeFooter?: ReactNode;
  focusTargetId: string;
  onViewChange: (view: StudyView) => void;
  viewDisabled?: boolean;
}) {
  const [projection, setProjection] = useState<PublicFlowProjection | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<JourneyCanvasNode[]>([]);
  const [focusedNodeId, setFocusedNodeId] = useState("");
  const [canvasSize, setCanvasSize] = useState({ width: 1_366, height: 768 });
  const [showOverview, setShowOverview] = useState(false);
  const [showHint, setShowHint] = useState(true);
  const [showCanvasHelp, setShowCanvasHelp] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [systemReducedMotion, setSystemReducedMotion] = useState(false);
  const [localManualSizedNodeIds, setLocalManualSizedNodeIds] = useState<Set<string>>(() => new Set());
  const requestRef = useRef<AbortController | null>(null);
  const requestSequenceRef = useRef(0);
  const shellRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef<JourneyCanvasNode[]>([]);
  const instanceRef = useRef<ReactFlowInstance<JourneyCanvasNode> | null>(null);
  const initialViewAppliedRef = useRef(false);
  const runtimeActiveNode = runtimeActiveNodeByStudy.get(studyId);
  const previousActiveRef = useRef<string | null>(runtimeActiveNode && runtimeActiveNode.studyVersion <= studyVersion ? runtimeActiveNode.nodeId : null);
  const previousCoachChildIdRef = useRef<string | null | undefined>(undefined);
  const undoRef = useRef<FlowLayoutSnapshot[]>([]);
  const gestureSnapshotRef = useRef<FlowLayoutSnapshot | null>(null);
  const retryShouldRestoreFocusRef = useRef(false);
  const programmaticMoveUntilRef = useRef(0);
  const cameraTravelRef = useRef<Promise<boolean>>(Promise.resolve(false));
  const requestedFocusedNodeIdRef = useRef<string | null>(null);
  const reactFlow = useReactFlow<JourneyCanvasNode>();
  const nodesInitialized = useNodesInitialized();
  const layout = useFlowLayoutManager();
  const commitLayout = layout.commit;
  const reloadLayout = layout.reload;
  const layoutSaveStateRef = useRef(layout.saveState);
  layoutSaveStateRef.current = layout.saveState;
  // Save acknowledgements replace the envelope and its arrays even when their
  // contents are unchanged. Stabilize sizing membership so a status-only
  // update cannot recreate node context and restart every content-fit observer.
  const manualSizedNodeIdsKey = JSON.stringify([...(layout.envelope?.preference.manualSizedNodeIds ?? [])].sort());
  const manualSizedNodeIds = useMemo(() => JSON.parse(manualSizedNodeIdsKey) as string[], [manualSizedNodeIdsKey]);
  const manualSizedNodeIdSet = useMemo(() => new Set(manualSizedNodeIds), [manualSizedNodeIds]);
  const reducedMotion = requestedReducedMotion || systemReducedMotion;

  useEffect(() => {
    requestedFocusedNodeIdRef.current = layout.envelope?.preference.focusedNodeId ?? null;
  }, [layout.envelope?.preference.focusedNodeId]);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setSystemReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = { width: Math.max(768, entry.contentRect.width), height: Math.max(520, entry.contentRect.height) };
      setCanvasSize((current) => current.width === next.width && current.height === next.height ? current : next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading, error]);

  const loadProjection = useCallback(async () => {
    const requestSequence = ++requestSequenceRef.current;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/studies/${studyId}/flow`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("The server could not derive the current Flow journey.");
      const parsed = publicFlowProjectionSchema.parse(await response.json());
      if (requestSequence !== requestSequenceRef.current) return;
      setProjection(parsed);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "The server could not derive the current Flow journey.");
    } finally {
      if (requestSequence === requestSequenceRef.current) setLoading(false);
    }
  }, [studyId]);

  useEffect(() => {
    void loadProjection();
    return () => requestRef.current?.abort();
  }, [loadProjection, studyVersion]);

  const canvasLayout = useStableFlowCanvasLayout(layout.envelope?.preference ?? null);
  const canvas = useMemo(() => projection && canvasLayout ? buildFlowCanvasModel(projection, {
    nodeRects: canvasLayout.nodeRects,
    collapsedRegionIds: canvasLayout.collapsedRegionIds,
    viewportWidth: canvasSize.width,
    viewportHeight: canvasSize.height
  }) : null, [canvasLayout, canvasSize.height, canvasSize.width, projection]);

  useEffect(() => {
    if (!canvas) return;
    setNodes((current) => reconcileJourneyCanvasNodes(current, canvas.nodes));
    setLocalManualSizedNodeIds((current) => {
      const visibleDerivedIds = new Set(canvas.nodes.filter((node) => node.data.canonicalNodeId === null).map((node) => node.id));
      const next = new Set([...current].filter((nodeId) => visibleDerivedIds.has(nodeId)));
      return next.size === current.size ? current : next;
    });
  }, [canvas]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const activeNode = projection?.nodes.find((node) => node.id === projection.activeNodeId) ?? null;
  const panelMatches = activeNode?.canonicalEntityId === activePanelEntityId;
  const activeNodeRendered = projection ? nodes.some((node) => node.id === projection.activeNodeId) : false;
  const activeNodeIdRef = useRef<string | null>(null);
  activeNodeIdRef.current = projection?.activeNodeId ?? null;

  const fitNodes = useCallback((nodeIds: string[], padding = 0.24): Promise<boolean> => {
    if (!nodeIds.length) return Promise.resolve(false);
    const viewportElement = canvasRef.current;
    const currentViewport = reactFlow.getViewport();
    // Prefer the canonical node rectangles. DOM rectangles are already camera-
    // transformed and can briefly disagree with getViewport while a saved
    // cross-viewport camera is being restored.
    const bounds = journeyBounds(nodesRef.current, nodeIds)
      ?? (viewportElement ? journeyDomBounds(viewportElement, nodeIds, currentViewport) : null);
    if (!bounds) return Promise.resolve(false);
    const width = viewportElement?.clientWidth ?? canvasSize.width;
    const height = viewportElement?.clientHeight ?? canvasSize.height;
    if (bounds.width <= 0 || bounds.height <= 0 || width <= 0 || height <= 0) return Promise.resolve(false);
    programmaticMoveUntilRef.current = Date.now() + 120;
    const viewport = getViewportForBounds(bounds, width, height, 0.5, 1.08, padding);
    return reactFlow.setViewport(viewport, { duration: 0 }).then(() => true);
  }, [canvasSize.height, canvasSize.width, reactFlow]);

  const fitActiveNode = useCallback((nodeId: string): Promise<boolean> => fitNodes([nodeId], 0.3), [fitNodes]);

  const ensureNodesVisible = useCallback((nodeIds: string[], padding = 0.3): Promise<boolean> => new Promise((resolve) => {
    // React Flow resolves setViewport before Chrome has necessarily painted the
    // translated node layer. Wait through the next paint boundary so a layout
    // saved at another supported viewport cannot be mistaken for visible.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (journeyNodesInsideViewport(canvasRef.current, nodeIds)) {
        resolve(true);
        return;
      }
      void fitNodes(nodeIds, padding).then(resolve);
    }));
  }), [fitNodes]);

  useEffect(() => {
    if (!canvas || !layout.envelope || !instanceRef.current || initialViewAppliedRef.current || nodes.length === 0 || !nodesInitialized) return;
    const initialActiveNodeId = projection?.activeNodeId ?? null;
    const initialActiveTransitioned = previousActiveRef.current !== null && previousActiveRef.current !== initialActiveNodeId;
    const savedFocus = layout.envelope.preference.focusedNodeId;
    const visibleFocus = savedFocus && canvas.nodes.some((node) => node.id === savedFocus) ? savedFocus : initialActiveNodeId ?? canvas.nodes[0]?.id ?? "";
    const frame = requestAnimationFrame(() => {
      if (initialViewAppliedRef.current) return;
      initialViewAppliedRef.current = true;
      if (initialActiveTransitioned && initialActiveNodeId && panelMatches) {
        cameraTravelRef.current = fitActiveNode(initialActiveNodeId);
      } else if (layout.envelope!.layoutRevision > 0) {
        programmaticMoveUntilRef.current = Date.now() + 120;
        cameraTravelRef.current = reactFlow.setViewport(layout.envelope!.preference.viewport, { duration: 0 })
          .then(() => visibleFocus ? ensureNodesVisible([visibleFocus]) : true);
      } else {
        cameraTravelRef.current = fitNodes(canvas.focusNodeIds);
      }
      setFocusedNodeId(visibleFocus);
      if (visibleFocus !== savedFocus) {
        requestedFocusedNodeIdRef.current = visibleFocus || null;
        commitLayout([{ kind: "set_focused_node", focusedNodeId: visibleFocus || null }]);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, commitLayout, ensureNodesVisible, fitActiveNode, fitNodes, layout.envelope, nodes.length, nodesInitialized, panelMatches, projection, reactFlow]);

  useEffect(() => {
    if (!initialViewAppliedRef.current || !nodesInitialized || !focusedNodeId) return;
    // A saved camera can be valid at its original window size but place the
    // focused waypoint outside a newly restored or zoom-adjusted viewport.
    // Recheck after the initial camera/layout paint and after later resizes.
    const timeout = window.setTimeout(() => {
      void ensureNodesVisible([focusedNodeId]);
    }, 160);
    return () => window.clearTimeout(timeout);
  }, [canvasSize.height, canvasSize.width, ensureNodesVisible, focusedNodeId, nodesInitialized]);

  const focusActiveWork = useCallback((force = false) => {
    const shell = shellRef.current;
    const activeNodeId = projection?.activeNodeId;
    if (!panelMatches || !shell || !activeNodeId) return;
    let attempts = 0;
    let forceNextFocus = force;
    const focusWhenMounted = () => {
      if (shellRef.current !== shell || !shell.isConnected) return;
      const activeHost = shell.querySelector<HTMLElement>(`[data-flow-node-focus="${CSS.escape(activeNodeId)}"]`);
      const target = activeHost?.querySelector<HTMLElement>(`#${CSS.escape(focusTargetId)}`) ?? null;
      if (target) {
        const focused = document.activeElement;
        const focusWasLost = focused === document.body || !(focused instanceof HTMLElement) || !focused.isConnected;
        if (forceNextFocus || focusWasLost) target.focus({ preventScroll: true });
        forceNextFocus = false;
      }
      attempts += 1;
      // React Flow can reconcile the parent-owned panel into its successor node
      // after the first successful focus. Keep a short, non-stealing watch so a
      // detached predecessor cannot strand keyboard focus on document.body.
      if (attempts < 60) requestAnimationFrame(focusWhenMounted);
    };
    requestAnimationFrame(focusWhenMounted);
  }, [focusTargetId, panelMatches, projection?.activeNodeId]);

  useEffect(() => {
    if (!activeNodeRendered || !panelMatches || !projection) return;
    let cancelled = false;
    let retryFrame = 0;
    const nextActiveNodeId = projection.activeNodeId;
    const fitPendingTransition = () => {
      const previousActiveNodeId = previousActiveRef.current;
      if (cancelled || previousActiveNodeId === null || previousActiveNodeId === nextActiveNodeId) return;
      void fitActiveNode(nextActiveNodeId).then((result) => {
        if (cancelled || activeNodeIdRef.current !== nextActiveNodeId) return;
        if (!result) {
          retryFrame = requestAnimationFrame(fitPendingTransition);
          return;
        }
        previousActiveRef.current = nextActiveNodeId;
        runtimeActiveNodeByStudy.set(studyId, { nodeId: nextActiveNodeId, studyVersion });
        setFocusedNodeId(nextActiveNodeId);
        requestedFocusedNodeIdRef.current = nextActiveNodeId;
        commitLayout([{ kind: "set_focused_node", focusedNodeId: nextActiveNodeId }]);
        requestAnimationFrame(() => focusActiveWork());
      });
    };
    focusActiveWork();
    retryFrame = requestAnimationFrame(fitPendingTransition);
    const settledFocus = window.setTimeout(focusActiveWork, 320);
    return () => {
      cancelled = true;
      cancelAnimationFrame(retryFrame);
      window.clearTimeout(settledFocus);
    };
  }, [activeNodeRendered, commitLayout, fitActiveNode, focusActiveWork, panelMatches, projection, studyId, studyVersion]);

  useEffect(() => {
    if (!projection || !activeNode || !activeNodeRendered || !nodesInitialized || !panelMatches) return;
    const previous = previousActiveRef.current;
    if (previous === null) {
      previousActiveRef.current = projection.activeNodeId;
      let cancelled = false;
      let focusFrame = 0;
      void cameraTravelRef.current.finally(() => {
        if (!cancelled) {
          runtimeActiveNodeByStudy.set(studyId, { nodeId: projection.activeNodeId, studyVersion });
          focusFrame = requestAnimationFrame(() => focusActiveWork());
        }
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(focusFrame);
      };
    }
    if (previous === projection.activeNodeId) {
      runtimeActiveNodeByStudy.set(studyId, { nodeId: projection.activeNodeId, studyVersion });
      if (retryShouldRestoreFocusRef.current) {
        retryShouldRestoreFocusRef.current = false;
        requestAnimationFrame(() => focusActiveWork());
      }
      return;
    }
  }, [activeNode, activeNodeRendered, focusActiveWork, nodesInitialized, panelMatches, projection, studyId, studyVersion]);

  const beginGesture = useCallback(() => {
    if (gestureSnapshotRef.current) return;
    gestureSnapshotRef.current = {
      rects: journeyNodeRects(nodesRef.current),
      manualSizedNodeIds
    };
  }, [manualSizedNodeIds]);

  const finishGesture = useCallback((nodeId: string, finalNodes: JourneyCanvasNode[] = nodesRef.current) => {
    const snapshot = gestureSnapshotRef.current;
    gestureSnapshotRef.current = null;
    nodesRef.current = finalNodes;
    setNodes(finalNodes);
    const target = finalNodes.find((node) => node.id === nodeId);
    const canonicalNodeId = target?.data.canonicalNodeId;
    if (!snapshot || !canonicalNodeId) return;
    const finalRects = journeyNodeRects(finalNodes);
    const before = snapshot.rects[canonicalNodeId];
    const after = finalRects[canonicalNodeId];
    if (before && after && !sameFlowRect(before, after)) {
      undoRef.current = [...undoRef.current.slice(-23), snapshot];
      commitLayout([{ kind: "set_node_rect", nodeId: canonicalNodeId, rect: after }]);
    }
  }, [commitLayout]);

  const resize = useCallback((nodeId: string, rect: FlowNodeRect) => {
    const next = nodesRef.current.map((node) => node.id === nodeId ? {
      ...node,
      position: { x: rect.x, y: rect.y },
      style: { ...node.style, width: rect.width, height: rect.height }
    } : node);
    nodesRef.current = next;
    setNodes(next);
  }, []);

  const resizeSize = useCallback((nodeId: string, size: { width: number; height: number }) => {
    const target = nodesRef.current.find((node) => node.id === nodeId);
    if (!target) return;
    const priorWidth = numericDimension(target.style?.width);
    const priorHeight = numericDimension(target.style?.height);
    if (priorWidth > 0 && priorHeight > 0 && Math.abs(priorWidth - size.width) < 1 && Math.abs(priorHeight - size.height) < 1) return;
    const next = nodesRef.current.map((node) => node.id === nodeId ? {
      ...node,
      style: { ...node.style, width: size.width, height: size.height }
    } : node);
    nodesRef.current = next;
    setNodes(next);
  }, []);

  const finishResize = useCallback((nodeId: string) => {
    const target = nodesRef.current.find((node) => node.id === nodeId);
    const snapshot = gestureSnapshotRef.current;
    gestureSnapshotRef.current = null;
    setNodes(nodesRef.current);
    if (!target) return;
    const canonicalNodeId = target.data.canonicalNodeId;
    if (!canonicalNodeId) {
      setLocalManualSizedNodeIds((current) => new Set(current).add(nodeId));
      return;
    }
    const finalRects = journeyNodeRects(nodesRef.current);
    const finalRect = finalRects[canonicalNodeId];
    const priorRect = snapshot?.rects[canonicalNodeId];
    const rectChanged = Boolean(priorRect && finalRect && !sameFlowRect(priorRect, finalRect));
    if (rectChanged && snapshot) undoRef.current = [...undoRef.current.slice(-23), snapshot];
    const operations: FlowLayoutOperation[] = rectChanged && finalRect
      ? [{ kind: "set_node_rect" as const, nodeId: canonicalNodeId, rect: finalRect }]
      : [];
    if (!manualSizedNodeIdSet.has(canonicalNodeId)) {
      operations.push({ kind: "set_node_sizing" as const, nodeId: canonicalNodeId, mode: "manual" });
    }
    if (operations.length) commitLayout(operations);
  }, [commitLayout, manualSizedNodeIdSet]);

  const fitContent = useCallback((nodeId: string, size: { width: number; height: number }) => {
    const target = nodesRef.current.find((node) => node.id === nodeId);
    if (!target) return;
    const before: FlowLayoutSnapshot = {
      rects: journeyNodeRects(nodesRef.current),
      manualSizedNodeIds
    };
    const next = nodesRef.current.map((node) => node.id === nodeId ? {
      ...node,
      style: { ...node.style, width: size.width, height: size.height }
    } : node);
    nodesRef.current = next;
    setNodes(next);
    const canonicalNodeId = target.data.canonicalNodeId;
    if (!canonicalNodeId) {
      setLocalManualSizedNodeIds((current) => {
        const updated = new Set(current);
        updated.delete(nodeId);
        return updated;
      });
      return;
    }
    const rect = journeyNodeRects(next)[canonicalNodeId];
    if (!rect) return;
    const after = journeyNodeRects(next);
    if (!sameFlowRects(before.rects, after) || before.manualSizedNodeIds.includes(canonicalNodeId)) undoRef.current = [...undoRef.current.slice(-23), before];
    commitLayout([
      { kind: "set_node_rect", nodeId: canonicalNodeId, rect },
      { kind: "set_node_sizing", nodeId: canonicalNodeId, mode: "auto" }
    ]);
  }, [commitLayout, manualSizedNodeIds]);

  const isManualSized = useCallback((nodeId: string, canonicalNodeId: string | null) => canonicalNodeId
    ? manualSizedNodeIdSet.has(canonicalNodeId)
    : localManualSizedNodeIds.has(nodeId), [localManualSizedNodeIds, manualSizedNodeIdSet]);

  const selectNode = useCallback((nodeId: string) => {
    setFocusedNodeId(nodeId);
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === nodeId })));
    if (!nodesRef.current.some((node) => node.id === nodeId && node.data.canonicalNodeId !== null)) return;
    if (requestedFocusedNodeIdRef.current === nodeId && layoutSaveStateRef.current !== "error") return;
    requestedFocusedNodeIdRef.current = nodeId;
    commitLayout([{ kind: "set_focused_node", focusedNodeId: nodeId }]);
  }, [commitLayout]);

  const focusNode = useCallback((nodeId: string) => {
    selectNode(nodeId);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-flow-node-focus="${CSS.escape(nodeId)}"]`)?.focus({ preventScroll: true }));
  }, [selectNode]);

  const coachChildId = projection?.coachChildren[0]?.id ?? null;
  useEffect(() => {
    if (!coachChildId) {
      previousCoachChildIdRef.current = null;
      return;
    }
    if (!nodesInitialized || !nodes.some((node) => node.id === coachChildId) || !projection) return;
    const previousCoachChildId = previousCoachChildIdRef.current;
    previousCoachChildIdRef.current = coachChildId;
    if (previousCoachChildId === undefined || previousCoachChildId === coachChildId) return;
    const frame = requestAnimationFrame(() => {
      void ensureNodesVisible([projection.activeNodeId, coachChildId], 0.2).then(() => {
        if (previousCoachChildIdRef.current === coachChildId) focusNode(coachChildId);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [coachChildId, ensureNodesVisible, focusNode, nodes, nodesInitialized, projection]);

  const undo = useCallback(() => {
    const prior = undoRef.current.pop();
    if (!prior) return;
    const next = nodesRef.current.map((node) => {
      const canonicalId = node.data.canonicalNodeId;
      const rect = canonicalId ? prior.rects[canonicalId] : null;
      if (!rect) return node;
      const unmeasured = { ...node };
      delete unmeasured.measured;
      delete unmeasured.width;
      delete unmeasured.height;
      return { ...unmeasured, position: { x: rect.x, y: rect.y }, style: { ...node.style, width: rect.width, height: rect.height } };
    });
    nodesRef.current = next;
    setNodes(next);
    const currentManual = manualSizedNodeIdSet;
    const desiredManual = new Set(prior.manualSizedNodeIds);
    const sizingNodeIds = new Set([...currentManual, ...desiredManual]);
    commitLayout([
      ...Object.entries(prior.rects).map(([nodeId, rect]) => ({ kind: "set_node_rect" as const, nodeId, rect })),
      ...[...sizingNodeIds].map((nodeId) => ({ kind: "set_node_sizing" as const, nodeId, mode: desiredManual.has(nodeId) ? "manual" as const : "auto" as const }))
    ]);
  }, [commitLayout, manualSizedNodeIdSet]);

  const moveByKeyboard = useCallback((nodeId: string, dx: number, dy: number) => {
    const target = nodesRef.current.find((node) => node.id === nodeId);
    if (!target) return;
    const before: FlowLayoutSnapshot = {
      rects: journeyNodeRects(nodesRef.current),
      manualSizedNodeIds
    };
    const next = constrainJourneyMove(nodesRef.current, nodeId, { x: target.position.x + dx, y: target.position.y + dy });
    if (next === nodesRef.current) return;
    nodesRef.current = next;
    setNodes(next);
    if (target.data.canonicalNodeId !== null) {
      undoRef.current = [...undoRef.current.slice(-23), before];
      const rect = journeyNodeRects(next)[target.data.canonicalNodeId];
      if (rect) commitLayout([{ kind: "set_node_rect", nodeId: target.data.canonicalNodeId, rect }]);
    }
  }, [commitLayout, manualSizedNodeIds]);

  const navigate = useCallback((nodeId: string, event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || isNativeInteractiveTarget(event.target)) return;
    if (event.altKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const amount = event.shiftKey ? 80 : 24;
      moveByKeyboard(nodeId, event.key === "ArrowLeft" ? -amount : event.key === "ArrowRight" ? amount : 0, event.key === "ArrowUp" ? -amount : event.key === "ArrowDown" ? amount : 0);
      return;
    }
    if (event.key === "Enter" && nodeId === projection?.activeNodeId) {
      event.preventDefault();
      focusActiveWork(true);
      return;
    }
    const ordered = [...nodesRef.current].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y);
    const index = ordered.findIndex((node) => node.id === nodeId);
    let target: JourneyCanvasNode | undefined;
    if (event.key === "Home") target = ordered.find((node) => node.data.kind === "trailhead") ?? ordered[0];
    else if (event.key === "End") target = ordered.find((node) => node.id === projection?.activeNodeId) ?? ordered.at(-1);
    else if (event.key === "ArrowLeft") target = ordered[index - 1];
    else if (event.key === "ArrowRight") target = ordered[index + 1];
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const current = ordered[index];
      if (current) {
        const candidates = ordered.filter((candidate) => candidate.id !== current.id && (event.key === "ArrowUp" ? candidate.position.y < current.position.y : candidate.position.y > current.position.y));
        target = candidates.sort((a, b) => Math.abs(a.position.x - current.position.x) - Math.abs(b.position.x - current.position.x))[0];
      }
    }
    if (target) {
      event.preventDefault();
      focusNode(target.id);
    }
  }, [focusActiveWork, focusNode, moveByKeyboard, projection?.activeNodeId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isNativeInteractiveTarget(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      }
      if (event.key === "Escape" && projection && shellRef.current?.contains(document.activeElement)) {
        const activeFocus = document.querySelector<HTMLElement>(`[data-flow-node-focus="${CSS.escape(projection.activeNodeId)}"]`);
        if (activeFocus && document.activeElement !== activeFocus) {
          event.preventDefault();
          activeFocus.focus({ preventScroll: true });
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [projection, undo]);

  const onNodesChange = useCallback((changes: NodeChange<JourneyCanvasNode>[]) => {
    const allowed = changes.filter((change) => {
      if (change.type === "dimensions" || change.type === "select") return true;
      if (change.type !== "position") return false;
      const target = nodesRef.current.find((node) => node.id === change.id);
      return Boolean(target && target.draggable !== false);
    });
    if (!allowed.length) return;
    const previous = nodesRef.current;
    let next = applyNodeChanges(allowed, previous);
    for (const change of allowed) {
      if (change.type !== "position") continue;
      const target = next.find((node) => node.id === change.id);
      if (!target) continue;
      if (!Number.isFinite(target.position.x) || !Number.isFinite(target.position.y)) {
        const prior = previous.find((node) => node.id === change.id);
        if (prior) next = next.map((node) => node.id === change.id ? prior : node);
        continue;
      }
      next = constrainJourneyMove(next, target.id, target.position);
    }
    nodesRef.current = next;
    setNodes(next);
  }, []);

  const onNodeDrag = useCallback(() => {
    setShowHint(false);
  }, []);

  const onNodeDragStop = useCallback((_event: unknown, node: JourneyCanvasNode) => {
    const next = constrainJourneyMove(nodesRef.current, node.id, node.position);
    finishGesture(node.id, next);
  }, [finishGesture]);

  const persistViewport = useCallback((_event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
    if (Date.now() < programmaticMoveUntilRef.current) return;
    setShowHint(false);
    commitLayout([{ kind: "set_viewport", viewport }]);
  }, [commitLayout]);

  const returnToActive = useCallback(() => {
    if (!projection) return;
    requestedFocusedNodeIdRef.current = projection.activeNodeId;
    commitLayout([{ kind: "set_focused_node", focusedNodeId: projection.activeNodeId }]);
    void fitActiveNode(projection.activeNodeId).finally(() => focusNode(projection.activeNodeId));
  }, [commitLayout, fitActiveNode, focusNode, projection]);

  const tidy = useCallback(() => {
    undoRef.current = [...undoRef.current.slice(-23), {
      rects: journeyNodeRects(nodesRef.current),
      manualSizedNodeIds
    }];
    if (canvas) {
      const resetDerived = nodesRef.current.map((node) => {
        if (node.data.canonicalNodeId !== null) return node;
        return canvas.nodes.find((candidate) => candidate.id === node.id) ?? node;
      });
      nodesRef.current = resetDerived;
      setNodes(resetDerived);
    }
    setLocalManualSizedNodeIds(new Set());
    commitLayout([{ kind: "reset_layout" }]);
    setShowOverview(false);
    requestAnimationFrame(() => canvas && fitNodes(canvas.focusNodeIds));
  }, [canvas, commitLayout, fitNodes, manualSizedNodeIds]);

  const contextValue = useMemo<ActivePanelContextValue | null>(() => projection ? ({
    projection,
    activePanel,
    activeFooter,
    panelMatches,
    focusTargetId,
    focusedNodeId,
    reducedMotion,
    selectNode,
    navigate,
    resizeStart: beginGesture,
    resize,
    resizeSize,
    resizeEnd: finishResize,
    fitContent,
    isManualSized,
    openOutline: () => onViewChange("outline")
  }) : null, [activeFooter, activePanel, beginGesture, fitContent, finishResize, focusTargetId, focusedNodeId, isManualSized, navigate, onViewChange, panelMatches, projection, reducedMotion, resize, resizeSize, selectNode]);

  const cancelLoading = useCallback(() => {
    requestRef.current?.abort();
    setLoading(false);
    setError("Journey loading was cancelled. Your learning state is unchanged.");
  }, []);

  const retryProjection = useCallback(() => {
    retryShouldRestoreFocusRef.current = true;
    initialViewAppliedRef.current = false;
    void Promise.all([reloadLayout(), loadProjection()]).finally(() => requestAnimationFrame(() => focusActiveWork()));
  }, [focusActiveWork, loadProjection, reloadLayout]);

  if ((loading && !projection) || (!layout.envelope && layout.saveState !== "error")) {
    return (
      <section className="flow-journey flow-shell-state" aria-label="Flow Tutorial spatial journey">
        <div className="flow-loading"><span className="status-pulse" aria-hidden="true" /><p aria-live="polite">Plotting the current canonical journey…</p><button className="text-button" type="button" onClick={cancelLoading}>Cancel</button></div>
      </section>
    );
  }

  if (error || !projection || !canvas || !activeNode || !contextValue) {
    return (
      <section className="flow-journey flow-shell-state" aria-label="Flow Tutorial spatial journey">
        <div className="flow-loading flow-load-error"><p role="alert">{error ?? (!layout.envelope ? layout.error : null) ?? "The current Flow node is unavailable."}</p><div><button className="secondary-action" type="button" onClick={retryProjection}>Retry journey</button><button className="text-button" type="button" onClick={() => onViewChange("classic")}>Open Classic</button></div></div>
      </section>
    );
  }

  return (
    <ActivePanelContext.Provider value={contextValue}>
      <section ref={shellRef} className="flow-journey" aria-label="Flow Tutorial spatial journey" data-reduced-motion={reducedMotion ? "true" : "false"}>
        <div className="flow-canvas-menu">
          {layout.saveState === "error" ? <button className="flow-save-state error" type="button" onClick={() => void layout.reload()}>Layout not saved · Retry</button> : null}
          <div className="flow-more-wrap">
            <button className="flow-icon-button" type="button" aria-expanded={moreOpen} aria-controls="flow-more-menu" onClick={() => setMoreOpen((open) => !open)}>More</button>
            {moreOpen ? <div id="flow-more-menu" className="flow-more-menu"><button type="button" disabled={viewDisabled} onClick={() => { onViewChange("classic"); setMoreOpen(false); }}>Classic study</button><button type="button" disabled={viewDisabled} onClick={() => { onViewChange("outline"); setMoreOpen(false); }}>Lesson outline</button><button type="button" disabled={viewDisabled} onClick={() => { onViewChange("atlas"); setMoreOpen(false); }}>Atlas overview</button><button type="button" disabled={!undoRef.current.length} onClick={() => { undo(); setMoreOpen(false); }}>Undo layout change</button><button type="button" onClick={() => { tidy(); setMoreOpen(false); }}>Tidy canvas</button></div> : null}
          </div>
        </div>

        <div ref={canvasRef} className="flow-canvas" role="region" aria-label="Pannable and zoomable connected learning journey">
          <ReactFlow<JourneyCanvasNode>
            nodes={nodes}
            edges={canvas.edges}
            nodeTypes={journeyNodeTypes}
            edgeTypes={journeyEdgeTypes}
            onInit={(instance) => { instanceRef.current = instance; }}
            onNodesChange={onNodesChange}
            onNodeDragStart={() => { setShowHint(false); beginGesture(); }}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onMoveStart={() => setShowHint(false)}
            onMoveEnd={persistViewport}
            onPaneClick={() => setMoreOpen(false)}
            nodesConnectable={false}
            edgesReconnectable={false}
            deleteKeyCode={null}
            nodesDraggable
            elementsSelectable
            panOnDrag
            panOnScroll={false}
            zoomOnScroll
            zoomOnPinch
            zoomOnDoubleClick={false}
            minZoom={0.36}
            maxZoom={1.7}
            preventScrolling
            onlyRenderVisibleElements={false}
            proOptions={{ hideAttribution: true }}
            aria-label="Flow Tutorial connected learning journey"
            colorMode="light"
          >
            <Background variant={BackgroundVariant.Dots} gap={30} size={1} color="rgba(49, 93, 116, 0.18)" />
            {showOverview ? <MiniMap<JourneyCanvasNode> pannable zoomable position="bottom-right" ariaLabel="Journey overview map" nodeColor={(node) => node.data.mode === "active" ? "#f2c46d" : node.data.mode === "preview" ? "#fffaf0" : "#315d74"} maskColor="rgba(255, 250, 240, 0.62)" /> : null}
          </ReactFlow>

          {showHint ? <div className="flow-canvas-hint" role="status"><span>Drag a waypoint by its Move header. Drag open canvas to pan.</span><button type="button" aria-label="Dismiss movement hint" onClick={() => setShowHint(false)}>Dismiss</button></div> : null}
          <p className="sr-only" id="flow-keyboard-instructions">Arrow keys move between waypoints. Enter opens active work. Alt plus arrows moves a selected waypoint. Select a node to reveal resize handles, Taller, and Fit. Escape returns from a form to its waypoint.</p>
          <div className="flow-canvas-controls" role="group" aria-label="Journey canvas controls">
            <button type="button" aria-label="Zoom out" onClick={() => { setShowHint(false); void reactFlow.zoomOut({ duration: reducedMotion ? 0 : 160 }); }}>−</button>
            <button type="button" aria-label="Zoom in" onClick={() => { setShowHint(false); void reactFlow.zoomIn({ duration: reducedMotion ? 0 : 160 }); }}>+</button>
            <button type="button" onClick={returnToActive}>Return to active</button>
            <button type="button" aria-pressed={showOverview} onClick={() => setShowOverview((shown) => !shown)}>Overview</button>
            <button type="button" aria-expanded={showCanvasHelp} aria-controls="flow-canvas-help" onClick={() => setShowCanvasHelp((shown) => !shown)}>Canvas Help</button>
          </div>
          {showCanvasHelp ? <aside id="flow-canvas-help" className="flow-canvas-help" aria-label="Flow canvas help"><strong>Arrange the journey</strong><p>Drag a card to move it. Select it, then drag a handle or choose Taller. Choose Fit to size it to its content.</p><button type="button" onClick={() => setShowCanvasHelp(false)}>Close help</button></aside> : null}
        </div>
      </section>
    </ActivePanelContext.Provider>
  );
}

function JourneyLandmarkNode({ id, data, selected, width, height }: NodeProps<JourneyCanvasNode>) {
  const context = useContext(ActivePanelContext);
  const active = data.mode === "active";
  const articleRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);
  const manuallyResizingRef = useRef(false);
  const focusTargetId = context?.focusTargetId ?? "";
  const panelMatches = context?.panelMatches ?? false;
  const canonicalNodeId = data.canonicalNodeId;
  const currentWidth = width ?? 320;
  const currentHeight = height ?? 240;
  const automaticMaxHeight = Math.max(300, Math.min(760, window.innerHeight * 0.7));
  const maxWidth = Math.max(280, Math.min(760, window.innerWidth - 72));
  const manualSized = context?.isManualSized(id, canonicalNodeId) ?? true;
  const restoreActiveFocus = useCallback((host: HTMLDivElement | null) => {
    if (!host || !active || !panelMatches) return;
    queueMicrotask(() => {
      if (!host.isConnected) return;
      host.querySelector<HTMLElement>(`#${CSS.escape(focusTargetId)}`)?.focus({ preventScroll: true });
    });
  }, [active, focusTargetId, panelMatches]);
  const measureContentFit = useCallback((removeScrollbar = false) => readContentFitSize({
    header: headerRef.current,
    body: bodyRef.current,
    content: contentRef.current,
    footer: footerRef.current,
    width: currentWidth,
    minimumHeight: data.mode === "coach" ? 180 : 128,
    maximumHeight: removeScrollbar ? Number.MAX_SAFE_INTEGER : automaticMaxHeight
  }), [automaticMaxHeight, currentWidth, data.mode]);

  useLayoutEffect(() => {
    if (!context || manualSized) return;
    let frame = 0;
    const fit = () => {
      if (manuallyResizingRef.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const size = measureContentFit();
        if (size) context.resizeSize(id, size);
      });
    };
    fit();
    const observer = new ResizeObserver(fit);
    for (const element of [headerRef.current, contentRef.current, footerRef.current]) if (element) observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [context, id, manualSized, measureContentFit]);

  if (!context) return null;
  const publicNode = context.projection.nodes.find((node) => node.id === id) ?? null;
  const coachChild = context.projection.coachChildren.find((child) => child.id === id) ?? null;
  const statusText = data.mode === "preview" ? "Next step preview" : data.mode === "collapsed_region" ? `${data.omittedCount} earlier waypoints collapsed` : data.mode === "coach" ? "Answer" : active ? "Active waypoint" : data.status === "complete" ? "Completed waypoint" : data.status.replaceAll("_", " ");
  const learnerStatusText = active ? "Now" : data.mode === "preview" ? "Up next" : data.mode === "completed" ? "Done" : statusText;
  return (
    <article
      ref={articleRef}
      className={`journey-landmark ${data.mode} ${data.kind} ${manualSized ? "manual-size" : "auto-size"}`}
      data-node-kind={data.kind}
      data-flow-node-focus={id}
      aria-current={active ? "step" : undefined}
      aria-describedby="flow-keyboard-instructions"
      aria-label={`${learnerStatusText}: ${data.title}`}
      tabIndex={context.focusedNodeId === id ? 0 : -1}
      onFocus={(event) => { if (event.currentTarget === event.target) context.selectNode(id); }}
      onKeyDown={(event) => context.navigate(id, event)}
    >
      <NodeResizer
        nodeId={id}
        isVisible={selected}
        minWidth={220}
        minHeight={data.mode === "coach" ? 180 : 128}
        maxWidth={maxWidth}
        maxHeight={FLOW_MAXIMUM_MANUAL_HEIGHT}
        handleClassName="flow-resize-handle"
        lineClassName="flow-resize-line"
        onResizeStart={() => {
          manuallyResizingRef.current = true;
          context.resizeStart();
        }}
        onResize={(_event, params) => context.resize(id, { x: params.x, y: params.y, width: params.width, height: params.height })}
        onResizeEnd={() => {
          manuallyResizingRef.current = false;
          context.resizeEnd(id);
        }}
      />
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <header ref={headerRef} className="journey-node-header node-drag-surface" title={`Drag to move ${data.title}`}>
        <span className="journey-drag-handle" aria-hidden="true"><span>⠿</span><small>Move</small></span>
        {!active ? <span className="journey-landmark-index" aria-hidden="true">{data.mode === "preview" ? "NEXT" : data.mode === "collapsed_region" ? `+${data.omittedCount}` : data.mode === "coach" ? "ASK" : String(data.sequence).padStart(2, "0")}</span> : null}
        <SemanticLandmarkStatus kind={semanticKind(data.kind, data.mode)} label={learnerStatusText} />
        <div className="journey-size-controls nodrag nopan nowheel">
          {!active ? <span className="journey-node-size" aria-hidden="true">{manualSized ? "Manual" : "Auto"} · {Math.round(currentWidth)} × {Math.round(currentHeight)}</span> : null}
          {selected && currentHeight < FLOW_MAXIMUM_MANUAL_HEIGHT ? <button type="button" aria-label={`Make ${data.title} taller`} onClick={() => {
            context.resizeStart();
            context.resizeSize(id, { width: currentWidth, height: Math.min(FLOW_MAXIMUM_MANUAL_HEIGHT, currentHeight + 160) });
            context.resizeEnd(id);
          }}>Taller</button> : null}
          {selected && manualSized ? <button type="button" onClick={() => {
            const size = measureContentFit(true);
            if (size) context.fitContent(id, size);
          }}>Fit</button> : null}
        </div>
      </header>
      <div ref={bodyRef} className="journey-node-body nodrag nopan nowheel" tabIndex={0} aria-label={`Scrollable waypoint content for ${data.title}`}>
        <div ref={contentRef} className="journey-node-content">
        {!active ? <p className="journey-node-kind">{data.mode === "preview" ? "Up next" : data.mode === "coach" ? "From your question" : learnerNodeKindLabel(data.kind)}</p> : null}
        {!active && data.kind !== "trailhead" ? (data.mode === "preview" ? <p className="journey-node-title">{data.title}</p> : <h2>{data.title}</h2>) : null}
        {!active && (data.contextExpanded || data.mode === "preview") ? <p className="journey-node-purpose">{data.purpose}</p> : null}
        {data.kind === "trailhead" ? <SourceContext projection={context.projection} /> : null}
        {coachChild ? <div className="flow-coach-child-content"><p className="flow-coach-question"><span>Your question</span>{coachChild.exchange.learnerQuestion}</p><p className="flow-coach-answer">{coachChild.exchange.focusedAnswer}</p></div> : null}
        {active ? (
          context.panelMatches ? <div className="flow-active-content" ref={restoreActiveFocus}>{context.activePanel}</div> : <div className="flow-panel-sync" role="status"><span className="status-pulse" aria-hidden="true" />Updating waypoint…</div>
        ) : publicNode && data.mode === "completed" && publicNode.content.length ? <CompletedNodeContent node={publicNode} /> : null}
        {!active && publicNode?.hook ? <LocalHookPanel node={publicNode} reducedMotion={context.reducedMotion} /> : null}
        {data.mode === "collapsed_region" ? <button className="text-button" type="button" onClick={context.openOutline}>Use Outline for the full history</button> : null}
        </div>
      </div>
      {active && context.panelMatches ? <footer ref={footerRef} className="journey-node-footer nodrag nopan nowheel">{context.activeFooter}</footer> : null}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </article>
  );
}

function learnerNodeKindLabel(kind: PublicFlowNode["kind"]): string {
  return {
    trailhead: "Your goal",
    elicitation: "Quick check",
    instruction: "Learn",
    practice: "Try it",
    checkpoint: "Check your work",
    reflection: "Look back",
    retrieval: "Remember"
  }[kind];
}

type FlowCanvasLayout = Pick<FlowLayoutPreference, "nodeRects" | "collapsedRegionIds">;

function useStableFlowCanvasLayout(preference: FlowLayoutPreference | null): FlowCanvasLayout | null {
  const key = preference ? flowCanvasLayoutKey(preference) : null;
  const stableRef = useRef<{ key: string | null; value: FlowCanvasLayout | null }>({ key: null, value: null });
  if (stableRef.current.key !== key) {
    stableRef.current = {
      key,
      value: preference ? { nodeRects: preference.nodeRects, collapsedRegionIds: preference.collapsedRegionIds } : null
    };
  }
  return stableRef.current.value;
}

function flowCanvasLayoutKey(preference: FlowLayoutPreference): string {
  const rects = Object.entries(preference.nodeRects).sort(([left], [right]) => left.localeCompare(right));
  const collapsed = [...preference.collapsedRegionIds].sort();
  return JSON.stringify([rects, collapsed]);
}

function reconcileJourneyCanvasNodes(current: JourneyCanvasNode[], incoming: JourneyCanvasNode[]): JourneyCanvasNode[] {
  const currentById = new Map(current.map((node) => [node.id, node] as const));
  const reconciled = incoming.map((next) => {
    const prior = currentById.get(next.id);
    if (!prior) return next;
    let candidate = prior.selected === undefined ? next : { ...next, selected: prior.selected };
    if (next.data.canonicalNodeId === null) {
      const width = prior.style?.width;
      const height = prior.style?.height;
      candidate = {
        ...candidate,
        position: prior.position,
        style: {
          ...candidate.style,
          ...(typeof width === "number" && Number.isFinite(width) ? { width } : {}),
          ...(typeof height === "number" && Number.isFinite(height) ? { height } : {})
        }
      };
    }
    return sameJourneyCanvasNode(prior, candidate) ? prior : candidate;
  });
  return reconciled.length === current.length && reconciled.every((node, index) => node === current[index]) ? current : reconciled;
}

function sameJourneyCanvasNode(left: JourneyCanvasNode, right: JourneyCanvasNode): boolean {
  const leftData = left.data as Record<string, unknown>;
  const rightData = right.data as Record<string, unknown>;
  const leftKeys = Object.keys(leftData);
  const rightKeys = Object.keys(rightData);
  return left.id === right.id
    && left.type === right.type
    && left.position.x === right.position.x
    && left.position.y === right.position.y
    && numericDimension(left.style?.width) === numericDimension(right.style?.width)
    && numericDimension(left.style?.height) === numericDimension(right.style?.height)
    && left.selected === right.selected
    && left.draggable === right.draggable
    && left.selectable === right.selectable
    && left.deletable === right.deletable
    && left.focusable === right.focusable
    && left.ariaLabel === right.ariaLabel
    && left.className === right.className
    && left.zIndex === right.zIndex
    && leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.is(leftData[key], rightData[key]));
}

function semanticKind(kind: string, mode: string): SemanticLandmarkKind {
  if (mode === "coach") return "coaching";
  if (mode === "collapsed_region") return "review";
  if (["trailhead", "elicitation", "instruction", "practice", "checkpoint", "reflection", "retrieval"].includes(kind)) return kind as SemanticLandmarkKind;
  return "instruction";
}

function isNativeInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest("input, textarea, select, button, a[href], [contenteditable]:not([contenteditable='false'])"));
}

function journeyBounds(nodes: JourneyCanvasNode[], nodeIds: string[]): { x: number; y: number; width: number; height: number } | null {
  const requested = new Set(nodeIds);
  const rects = nodes.filter((node) => requested.has(node.id)).map((node) => {
    const width = numericDimension(node.measured?.width ?? node.width ?? node.style?.width);
    const height = numericDimension(node.measured?.height ?? node.height ?? node.style?.height);
    return width > 0 && height > 0 ? { x: node.position.x, y: node.position.y, width, height } : null;
  }).filter((rect): rect is { x: number; y: number; width: number; height: number } => rect !== null);
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function journeyDomBounds(viewportElement: HTMLElement, nodeIds: string[], viewport: Viewport): { x: number; y: number; width: number; height: number } | null {
  if (viewport.zoom <= 0) return null;
  const viewportRect = viewportElement.getBoundingClientRect();
  const requested = new Set(nodeIds);
  const rects = Array.from(viewportElement.querySelectorAll<HTMLElement>("[data-flow-node-focus]"))
    .filter((element) => requested.has(element.dataset.flowNodeFocus ?? ""))
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({
      x: (rect.left - viewportRect.left - viewport.x) / viewport.zoom,
      y: (rect.top - viewportRect.top - viewport.y) / viewport.zoom,
      width: rect.width / viewport.zoom,
      height: rect.height / viewport.zoom
    }));
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function journeyNodesInsideViewport(viewportElement: HTMLElement | null, nodeIds: string[]): boolean {
  if (!viewportElement || !nodeIds.length) return false;
  const viewportRect = viewportElement.getBoundingClientRect();
  return nodeIds.every((nodeId) => {
    const node = viewportElement.querySelector<HTMLElement>(`[data-flow-node-focus="${CSS.escape(nodeId)}"]`);
    if (!node) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0
      && rect.height > 0
      && rect.left >= viewportRect.left
      && rect.top >= viewportRect.top
      && rect.right <= viewportRect.right
      && rect.bottom <= viewportRect.bottom;
  });
}

function numericDimension(value: number | string | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function readContentFitSize(input: {
  header: HTMLElement | null;
  body: HTMLElement | null;
  content: HTMLElement | null;
  footer: HTMLElement | null;
  width: number;
  minimumHeight: number;
  maximumHeight: number;
}): { width: number; height: number } | null {
  if (!input.header || !input.body || !input.content) return null;
  const bodyStyle = window.getComputedStyle(input.body);
  const verticalPadding = numericDimension(bodyStyle.paddingTop) + numericDimension(bodyStyle.paddingBottom);
  const borderAllowance = 2;
  const naturalHeight = Math.ceil(
    input.header.getBoundingClientRect().height
    + Math.max(input.content.scrollHeight, input.content.getBoundingClientRect().height)
    + verticalPadding
    + (input.footer?.getBoundingClientRect().height ?? 0)
    + borderAllowance
  );
  return {
    width: input.width,
    height: Math.min(input.maximumHeight, Math.max(input.minimumHeight, naturalHeight))
  };
}

function sameFlowRects(left: Record<string, FlowNodeRect>, right: Record<string, FlowNodeRect>): boolean {
  const leftIds = Object.keys(left);
  const rightIds = Object.keys(right);
  return leftIds.length === rightIds.length && leftIds.every((nodeId) => {
    const before = left[nodeId];
    const after = right[nodeId];
    return before !== undefined
      && after !== undefined
      && before.x === after.x
      && before.y === after.y
      && before.width === after.width
      && before.height === after.height;
  });
}

function sameFlowRect(left: FlowNodeRect, right: FlowNodeRect): boolean {
  return left.x === right.x
    && left.y === right.y
    && left.width === right.width
    && left.height === right.height;
}

function AtlasEdge(props: EdgeProps) {
  const [path, labelX, labelY] = getBezierPath(props);
  const relationship = (props.data as { relationship?: string } | undefined)?.relationship ?? "continues";
  return (
    <>
      <BaseEdge id={`${props.id}-trail`} path={path} className={`atlas-edge-trail ${relationship}`} interactionWidth={28} />
      <BaseEdge id={props.id} path={path} className={`atlas-edge-line ${relationship}`} interactionWidth={28} />
      {relationship !== "continues" ? <EdgeLabelRenderer><span className={`atlas-edge-label ${relationship}`} style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}>{relationship}</span></EdgeLabelRenderer> : null}
    </>
  );
}

function SourceContext({ projection }: { projection: PublicFlowProjection }) {
  if (projection.sourceContext.visibility === "withheld_for_retrieval") {
    return <div className="flow-source-withheld" role="note"><strong>Source context is resting.</strong><span>Retrieve first; the original question and trail return after this attempt.</span></div>;
  }
  return (
    <section className="flow-source-context" aria-label="Confirmed source context">
      {projection.sourceContext.screenshotRendition ? <img src={projection.sourceContext.screenshotRendition.ref} width={projection.sourceContext.screenshotRendition.width} height={projection.sourceContext.screenshotRendition.height} alt="Cropped source question used for this study" decoding="async" draggable={false} referrerPolicy="no-referrer" /> : null}
      <div><span>Confirmed question</span><p>{projection.sourceContext.confirmedQuestion}</p><span>Learner goal</span><p>{projection.sourceContext.learnerGoal}</p></div>
    </section>
  );
}

function LocalHookPanel({ node, reducedMotion }: { node: PublicFlowNode; reducedMotion: boolean }) {
  if (!node.hook) return null;
  return (
    <section className="local-hook" aria-labelledby={`hook-title-${node.hook.id}`}>
      <p className="plate-number">Trusted local Hook · non-explanatory · not evidence</p>
      <h3 id={`hook-title-${node.hook.id}`}>Notice before explanation.</h3>
      <TrustedLocalMedia media={node.hook.media} accessibilityEquivalent={node.hook.accessibilityEquivalent} reducedMotion={reducedMotion} />
      <p>{node.hook.phenomenon}</p>
      <p><strong>{node.hook.learnerPrompt}</strong></p>
    </section>
  );
}

function CompletedNodeContent({ node }: { node: PublicFlowNode }) {
  return (
    <details className="completed-node-content">
      <summary>Review completed content</summary>
      {node.content.map((block, index) => {
        if (block.kind === "paragraph") return <p key={index}>{block.text}</p>;
        if (block.kind === "math") return <p key={index} aria-label={block.spokenLabel}>{block.expression}</p>;
        if (block.kind === "list") return <ul key={index}>{block.items.map((item) => <li key={item}>{item}</li>)}</ul>;
        if (block.kind === "analogy") return <section key={index}><strong>{block.title}</strong><p>{block.familiarSituation}</p><p>{block.conceptConnection}</p><small>{block.boundary}</small></section>;
        if (block.kind === "diagram") return <section key={index}><strong>{block.title}</strong><ol>{block.items.map((item) => <li key={`${item.label}-${item.detail}`}><strong>{item.label}</strong> {item.detail}</li>)}</ol><small>{block.textAlternative}</small></section>;
        return <section key={index}><strong>{block.title}</strong><p>{block.description}</p><small>{block.textAlternative}</small></section>;
      })}
    </details>
  );
}
