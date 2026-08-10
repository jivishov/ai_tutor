import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  coachExchangeSchema,
  createDefaultFlowLayoutPreference,
  createDefaultPresentationPreference,
  flowLayoutEnvelopeSchema,
  flowLayoutPreferenceSchema,
  hookSpecSchema,
  patchFlowLayoutRequestSchema,
  presentationPreferenceSchema,
  publicFlowProjectionSchema,
  safeFlowPreviewSchema
} from "./flow.js";

describe("educational Flow contracts", () => {
  it("rejects explanatory or metadata-only media as a Hook", () => {
    const base = {
      id: randomUUID(),
      studyId: randomUUID(),
      objectiveId: randomUUID(),
      artifactVersion: 1,
      phenomenon: "Two equal-height liquid columns respond differently when one tube narrows.",
      learnerPrompt: "Predict which surface moves farther before seeing an explanation.",
      instructionalExposure: "non_explanatory",
      accessibilityEquivalent: "Text description of both columns before any outcome or mechanism is explained.",
      expectedStudentAction: "predict",
      evidenceEligible: false
    };
    const localReview = { schemaVersion: "reviewed-media.v1", identity: { provider: "trusted_local", assetKey: "equal-liquid-columns" }, reviewStatus: "reviewed", reviewedAt: "2026-07-14T12:00:00.000Z", captionStatus: "not_applicable", semanticAlternative: "Equivalent non-explanatory text.", targetExplanationClassification: "non_explanatory", hookEligible: true, embedEligible: false, evidenceEligible: false };
    const externalReview = { ...localReview, identity: { provider: "youtube", videoId: "dQw4w9WgXcQ" }, captionStatus: "verified_present", embedEligible: true };
    expect(hookSpecSchema.safeParse({
      ...base,
      media: { kind: "reviewed_clip", provenance: "content_reviewed_external", localAssetKey: null, url: "https://example.edu/clip", containsTargetExplanation: false }
    }).success).toBe(false);
    expect(hookSpecSchema.safeParse({
      ...base,
      media: { kind: "reviewed_clip", provenance: "content_reviewed_external", localAssetKey: null, url: "https://example.edu/clip", review: { ...externalReview, targetExplanationClassification: "contains_target_explanation", hookEligible: false }, containsTargetExplanation: false }
    }).success).toBe(false);
    expect(hookSpecSchema.safeParse({
      ...base,
      media: { kind: "local_animation", provenance: "content_reviewed_external", localAssetKey: "mixed-provenance", url: "https://example.edu/animation", review: externalReview, containsTargetExplanation: false }
    }).success).toBe(false);
    expect(hookSpecSchema.safeParse({
      ...base,
      media: { kind: "reviewed_clip", provenance: "content_reviewed_external", localAssetKey: null, url: "https://example.edu/different-clip", review: externalReview, containsTargetExplanation: false }
    }).success).toBe(false);
    expect(hookSpecSchema.safeParse({
      ...base,
      media: { kind: "reviewed_clip", provenance: "content_reviewed_external", localAssetKey: null, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", review: externalReview, containsTargetExplanation: false }
    }).success).toBe(true);
    expect(hookSpecSchema.safeParse({
      ...base,
      media: { kind: "trusted_scenario", provenance: "trusted_local", localAssetKey: "equal-liquid-columns", url: null, review: localReview, containsTargetExplanation: false }
    }).success).toBe(true);
  });

  it("requires assistance provenance to match coach exposure", () => {
    const invalid = coachExchangeSchema.safeParse({
      schemaVersion: "coach-exchange.v1",
      id: randomUUID(),
      exchangeVersion: 1,
      studyId: randomUUID(),
      objectiveId: randomUUID(),
      owner: { visibleNodeId: "instruction:current", canonicalEntityId: randomUUID(), kind: "instruction_step", taskId: null, taskVersion: null },
      sourceStudyVersion: 1,
      providerJobId: randomUUID(),
      learnerQuestion: "What should I do first?",
      focusedAnswer: "Subtract the same value from both sides.",
      assistanceLevel: "independent",
      exposure: { strategyExposed: true, workedStepExposed: false, solutionExposed: false },
      suggestedNextAction: "fresh_task",
      evidenceEligible: false,
      createdAt: "2026-07-15T12:00:00.000Z"
    });
    expect(invalid.success).toBe(false);
  });

  it("keeps focus out of presentation preferences and in Flow layout", () => {
    const valid = createDefaultPresentationPreference("flow", true);
    expect(valid).toEqual({ selectedRoute: "flow", selectedProjection: "flow_journey", reducedMotion: true });
    expect(presentationPreferenceSchema.safeParse({ ...valid, focusState: { activeNodeId: "node" } }).success).toBe(false);
    expect(createDefaultFlowLayoutPreference().focusedNodeId).toBeNull();
  });

  it("rejects duplicate visible nodes and edges that reference hidden nodes", () => {
    const preference = createDefaultPresentationPreference("flow");
    const node = {
      id: "trailhead:current",
      canonicalEntityId: randomUUID(),
      kind: "trailhead",
      phase: "trailhead",
      learningFunction: "engagement",
      status: "active",
      title: "Confirmed target",
      purpose: "Keep the learning destination visible.",
      sequence: 0,
      content: [],
      studentProduct: null,
      assistanceLevel: null
    };
    const projection = {
      studyId: randomUUID(),
      studyVersion: 1,
      presentationRoute: preference.selectedRoute,
      canonicalEpisodePhase: "drafting",
      sourceContext: { visibility: "visible", confirmedQuestion: "What relationship is preserved?", learnerGoal: "Explain the relationship.", screenshotRendition: null },
      objectiveContext: { learnerGoal: "Learn the relationship.", targetCapability: "Explain the relationship.", objectiveId: randomUUID(), supportedFacetIds: [], unresolvedFacetIds: ["reasoning"] },
      routeRationale: "The confirmed target is shared across routes.",
      nodes: [node, { ...node }],
      edges: [{ id: "edge:hidden", from: node.id, to: "instruction:hidden", relationship: "continues" }],
      activeNodeId: node.id,
      safePreview: null
    };
    expect(publicFlowProjectionSchema.safeParse(projection).success).toBe(false);
  });

  it("keeps safe previews at their exact five-field allowlist", () => {
    const preview = {
      id: "instruction:future",
      phase: "guided_application",
      learningFunction: "guided_practice",
      title: "Apply the model",
      purpose: "Use the relationship in a fresh surface context."
    };
    expect(safeFlowPreviewSchema.parse(preview)).toEqual(preview);
    for (const forbidden of ["content", "taskPrompt", "media", "answer", "options", "hint", "rubric", "resources", "attachmentRef"]) {
      expect(safeFlowPreviewSchema.safeParse({ ...preview, [forbidden]: "PRIVATE_FUTURE_CANARY" }).success).toBe(false);
    }
  });

  it("requires strict visible or retrieval-withheld source context", () => {
    const visible = {
      visibility: "visible" as const,
      confirmedQuestion: "Use the exact confirmed question.",
      learnerGoal: "Explain why the method works.",
      screenshotRendition: {
        ref: `/api/studies/${randomUUID()}/sources/${randomUUID()}/rendition`,
        width: 640,
        height: 360
      }
    };
    const base = validProjection(visible);
    expect(publicFlowProjectionSchema.safeParse(base).success).toBe(true);
    const withheld = { ...base, sourceContext: { visibility: "withheld_for_retrieval" }, objectiveContext: { ...base.objectiveContext, learnerGoal: null, targetCapability: null, objectiveId: null, supportedFacetIds: [], unresolvedFacetIds: [] } };
    expect(publicFlowProjectionSchema.safeParse(withheld).success).toBe(true);
    expect(publicFlowProjectionSchema.safeParse({ ...base, sourceContext: { visibility: "withheld_for_retrieval", confirmedQuestion: "LEAK" } }).success).toBe(false);
    expect(publicFlowProjectionSchema.safeParse({ ...withheld, objectiveContext: { ...withheld.objectiveContext, learnerGoal: "LEAK" } }).success).toBe(false);
    expect(publicFlowProjectionSchema.safeParse({ ...base, sourceContext: { ...visible, localPath: "C:\\private\\question.png" } }).success).toBe(false);
  });

  it("defines strict revisioned Flow layout commands without React Flow serialization", () => {
    const preference = createDefaultFlowLayoutPreference();
    expect(flowLayoutPreferenceSchema.parse(preference)).toEqual(preference);
    expect(flowLayoutEnvelopeSchema.parse({ layoutRevision: 0, preference })).toEqual({ layoutRevision: 0, preference });
    const request = {
      commandId: randomUUID(),
      expectedLayoutRevision: 0,
      operations: [
        { kind: "set_node_rect" as const, nodeId: "instruction:current", rect: { x: 120, y: 80, width: 640, height: 520 } },
        { kind: "set_node_sizing" as const, nodeId: "instruction:current", mode: "manual" as const },
        { kind: "set_viewport" as const, viewport: { x: -100, y: 20, zoom: 0.9 } },
        { kind: "set_collapsed_regions" as const, collapsedRegionIds: ["earlier-completed"] }
      ]
    };
    expect(patchFlowLayoutRequestSchema.parse(request)).toEqual(request);
    expect(patchFlowLayoutRequestSchema.safeParse({ ...request, studyVersion: 8 }).success).toBe(false);
    expect(patchFlowLayoutRequestSchema.safeParse({ ...request, operations: [{ kind: "reset_layout" }, request.operations[0]] }).success).toBe(false);
    expect(patchFlowLayoutRequestSchema.safeParse({ ...request, operations: [{ kind: "set_node_rect", nodeId: "purpose-preview:future", rect: { x: 0, y: 0, width: 320, height: 180 } }] }).success).toBe(false);
    expect(patchFlowLayoutRequestSchema.safeParse({ ...request, operations: [{ kind: "set_node_rect", nodeId: `coach:${randomUUID()}`, rect: { x: 0, y: 0, width: 320, height: 180 } }] }).success).toBe(false);
    expect(patchFlowLayoutRequestSchema.safeParse({ ...request, operations: [{ kind: "set_node_sizing", nodeId: "purpose-preview:future", mode: "manual" }] }).success).toBe(false);
    expect(patchFlowLayoutRequestSchema.safeParse({ ...request, operations: [{ kind: "set_focused_node", focusedNodeId: `coach:${randomUUID()}` }] }).success).toBe(false);
    expect(flowLayoutPreferenceSchema.safeParse({ ...preference, reactFlow: { nodes: [], edges: [] } }).success).toBe(false);
  });
});

function validProjection(sourceContext: unknown) {
  const studyId = randomUUID();
  const objectiveId = randomUUID();
  const nodeId = "trailhead:current";
  return {
    studyId,
    studyVersion: 1,
    presentationRoute: "flow",
    canonicalEpisodePhase: "drafting",
    sourceContext,
    objectiveContext: { learnerGoal: "Learn the relationship.", targetCapability: "Explain the relationship.", objectiveId, supportedFacetIds: [], unresolvedFacetIds: ["reasoning"] },
    routeRationale: "The confirmed target is shared across routes.",
    nodes: [{ id: nodeId, canonicalEntityId: randomUUID(), kind: "trailhead", phase: "trailhead", learningFunction: "engagement", status: "active", title: "Confirmed target", purpose: "Keep the target visible.", sequence: 0, hook: null, content: [], studentProduct: null, assistanceLevel: null }],
    coachChildren: [],
    edges: [],
    activeNodeId: nodeId,
    safePreview: null
  };
}
