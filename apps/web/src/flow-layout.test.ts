import { describe, expect, it } from "vitest";
import { publicFlowProjectionSchema, type FlowNodeRect, type PublicFlowProjection } from "@atlas/contracts";
import {
  FLOW_MINIMUM_GAP,
  buildFlowCanvasModel,
  constrainJourneyMove,
  journeyNodeRects,
  normalizeFlowNodeRect,
  seedPreviewPromotion,
  type JourneyCanvasNode
} from "./flow-layout.js";

describe("Flow canvas model", () => {
  it.each([1, 2, 10, 100])("builds a deterministic, bounded spine for %i canonical nodes", (count) => {
    const projection = makeProjection(count);
    const first = buildFlowCanvasModel(projection);
    const second = buildFlowCanvasModel(structuredClone(projection));

    expect(second).toEqual(first);
    expect(first.nodes.filter((node) => node.data.mode === "active")).toHaveLength(1);
    expect(first.nodes.filter((node) => node.data.mode === "preview")).toHaveLength(1);
    expect(first.nodes[0]?.data.kind).toBe("trailhead");
    expect(first.nodes.length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(first)).not.toContain("FUTURE_TASK_SECRET");
    expect(JSON.stringify(first)).not.toContain("VISIBLE_ACTIVE_CONTENT");
    expect(first.nodes.find((node) => node.data.mode === "preview")?.data).not.toHaveProperty("content");
    expect(first.nodes.every((node) => node.draggable === true && node.selectable === true && node.deletable === false && node.dragHandle === undefined)).toBe(true);

    for (let index = 1; index < first.nodes.length; index += 1) {
      const previous = first.nodes[index - 1]!;
      const current = first.nodes[index]!;
      expect(current.position.x).toBeGreaterThanOrEqual(previous.position.x + width(previous) + FLOW_MINIMUM_GAP);
    }
  });

  it("retains the origin and collapses only the omitted middle of long histories", () => {
    const model = buildFlowCanvasModel(makeProjection(100));
    expect(model.nodes[0]?.id).toBe("trailhead:0");
    expect(model.nodes[1]?.data.mode).toBe("collapsed_region");
    expect(model.nodes[1]?.data.omittedCount).toBe(92);
    expect(model.edges.some((edge) => edge.source === "trailhead:0" && edge.target === "flow-region:earlier-completed")).toBe(true);
  });

  it("clamps corrupt persisted geometry without accepting preview geometry", () => {
    const projection = makeProjection(2);
    const model = buildFlowCanvasModel(projection, {
      viewportWidth: 768,
      viewportHeight: 768,
      nodeRects: {
        "entity:0": { x: Number.NaN, y: 0, width: 999_999, height: -1 } as FlowNodeRect,
        "entity:1": { x: -999_999, y: 999_999, width: 999_999, height: 999_999 }
      }
    });
    const origin = model.nodes.find((node) => node.data.canonicalNodeId === "entity:0")!;
    const active = model.nodes.find((node) => node.data.canonicalNodeId === "entity:1")!;
    expect(origin.position.x).toBe(64);
    expect(width(active)).toBeLessThanOrEqual(696);
    expect(height(active)).toBeLessThanOrEqual(537.6);
    expect(active.position.y).toBeLessThanOrEqual(1_200);
    expect(journeyNodeRects(model.nodes)).not.toHaveProperty("purpose-preview:preview:future");
  });

  it("moves one canonical node freely without moving its neighbors", () => {
    const model = buildFlowCanvasModel(makeProjection(4));
    const active = model.nodes.find((node) => node.data.mode === "active")!;
    const before = journeyNodeRects(model.nodes);
    expect(constrainJourneyMove(model.nodes, active.id, { x: Number.NaN, y: 0 })).toBe(model.nodes);
    const moved = constrainJourneyMove(model.nodes, active.id, { x: -40_000, y: 3_000 });
    const movedActive = moved.find((node) => node.id === active.id)!;
    expect(movedActive.position).toEqual({ x: -40_000, y: 1_200 });
    for (const node of moved) {
      if (!node.data.canonicalNodeId || node.id === active.id) continue;
      expect(journeyNodeRects(moved)[node.data.canonicalNodeId]).toEqual(before[node.data.canonicalNodeId]);
    }
  });

  it("restores crossing and overlapping saved X/Y positions without reordering them", () => {
    const projection = makeProjection(3);
    const saved: Record<string, FlowNodeRect> = {
      "entity:0": { x: 900, y: 420, width: 360, height: 300 },
      "entity:1": { x: -460, y: -320, width: 300, height: 220 },
      "entity:2": { x: 120, y: 40, width: 540, height: 520 }
    };
    const model = buildFlowCanvasModel(projection, { nodeRects: saved });

    expect(journeyNodeRects(model.nodes)).toMatchObject(saved);
    expect(model.nodes.find((node) => node.data.canonicalNodeId === "entity:1")!.position.x)
      .toBeLessThan(model.nodes.find((node) => node.data.canonicalNodeId === "entity:0")!.position.x);
  });

  it("seeds a promoted preview only when canonical sequence continuity is confirmed", () => {
    const preview = { x: 440, y: 120, width: 250, height: 188 };
    expect(seedPreviewPromotion({}, "new-canonical", preview, false)).toEqual({});
    expect(seedPreviewPromotion({}, "new-canonical", preview, true)).toEqual({ "new-canonical": preview });
    expect(seedPreviewPromotion({ "new-canonical": { x: 1, y: 2, width: 300, height: 200 } }, "new-canonical", preview, true)["new-canonical"]?.x).toBe(1);
  });

  it("allows derived coach movement while excluding it from persisted rects", () => {
    const base = makeProjection(2);
    const childId = "coach:00000000-0000-4000-8000-000000000306";
    const projection = publicFlowProjectionSchema.parse({
      ...base,
      coachChildren: [{
        id: childId,
        ownerNodeId: "instruction:1",
        exchange: {
          schemaVersion: "coach-exchange.v1",
          id: "00000000-0000-4000-8000-000000000306",
          exchangeVersion: 2,
          studyId: base.studyId,
          objectiveId: base.objectiveContext.objectiveId,
          owner: { visibleNodeId: "instruction:1", canonicalEntityId: "entity:1", kind: "instruction_step", taskId: null, taskVersion: null },
          sourceStudyVersion: base.studyVersion,
          providerJobId: "00000000-0000-4000-8000-000000000307",
          learnerQuestion: "Why is this relation useful?",
          focusedAnswer: "Connect the visible relation to the stated purpose.",
          assistanceLevel: "independent",
          exposure: { strategyExposed: false, workedStepExposed: false, solutionExposed: false },
          suggestedNextAction: "continue",
          evidenceEligible: false,
          createdAt: "2026-07-15T12:00:00.000Z"
        },
        olderExchangeCount: 1,
        canonical: false,
        persistedLayout: false
      }],
      edges: [...base.edges, { id: "edge:coach", from: "instruction:1", to: childId, relationship: "supports" }]
    });
    const model = buildFlowCanvasModel(projection, { nodeRects: { [childId]: { x: 9_999, y: 9_999, width: 700, height: 700 } } });
    const child = model.nodes.find((node) => node.id === childId)!;
    expect(child).toMatchObject({ draggable: true, selectable: true, deletable: false, data: { canonicalNodeId: null, mode: "coach", coachExchangeId: "00000000-0000-4000-8000-000000000306" } });
    expect(child.position.x).not.toBe(9_999);
    expect(journeyNodeRects(model.nodes)).not.toHaveProperty(childId);
    const moved = constrainJourneyMove(model.nodes, childId, { x: 1, y: 1 });
    expect(moved).not.toBe(model.nodes);
    expect(moved.find((node) => node.id === childId)?.position).toEqual({ x: 1, y: 1 });
    expect(journeyNodeRects(moved)).not.toHaveProperty(childId);
  });

  it("keeps manual height independent from the viewport", () => {
    expect(normalizeFlowNodeRect({ x: 100_000, y: -3_000, width: 2_000, height: 2_000 }, { x: 0, y: 0, width: 300, height: 200 }, { viewportWidth: 1_024, viewportHeight: 768 })).toEqual({
      x: 50_000,
      y: -1_200,
      width: 760,
      height: 2_000
    });
  });
});

function makeProjection(count: number): PublicFlowProjection {
  const nodes = Array.from({ length: count }, (_, index) => ({
    id: index === 0 ? "trailhead:0" : `instruction:${index}`,
    canonicalEntityId: `entity:${index}`,
    kind: index === 0 ? "trailhead" as const : index % 4 === 0 ? "practice" as const : "instruction" as const,
    phase: index === 0 ? "trailhead" as const : index % 4 === 0 ? "guided_application" as const : "explain_model" as const,
    learningFunction: index === 0 ? "engagement" as const : index % 4 === 0 ? "guided_practice" as const : "instruction" as const,
    status: index === count - 1 ? "active" as const : "complete" as const,
    title: index === count - 1 ? "Current model" : `Waypoint ${index}`,
    purpose: "Keep one visible spatial purpose.",
    sequence: index,
    content: index === count - 1 ? [{ kind: "paragraph" as const, text: "VISIBLE_ACTIVE_CONTENT" }] : [],
    studentProduct: index === count - 1 ? {
      id: `product:${index}`,
      objectiveId: "00000000-0000-4000-8000-000000000302",
      kind: "explanation" as const,
      prompt: "FUTURE_TASK_SECRET",
      responseFormat: "plain_text" as const,
      requiredElements: [],
      evidenceRole: "practice" as const
    } : null,
    assistanceLevel: null
  }));
  return publicFlowProjectionSchema.parse({
    studyId: "00000000-0000-4000-8000-000000000301",
    studyVersion: 7,
    presentationRoute: "flow",
    canonicalEpisodePhase: "teaching",
    sourceContext: { visibility: "visible", confirmedQuestion: "What stays equivalent?", learnerGoal: "Justify equivalent changes.", screenshotRendition: null },
    objectiveContext: {
      learnerGoal: "Justify equivalent changes.",
      targetCapability: "Justify equivalent operations.",
      objectiveId: "00000000-0000-4000-8000-000000000302",
      supportedFacetIds: [],
      unresolvedFacetIds: ["reason"]
    },
    routeRationale: "Begin with the governing model.",
    nodes,
    coachChildren: [],
    edges: nodes.slice(1).map((node, index) => ({ id: `edge:${index}`, from: nodes[index]!.id, to: node.id, relationship: index % 5 === 0 ? "supports" : "continues" })),
    activeNodeId: nodes.at(-1)!.id,
    safePreview: { id: "preview:future", phase: "guided_application", learningFunction: "guided_practice", title: "Next purpose", purpose: "Practice the governing relationship." }
  });
}

function width(node: JourneyCanvasNode): number {
  const value = node.measured?.width ?? node.width ?? node.style?.width;
  return typeof value === "number" ? value : 0;
}

function height(node: JourneyCanvasNode): number {
  const value = node.measured?.height ?? node.height ?? node.style?.height;
  return typeof value === "number" ? value : 0;
}
