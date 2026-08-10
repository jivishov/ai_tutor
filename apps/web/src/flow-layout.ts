import type { Edge, Node } from "@xyflow/react";
import type { FlowNodeRect, FlowNodeStatus, FlowPhase, LearningFunction, PublicFlowProjection } from "@atlas/contracts";

export type JourneyNodeMode = "completed" | "active" | "preview" | "collapsed_region" | "coach";

export type JourneyNodeData = {
  [key: string]: unknown;
  canonicalNodeId: string | null;
  title: string;
  purpose: string;
  kind: "trailhead" | "elicitation" | "instruction" | "practice" | "checkpoint" | "reflection" | "retrieval";
  phase: FlowPhase;
  learningFunction: LearningFunction;
  status: FlowNodeStatus;
  sequence: number;
  mode: JourneyNodeMode;
  contextExpanded: boolean;
  omittedCount: number;
  hasHook: boolean;
  coachExchangeId: string | null;
  olderCoachExchangeCount: number;
};

export type JourneyCanvasNode = Node<JourneyNodeData, "journey">;

export type FlowCanvasModel = {
  nodes: JourneyCanvasNode[];
  edges: Edge[];
  focusNodeIds: string[];
};

export type FlowCanvasOptions = {
  nodeRects?: Record<string, FlowNodeRect> | undefined;
  collapsedRegionIds?: string[] | undefined;
  viewportWidth?: number | undefined;
  viewportHeight?: number | undefined;
};

export const FLOW_MINIMUM_GAP = 112;
export const FLOW_MAXIMUM_MANUAL_HEIGHT = 2_400;
const worldLimit = 50_000;
const originX = 64;
const mainLaneY = 112;
const maximumRecentCanonical = 7;

export function buildFlowCanvasModel(projection: PublicFlowProjection, options: FlowCanvasOptions = {}): FlowCanvasModel {
  const canonical = retainCanonicalNodes(projection, options.collapsedRegionIds?.includes("earlier-completed") ?? true);
  const retainedIds = new Set(canonical.map((node) => node.id));
  const omittedCount = projection.nodes.filter((node) => !retainedIds.has(node.id)).length;
  const recentCompletedIds = new Set(canonical.filter((node) => node.status === "complete").slice(-2).map((node) => node.id));
  const incomingRelationship = new Map(projection.edges.map((edge) => [edge.to, edge.relationship] as const));
  const nodes: JourneyCanvasNode[] = [];
  let defaultX = originX;

  canonical.forEach((item, index) => {
    if (index === 1 && omittedCount > 0) {
      const collapsed = makeNode({
        id: "flow-region:earlier-completed",
        canonicalNodeId: null,
        title: `${omittedCount} earlier ${omittedCount === 1 ? "waypoint" : "waypoints"}`,
        purpose: "Open Outline to inspect the complete canonical history.",
        kind: "trailhead",
        phase: "trailhead",
        learningFunction: "engagement",
        status: "collapsed",
        sequence: Math.max(1, item.sequence - 1),
        mode: "collapsed_region",
        contextExpanded: false,
        omittedCount,
        hasHook: false,
        coachExchangeId: null,
        olderCoachExchangeCount: 0
      }, { x: defaultX, y: mainLaneY + 34, width: 210, height: 108 });
      nodes.push(collapsed);
      defaultX = collapsed.position.x + nodeWidth(collapsed) + FLOW_MINIMUM_GAP;
    }

    const mode: JourneyNodeMode = item.id === projection.activeNodeId ? "active" : "completed";
    const defaults = item.kind === "trailhead" && mode !== "active"
      ? normalizeFlowNodeRect({ x: 0, y: 0, width: 360, height: 300 }, { x: 0, y: 0, width: 360, height: 300 }, options)
      : defaultRect(mode, recentCompletedIds.has(item.id), options);
    const saved = options.nodeRects?.[item.canonicalEntityId];
    const lane = incomingRelationship.get(item.id) === "supports" ? -150 : incomingRelationship.get(item.id) === "revisits" ? 380 : mainLaneY;
    const fallback = { ...defaults, x: defaultX, y: lane };
    const rect = saved
      ? normalizeFlowNodeRect(saved, fallback, options)
      : placeNewNodeWithoutOverlap(fallback, nodes);
    const canvasNode = makeNode({
      id: item.id,
      canonicalNodeId: item.canonicalEntityId,
      title: item.title,
      purpose: item.purpose,
      kind: item.kind,
      phase: item.phase,
      learningFunction: item.learningFunction,
      status: item.status,
      sequence: item.sequence,
      mode,
      contextExpanded: recentCompletedIds.has(item.id),
      omittedCount: 0,
      hasHook: item.hook !== null,
      coachExchangeId: null,
      olderCoachExchangeCount: 0
    }, rect);
    nodes.push(canvasNode);
    // Saved geometry is user-authored and must not reorder the default spine.
    // A collision-adjusted first-use node, however, owns its new spine slot so
    // that the following preview cannot be placed back on top of it.
    defaultX = (saved ? fallback.x + fallback.width : rect.x + rect.width) + FLOW_MINIMUM_GAP;
  });

  const activeCanvasNode = nodes.find((candidate) => candidate.id === projection.activeNodeId);
  const coachChild = projection.coachChildren[0] ?? null;
  if (activeCanvasNode && coachChild) {
    const activeWidth = nodeWidth(activeCanvasNode);
    const activeHeight = nodeHeight(activeCanvasNode);
    const coachWidth = Math.min(560, Math.max(360, activeWidth - 24));
    nodes.push(makeNode({
      id: coachChild.id,
      canonicalNodeId: null,
      title: coachChildTitle(coachChild.exchange.learnerQuestion),
      purpose: coachChild.exchange.learnerQuestion,
      kind: "instruction",
      phase: activeCanvasNode.data.phase,
      learningFunction: "guided_practice",
      status: "complete",
      sequence: activeCanvasNode.data.sequence,
      mode: "coach",
      contextExpanded: false,
      omittedCount: 0,
      hasHook: false,
      coachExchangeId: coachChild.exchange.id,
      olderCoachExchangeCount: coachChild.olderExchangeCount
    }, { x: activeCanvasNode.position.x + Math.max(32, activeWidth - coachWidth), y: activeCanvasNode.position.y + activeHeight + 76, width: coachWidth, height: 260 }));
  }

  if (projection.safePreview) {
    const rect = { ...defaultRect("preview", true, options), x: defaultX, y: mainLaneY + 18 };
    nodes.push(makeNode({
      id: `purpose-preview:${projection.safePreview.id}`,
      canonicalNodeId: null,
      title: projection.safePreview.title,
      purpose: projection.safePreview.purpose,
      kind: previewKind(projection.safePreview.learningFunction),
      phase: projection.safePreview.phase,
      learningFunction: projection.safePreview.learningFunction,
      status: "preview",
      sequence: (canonical.at(-1)?.sequence ?? 0) + 1,
      mode: "preview",
      contextExpanded: true,
      omittedCount: 0,
      hasHook: false,
      coachExchangeId: null,
      olderCoachExchangeCount: 0
    }, rect));
  }

  const edges = buildVisibleEdges(projection, nodes, omittedCount);
  const activeIndex = nodes.findIndex((node) => node.id === projection.activeNodeId);
  const focusNodeIds = nodes.slice(Math.max(0, activeIndex - 1), Math.min(nodes.length, activeIndex + 2)).map((node) => node.id);
  return { nodes, edges, focusNodeIds };
}

export function constrainJourneyMove(nodes: JourneyCanvasNode[], nodeId: string, position: { x: number; y: number }): JourneyCanvasNode[] {
  const index = nodes.findIndex((node) => node.id === nodeId);
  const target = nodes[index];
  if (index < 0 || !target) return nodes;
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return nodes;
  const nextPosition = {
    x: clamp(position.x, -worldLimit, worldLimit),
    y: clamp(position.y, -1_200, 1_200)
  };
  if (target.position.x === nextPosition.x && target.position.y === nextPosition.y) return nodes;
  return nodes.map((node) => node.id === nodeId ? { ...node, position: nextPosition } : node);
}

export function journeyNodeRects(nodes: JourneyCanvasNode[]): Record<string, FlowNodeRect> {
  return Object.fromEntries(nodes.flatMap((node) => node.data.canonicalNodeId ? [[node.data.canonicalNodeId, {
    x: node.position.x,
    y: node.position.y,
    width: nodeWidth(node),
    height: nodeHeight(node)
  } satisfies FlowNodeRect]] : []));
}

export function normalizeFlowNodeRect(rect: FlowNodeRect | undefined, fallback: FlowNodeRect, options: FlowCanvasOptions = {}): FlowNodeRect {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return fallback;
  const maximumWidth = Math.max(280, Math.min(760, (options.viewportWidth ?? 1_366) - 72));
  return {
    x: clamp(rect.x, -worldLimit, worldLimit),
    y: clamp(rect.y, -1_200, 1_200),
    width: clamp(rect.width, 240, maximumWidth),
    height: clamp(rect.height, 128, FLOW_MAXIMUM_MANUAL_HEIGHT)
  };
}

export function seedPreviewPromotion(
  nodeRects: Record<string, FlowNodeRect>,
  canonicalEntityId: string,
  previewRect: FlowNodeRect | null,
  sequenceContinuity: boolean
): Record<string, FlowNodeRect> {
  if (!sequenceContinuity || !previewRect || nodeRects[canonicalEntityId]) return nodeRects;
  const normalized = normalizeFlowNodeRect(previewRect, previewRect);
  return { ...nodeRects, [canonicalEntityId]: normalized };
}

function retainCanonicalNodes(projection: PublicFlowProjection, collapseEarlierCompleted: boolean): PublicFlowProjection["nodes"] {
  if (!collapseEarlierCompleted) return projection.nodes;
  if (projection.nodes.length <= maximumRecentCanonical + 1) return projection.nodes;
  const origin = projection.nodes[0]!;
  const recent = projection.nodes.slice(-maximumRecentCanonical).filter((node) => node.id !== origin.id);
  return [origin, ...recent];
}

function defaultRect(mode: JourneyNodeMode, expanded: boolean, options: FlowCanvasOptions): FlowNodeRect {
  if (mode === "active") return normalizeFlowNodeRect({ x: 0, y: 0, width: 540, height: 520 }, { x: 0, y: 0, width: 540, height: 520 }, options);
  if (mode === "preview") return { x: 0, y: 0, width: 250, height: 188 };
  if (mode === "collapsed_region") return { x: 0, y: 0, width: 210, height: 108 };
  if (mode === "coach") return { x: 0, y: 0, width: 320, height: 236 };
  return expanded ? { x: 0, y: 0, width: 300, height: 220 } : { x: 0, y: 0, width: 240, height: 148 };
}

function coachChildTitle(question: string): string {
  if (/\bexample\b/i.test(question)) return "Another example";
  if (/\b(?:why|how|explain)\b/i.test(question)) return "A closer look";
  return "Your answer";
}

function makeNode(data: JourneyNodeData & { id: string }, rect: FlowNodeRect): JourneyCanvasNode {
  const state = data.mode === "preview" ? "Next step preview" : data.mode === "active" ? "Active node" : data.mode === "collapsed_region" ? "Collapsed completed region" : data.mode === "coach" ? "Answer node" : statusLabel(data.status);
  return {
    id: data.id,
    type: "journey",
    position: { x: rect.x, y: rect.y },
    data,
    style: { width: rect.width, height: rect.height },
    draggable: true,
    selectable: true,
    deletable: false,
    focusable: false,
    ariaLabel: `${state}: ${data.title}`,
    className: `journey-node-host ${data.mode} ${data.kind} status-${data.status}`,
    zIndex: data.mode === "active" ? 4 : data.mode === "coach" ? 4 : data.mode === "preview" ? 3 : 2
  };
}

function buildVisibleEdges(projection: PublicFlowProjection, nodes: JourneyCanvasNode[], omittedCount: number): Edge[] {
  const visible = new Set(nodes.map((node) => node.id));
  const edges: Edge[] = projection.edges.filter((edge) => visible.has(edge.from) && visible.has(edge.to)).map((edge) => edgeModel(edge.id, edge.from, edge.to, edge.relationship));
  if (omittedCount > 0) {
    const origin = nodes.find((node) => node.data.kind === "trailhead" && node.data.canonicalNodeId);
    const collapsed = nodes.find((node) => node.data.mode === "collapsed_region");
    const firstRecent = collapsed ? nodes[nodes.indexOf(collapsed) + 1] : null;
    if (origin && collapsed) edges.push(edgeModel("flow:origin:collapsed", origin.id, collapsed.id, "continues"));
    if (collapsed && firstRecent) edges.push(edgeModel("flow:collapsed:recent", collapsed.id, firstRecent.id, "continues"));
  }
  const preview = nodes.find((node) => node.data.mode === "preview");
  if (preview) edges.push(edgeModel(`flow:${projection.activeNodeId}:${preview.id}`, projection.activeNodeId, preview.id, "continues"));
  return dedupeEdges(edges);
}

function edgeModel(id: string, source: string, target: string, relationship: "continues" | "supports" | "revisits"): Edge {
  return { id, source, target, type: "atlas", data: { relationship }, className: `journey-edge ${relationship}`, focusable: false, selectable: false, deletable: false };
}

function dedupeEdges(edges: Edge[]): Edge[] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = `${edge.source}:${edge.target}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function placeNewNodeWithoutOverlap(fallback: FlowNodeRect, placedNodes: JourneyCanvasNode[]): FlowNodeRect {
  let x = fallback.x;
  while (true) {
    const rightmostBlocker = placedNodes.reduce<number | null>((rightmost, node) => {
      const top = node.position.y;
      const bottom = top + nodeHeight(node);
      const sharesVerticalSpace = fallback.y < bottom && fallback.y + fallback.height > top;
      if (!sharesVerticalSpace) return rightmost;

      const left = node.position.x;
      const right = left + nodeWidth(node);
      const conflictsHorizontally = x < right + FLOW_MINIMUM_GAP
        && x + fallback.width + FLOW_MINIMUM_GAP > left;
      return conflictsHorizontally ? Math.max(rightmost ?? -Infinity, right) : rightmost;
    }, null);
    if (rightmostBlocker === null) return { ...fallback, x };
    x = rightmostBlocker + FLOW_MINIMUM_GAP;
  }
}

function nodeWidth(node: JourneyCanvasNode): number {
  const value = node.measured?.width ?? node.width ?? node.style?.width;
  return typeof value === "number" && Number.isFinite(value) ? value : 240;
}

function nodeHeight(node: JourneyCanvasNode): number {
  const value = node.measured?.height ?? node.height ?? node.style?.height;
  return typeof value === "number" && Number.isFinite(value) ? value : 148;
}

function statusLabel(status: FlowNodeStatus): string {
  if (status === "needs_revisit") return "Needs revisit";
  if (status === "failed") return "Failed step";
  if (status === "complete") return "Completed node";
  return status.replaceAll("_", " ");
}

function previewKind(learningFunction: LearningFunction): JourneyNodeData["kind"] {
  if (learningFunction === "diagnostic" || learningFunction === "engagement") return "elicitation";
  if (learningFunction === "guided_practice") return "practice";
  if (learningFunction === "independent_evidence") return "checkpoint";
  if (learningFunction === "reflection") return "reflection";
  if (learningFunction === "retrieval") return "retrieval";
  return "instruction";
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
