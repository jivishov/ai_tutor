import type { Edge, Node } from "@xyflow/react";
import type { AtlasOverviewLayoutOperation, AtlasOverviewLayoutPreference, AtlasOverviewLandmark, AtlasOverviewRegion, PublicAtlasOverviewProjection } from "@atlas/contracts";

export type AtlasOverviewNodeData = {
  landmark: AtlasOverviewLandmark | null;
  region: AtlasOverviewRegion;
  collapsedCount: number;
  aggregateMode: "collapsed" | "window" | null;
  omittedBefore: number;
  omittedAfter: number;
  windowOffset: number;
  expanded: boolean;
  current: boolean;
};

export type AtlasOverviewCanvasNode = Node<AtlasOverviewNodeData, "atlasLandmark">;

export type AtlasOverviewCanvas = {
  nodes: AtlasOverviewCanvasNode[];
  edges: Edge[];
  visibleLandmarkCount: number;
  layoutRepairs: AtlasOverviewLayoutOperation[];
};

export const ATLAS_LAYOUT_UNDO_LIMIT = 24;

export function appendAtlasLayoutUndo<T>(current: T[], entry: T): T[] {
  return [...current.slice(-(ATLAS_LAYOUT_UNDO_LIMIT - 1)), entry];
}

const atlasNodeGap = 32;
const atlasColumnPitch = 384;
const atlasRowGap = 72;
const atlasColumnCount = 4;

export function buildAtlasOverviewCanvas(projection: PublicAtlasOverviewProjection, preference: AtlasOverviewLayoutPreference, regionWindowOffsets: Record<string, number> = {}): AtlasOverviewCanvas {
  const collapsedRegions = new Set(preference.collapsedRegionIds);
  const current = projection.landmarks.find((landmark) => landmark.id === projection.currentLandmarkId)!;
  const availableLandmarks: AtlasOverviewLandmark[] = [];
  const aggregateNodes: Array<{ region: AtlasOverviewRegion; members: AtlasOverviewLandmark[]; mode: "collapsed" | "window"; omittedBefore: number; omittedAfter: number; windowOffset: number }> = [];
  const collapsedTargetByLandmark = new Map<string, string>();
  const membersByRegion = new Map(projection.regions.map((region) => [region.id, region.landmarkIds.map((id) => projection.landmarks.find((landmark) => landmark.id === id)).filter((landmark): landmark is AtlasOverviewLandmark => Boolean(landmark))]));

  for (const region of projection.regions) {
    const members = membersByRegion.get(region.id) ?? [];
    const currentMember = members.find((landmark) => landmark.id === current.id) ?? null;
    const collapsibleMembers = currentMember ? members.filter((landmark) => landmark.id !== current.id) : members;
    if (collapsedRegions.has(region.id) && collapsibleMembers.length) {
      if (currentMember) availableLandmarks.push(currentMember);
      aggregateNodes.push({ region, members: collapsibleMembers, mode: "collapsed", omittedBefore: 0, omittedAfter: collapsibleMembers.length, windowOffset: 0 });
      const aggregateId = `atlas:region:${region.id}`;
      for (const landmark of collapsibleMembers) collapsedTargetByLandmark.set(landmark.id, aggregateId);
    } else {
      availableLandmarks.push(...members);
    }
  }

  const expandedIds = new Set([
    current.id,
    ...availableLandmarks
      .filter((landmark) => landmark.sequence < current.sequence)
      .sort((left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id))
      .slice(-2)
      .map((landmark) => landmark.id)
  ]);
  const visibleIds = new Set(expandedIds);
  let additionalBudget = 9;
  for (const region of projection.regions) {
    if (collapsedRegions.has(region.id)) continue;
    const members = (membersByRegion.get(region.id) ?? []).filter((landmark) => !expandedIds.has(landmark.id));
    if (!members.length) continue;
    const capacity = Math.min(additionalBudget, members.length);
    const requestedOffset = Math.max(0, Math.floor(regionWindowOffsets[region.id] ?? Math.max(0, members.length - capacity)));
    const offset = Math.min(requestedOffset, Math.max(0, members.length - capacity));
    const page = members.slice(offset, offset + capacity);
    for (const landmark of page) visibleIds.add(landmark.id);
    additionalBudget -= page.length;
    const omitted = members.filter((landmark) => !visibleIds.has(landmark.id));
    if (omitted.length) {
      const aggregateId = `atlas:region:${region.id}:window`;
      aggregateNodes.push({ region, members: omitted, mode: "window", omittedBefore: offset, omittedAfter: Math.max(0, members.length - offset - page.length), windowOffset: offset });
      for (const landmark of omitted) collapsedTargetByLandmark.set(landmark.id, aggregateId);
    }
  }
  const visibleLandmarks = projection.landmarks.filter((landmark) => visibleIds.has(landmark.id));
  const organizedRects = defaultOrganizedRects(visibleLandmarks, aggregateNodes, expandedIds);
  const nodes = visibleLandmarks.map((landmark): AtlasOverviewCanvasNode => {
    const expanded = expandedIds.has(landmark.id);
    const fallback = organizedRects[landmark.id] ?? defaultRect(expanded);
    const rect = preference.nodeRects[landmark.id] ?? fallback;
    const region = projection.regions.find((candidate) => candidate.id === landmark.regionId)!;
    return {
      id: landmark.id,
      type: "atlasLandmark",
      position: { x: rect.x, y: rect.y },
      width: rect.width,
      height: rect.height,
      style: { width: rect.width, height: rect.height },
      data: { landmark, region, collapsedCount: 0, aggregateMode: null, omittedBefore: 0, omittedAfter: 0, windowOffset: 0, expanded, current: landmark.id === current.id },
      draggable: projection.retrieval.state === "available",
      dragHandle: ".node-drag-surface",
      selectable: true,
      deletable: false,
      focusable: false,
      ariaLabel: `${landmark.title}. ${landmark.status.replaceAll("_", " ")}`
    };
  });

  for (const { region, members, mode, omittedBefore, omittedAfter, windowOffset } of aggregateNodes) {
    const id = mode === "collapsed" ? `atlas:region:${region.id}` : `atlas:region:${region.id}:window`;
    const fallback = organizedRects[id] ?? defaultRect(false);
    const rect = preference.nodeRects[id] ?? fallback;
    nodes.push({
      id,
      type: "atlasLandmark",
      position: { x: rect.x, y: rect.y },
      width: rect.width,
      height: rect.height,
      style: { width: rect.width, height: rect.height },
      data: { landmark: null, region, collapsedCount: members.length, aggregateMode: mode, omittedBefore, omittedAfter, windowOffset, expanded: false, current: false },
      draggable: true,
      dragHandle: ".node-drag-surface",
      selectable: true,
      deletable: false,
      focusable: false,
      ariaLabel: `${region.title}. ${members.length} landmarks collapsed.`
    });
  }

  const tidied = separateOverlappingNodes(nodes);
  const visibleNodeIds = new Set(tidied.nodes.map((node) => node.id));
  const edgesById = new Map<string, Edge>();
  for (const edge of projection.edges) {
    const from = collapsedTargetByLandmark.get(edge.from) ?? edge.from;
    const to = collapsedTargetByLandmark.get(edge.to) ?? edge.to;
    if (from === to || !visibleNodeIds.has(from) || !visibleNodeIds.has(to)) continue;
    const id = `canvas:${edge.relationship}:${from}:${to}`;
    edgesById.set(id, { id, source: from, target: to, type: "straight", className: `atlas-overview-edge ${edge.relationship}`, ariaLabel: edge.relationship.replaceAll("_", " "), deletable: false, selectable: false, focusable: false });
  }
  return { nodes: tidied.nodes, edges: [...edgesById.values()], visibleLandmarkCount: visibleLandmarks.length, layoutRepairs: tidied.layoutRepairs };
}

function defaultRect(expanded: boolean) {
  const width = expanded ? 336 : 232;
  const height = expanded ? 220 : 132;
  return { x: 0, y: 0, width, height };
}

function defaultOrganizedRects(
  landmarks: AtlasOverviewLandmark[],
  aggregates: Array<{ region: AtlasOverviewRegion; members: AtlasOverviewLandmark[]; mode: "collapsed" | "window" }>,
  expandedIds: Set<string>
): Record<string, { x: number; y: number; width: number; height: number }> {
  const items = [
    ...landmarks.map((landmark) => ({
      id: landmark.id,
      sequence: landmark.sequence,
      rect: defaultRect(expandedIds.has(landmark.id))
    })),
    ...aggregates.map(({ region, members, mode }) => ({
      id: mode === "collapsed" ? `atlas:region:${region.id}` : `atlas:region:${region.id}:window`,
      sequence: members.length ? members.reduce((total, member) => total + member.sequence, 0) / members.length : Number.MAX_SAFE_INTEGER,
      rect: defaultRect(false)
    }))
  ].sort((left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id));

  const rows = Array.from({ length: Math.ceil(items.length / atlasColumnCount) }, (_, rowIndex) => items.slice(rowIndex * atlasColumnCount, (rowIndex + 1) * atlasColumnCount));
  let y = 0;
  const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
  for (const row of rows) {
    const rowHeight = Math.max(...row.map((item) => item.rect.height));
    row.forEach((item, column) => {
      rects[item.id] = {
        ...item.rect,
        x: column * atlasColumnPitch + Math.round((336 - item.rect.width) / 2),
        y: y + Math.round((rowHeight - item.rect.height) / 2)
      };
    });
    y += rowHeight + atlasRowGap;
  }
  return rects;
}

function separateOverlappingNodes(nodes: AtlasOverviewCanvasNode[]): { nodes: AtlasOverviewCanvasNode[]; layoutRepairs: AtlasOverviewLayoutOperation[] } {
  const ordered = nodes
    .map((node, index) => ({ node, index }))
    .sort((left, right) => left.node.position.y - right.node.position.y || left.node.position.x - right.node.position.x || left.index - right.index);
  const placed: AtlasOverviewCanvasNode[] = [];
  const tidied = [...nodes];
  const layoutRepairs: AtlasOverviewLayoutOperation[] = [];

  for (const { node, index } of ordered) {
    const width = node.width ?? 232;
    const height = node.height ?? 132;
    let y = node.position.y;
    while (true) {
      const blockers = placed.filter((candidate) => rectanglesConflict(
        { x: node.position.x, y, width, height },
        { x: candidate.position.x, y: candidate.position.y, width: candidate.width ?? 232, height: candidate.height ?? 132 }
      ));
      if (!blockers.length) break;
      y = Math.max(...blockers.map((candidate) => candidate.position.y + (candidate.height ?? 132) + atlasNodeGap));
    }
    const next = y === node.position.y ? node : { ...node, position: { ...node.position, y } };
    tidied[index] = next;
    placed.push(next);
    if (next !== node) {
      layoutRepairs.push({
        kind: "set_node_rect",
        nodeId: node.id,
        rect: { x: next.position.x, y: next.position.y, width, height }
      });
    }
  }

  return { nodes: tidied, layoutRepairs };
}

function rectanglesConflict(
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number }
): boolean {
  return left.x < right.x + right.width + atlasNodeGap
    && left.x + left.width + atlasNodeGap > right.x
    && left.y < right.y + right.height + atlasNodeGap
    && left.y + left.height + atlasNodeGap > right.y;
}
