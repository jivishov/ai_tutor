import { z } from "zod";
import { assistanceLevelSchema, episodePhaseSchema } from "./domain.js";
import { instructionContentBlockSchema } from "./instruction.js";
import { coachExchangeSchema } from "./coach.js";
import { publicReviewedMediaSchema } from "./resources.js";
export { coachExchangeSchema } from "./coach.js";

export const presentationRouteSchema = z.enum(["classic", "flow"]);
export const presentationProjectionSchema = z.preprocess(
  (value) => value === "atlas" ? "flow_journey" : value,
  z.enum(["guided", "outline", "flow_journey", "atlas_overview"])
);

export const flowPhaseSchema = z.enum([
  "trailhead",
  "engage_elicit",
  "explain_model",
  "guided_application",
  "independent_demonstration",
  "consolidate",
  "delayed_retrieval"
]);

export const learningFunctionSchema = z.enum([
  "engagement",
  "diagnostic",
  "instruction",
  "guided_practice",
  "independent_evidence",
  "reflection",
  "retrieval"
]);

export const flowNodeStatusSchema = z.enum([
  "complete",
  "active",
  "preview",
  "collapsed",
  "needs_revisit",
  "failed"
]);

export const hookSpecSchema = z.object({
  id: z.string().uuid(),
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  artifactVersion: z.number().int().positive(),
  phenomenon: z.string().min(1).max(4_000),
  learnerPrompt: z.string().min(1).max(2_000),
  media: z.object({
    kind: z.enum(["trusted_scenario", "image_sequence", "local_animation", "reviewed_clip"]),
    provenance: z.enum(["trusted_local", "content_reviewed_external"]),
    localAssetKey: z.string().min(1).nullable(),
    url: z.string().url().nullable(),
    review: publicReviewedMediaSchema,
    containsTargetExplanation: z.literal(false)
  }).strict(),
  instructionalExposure: z.literal("non_explanatory"),
  accessibilityEquivalent: z.string().min(1).max(4_000),
  expectedStudentAction: z.enum(["notice", "predict", "estimate", "initial_explanation"]),
  evidenceEligible: z.literal(false)
}).strict().superRefine((hook, context) => {
  if (hook.media.provenance === "trusted_local" && !hook.media.localAssetKey) {
    context.addIssue({ code: "custom", path: ["media", "localAssetKey"], message: "Trusted local Hooks require a local asset key" });
  }
  if (hook.media.provenance === "trusted_local" && hook.media.url !== null) {
    context.addIssue({ code: "custom", path: ["media", "url"], message: "Trusted local Hooks cannot use an external URL" });
  }
  if (hook.media.provenance === "content_reviewed_external" && !hook.media.url) {
    context.addIssue({ code: "custom", path: ["media", "url"], message: "Reviewed external Hook media requires a URL" });
  }
  if (hook.media.provenance === "content_reviewed_external" && hook.media.localAssetKey !== null) {
    context.addIssue({ code: "custom", path: ["media", "localAssetKey"], message: "Reviewed external Hook media cannot claim a trusted local asset" });
  }
  if (hook.media.provenance === "content_reviewed_external" && hook.media.kind !== "reviewed_clip") {
    context.addIssue({ code: "custom", path: ["media", "kind"], message: "External Hook media must be a content-reviewed clip" });
  }
  if (!hook.media.review.hookEligible || hook.media.review.targetExplanationClassification !== "non_explanatory") {
    context.addIssue({ code: "custom", path: ["media", "review"], message: "Hook media requires a registry-sanitized non-explanatory Hook review" });
  }
  if (hook.media.provenance === "trusted_local" && (hook.media.review.identity.provider !== "trusted_local" || hook.media.review.identity.assetKey !== hook.media.localAssetKey)) {
    context.addIssue({ code: "custom", path: ["media", "review", "identity"], message: "The reviewed local identity must match the Hook asset" });
  }
  if (hook.media.provenance === "content_reviewed_external" && hook.media.review.identity.provider !== "youtube") {
    context.addIssue({ code: "custom", path: ["media", "review", "identity"], message: "Reviewed external Hook media requires a validated external identity" });
  }
  if (
    hook.media.provenance === "content_reviewed_external"
    && hook.media.review.identity.provider === "youtube"
    && hook.media.url !== `https://www.youtube.com/watch?v=${hook.media.review.identity.videoId}`
  ) {
    context.addIssue({ code: "custom", path: ["media", "url"], message: "Reviewed external Hook URLs must match the exact reviewed media identity" });
  }
});

export const studentProductSchema = z.object({
  id: z.string().min(1),
  objectiveId: z.string().uuid().nullable(),
  kind: z.enum(["calculation", "prediction", "graph", "comparison", "claim_evidence_reasoning", "annotated_model", "explanation"]),
  prompt: z.string().min(1).max(8_000),
  responseFormat: z.enum(["single_select", "numeric", "math_text", "plain_text", "structured_data"]),
  requiredElements: z.array(z.string().min(1)).max(12),
  evidenceRole: z.enum(["practice", "independent_candidate", "retrieval_candidate"])
}).strict().superRefine((product, context) => {
  if (product.evidenceRole !== "retrieval_candidate" && product.objectiveId === null) {
    context.addIssue({ code: "custom", path: ["objectiveId"], message: "Only a redacted retrieval product may omit its objective identifier" });
  }
});

export const flowFocusStateSchema = z.object({
  activeNodeId: z.string().min(1).nullable(),
  restoreTargetId: z.string().min(1).nullable(),
  transition: z.enum(["immediate", "spatial"])
}).strict();

export const flowNodeRectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive()
}).strict();

const flowLayoutNodeIdSchema = z.string().min(1).max(200).refine(
  (nodeId) => !nodeId.startsWith("purpose-preview:") && !nodeId.startsWith("flow-region:") && !nodeId.startsWith("coach:"),
  "Only canonical Flow nodes can have persisted rectangles"
);

const flowViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().finite().positive()
}).strict();

export const flowLayoutPreferenceSchema = z.object({
  schemaVersion: z.literal("flow-layout.v1"),
  nodeRects: z.record(flowLayoutNodeIdSchema, flowNodeRectSchema),
  manualSizedNodeIds: z.array(flowLayoutNodeIdSchema).max(500),
  viewport: flowViewportSchema,
  collapsedRegionIds: z.array(z.string().min(1).max(200)).max(100),
  focusedNodeId: flowLayoutNodeIdSchema.nullable()
}).strict();

export const flowLayoutEnvelopeSchema = z.object({
  layoutRevision: z.number().int().nonnegative(),
  preference: flowLayoutPreferenceSchema
}).strict();

export const flowLayoutOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("set_node_rect"),
    nodeId: flowLayoutNodeIdSchema,
    rect: flowNodeRectSchema
  }).strict(),
  z.object({
    kind: z.literal("set_node_sizing"),
    nodeId: flowLayoutNodeIdSchema,
    mode: z.enum(["auto", "manual"])
  }).strict(),
  z.object({ kind: z.literal("set_viewport"), viewport: flowViewportSchema }).strict(),
  z.object({
    kind: z.literal("set_collapsed_regions"),
    collapsedRegionIds: z.array(z.string().min(1).max(200)).max(100)
  }).strict(),
  z.object({ kind: z.literal("set_focused_node"), focusedNodeId: flowLayoutNodeIdSchema.nullable() }).strict(),
  z.object({ kind: z.literal("reset_layout") }).strict()
]);

export const patchFlowLayoutRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedLayoutRevision: z.number().int().nonnegative(),
  operations: z.array(flowLayoutOperationSchema).min(1).max(200)
}).strict().superRefine((request, context) => {
  const resetIndex = request.operations.findIndex((operation) => operation.kind === "reset_layout");
  if (resetIndex >= 0 && request.operations.length !== 1) {
    context.addIssue({ code: "custom", path: ["operations", resetIndex], message: "Reset layout must be the only operation in its batch" });
  }
});

const visibleFlowSourceContextSchema = z.object({
  visibility: z.literal("visible"),
  confirmedQuestion: z.string().min(1).max(20_000),
  learnerGoal: z.string().min(1).max(2_000),
  screenshotRendition: z.object({
    ref: z.string().regex(/^\/api\/studies\/[0-9a-f-]{36}\/sources\/[0-9a-f-]{36}\/rendition$/i),
    width: z.number().int().positive(),
    height: z.number().int().positive()
  }).strict().nullable()
}).strict();

const withheldFlowSourceContextSchema = z.object({
  visibility: z.literal("withheld_for_retrieval")
}).strict();

export const flowSourceContextSchema = z.discriminatedUnion("visibility", [
  visibleFlowSourceContextSchema,
  withheldFlowSourceContextSchema
]);

export const presentationPreferenceSchema = z.object({
  selectedRoute: presentationRouteSchema,
  selectedProjection: presentationProjectionSchema,
  reducedMotion: z.boolean()
}).strict();

export const presentationPreferenceEnvelopeSchema = z.object({
  presentationRevision: z.number().int().nonnegative(),
  preference: presentationPreferenceSchema
}).strict();

const legacyPresentationPreferenceInputSchema = z.object({
  selectedRoute: presentationRouteSchema,
  selectedProjection: z.preprocess((value) => value === "atlas" ? "flow_journey" : value, z.enum(["guided", "outline", "flow_journey"])),
  viewport: flowViewportSchema.optional(),
  nodePositions: z.record(z.string().min(1), z.object({ x: z.number().finite(), y: z.number().finite() }).strict()).optional(),
  collapsedRegionIds: z.array(z.string().min(1)).optional(),
  reducedMotion: z.boolean(),
  focusState: flowFocusStateSchema.optional()
}).strict();

const currentPresentationPreferenceRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedPresentationRevision: z.number().int().nonnegative(),
  preference: presentationPreferenceSchema
}).strict();

const legacyPresentationPreferenceRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  preference: legacyPresentationPreferenceInputSchema
}).strict();

export const updatePresentationPreferenceRequestSchema = z.union([
  currentPresentationPreferenceRequestSchema.transform((input) => ({ ...input, legacyInput: false as const })),
  legacyPresentationPreferenceRequestSchema.transform((input) => ({
    commandId: input.commandId,
    expectedPresentationRevision: null,
    preference: presentationPreferenceSchema.parse({
      selectedRoute: input.preference.selectedRoute,
      selectedProjection: input.preference.selectedProjection,
      reducedMotion: input.preference.reducedMotion
    }),
    legacyInput: true as const
  }))
]);

export const publicFlowNodeSchema = z.object({
  id: z.string().min(1),
  canonicalEntityId: z.string().min(1),
  kind: z.enum(["trailhead", "elicitation", "instruction", "practice", "checkpoint", "reflection", "retrieval"]),
  phase: flowPhaseSchema,
  learningFunction: learningFunctionSchema,
  status: flowNodeStatusSchema,
  title: z.string().min(1),
  purpose: z.string().min(1),
  sequence: z.number().int().nonnegative(),
  hook: hookSpecSchema.nullable().default(null),
  content: z.array(instructionContentBlockSchema),
  studentProduct: studentProductSchema.nullable(),
  assistanceLevel: assistanceLevelSchema.nullable()
}).strict().superRefine((node, context) => {
  if (node.status === "preview" && (node.content.length > 0 || node.studentProduct !== null)) {
    context.addIssue({ code: "custom", path: ["status"], message: "Preview nodes cannot disclose content or tasks" });
  }
  if (node.hook && node.kind !== "elicitation") {
    context.addIssue({ code: "custom", path: ["hook"], message: "Local Hook fixtures are reserved for elicitation nodes" });
  }
});

export const publicFlowEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  relationship: z.enum(["continues", "supports", "revisits"])
}).strict();

export const publicFlowCoachChildSchema = z.object({
  id: z.string().startsWith("coach:"),
  ownerNodeId: z.string().min(1),
  exchange: coachExchangeSchema,
  olderExchangeCount: z.number().int().nonnegative(),
  canonical: z.literal(false),
  persistedLayout: z.literal(false)
}).strict();

export const safeFlowPreviewSchema = z.object({
  id: z.string().min(1),
  phase: flowPhaseSchema,
  learningFunction: learningFunctionSchema,
  title: z.string().min(1),
  purpose: z.string().min(1)
}).strict();

export const publicFlowProjectionSchema = z.object({
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  presentationRoute: presentationRouteSchema,
  canonicalEpisodePhase: episodePhaseSchema,
  sourceContext: flowSourceContextSchema,
  objectiveContext: z.object({
    learnerGoal: z.string().min(1).nullable(),
    targetCapability: z.string().min(1).nullable(),
    objectiveId: z.string().uuid().nullable(),
    supportedFacetIds: z.array(z.string().min(1)),
    unresolvedFacetIds: z.array(z.string().min(1))
  }).strict(),
  routeRationale: z.string().min(1),
  nodes: z.array(publicFlowNodeSchema),
  coachChildren: z.array(publicFlowCoachChildSchema).max(1),
  edges: z.array(publicFlowEdgeSchema),
  activeNodeId: z.string().min(1),
  safePreview: safeFlowPreviewSchema.nullable()
}).strict().superRefine((projection, context) => {
  if (projection.sourceContext.visibility === "withheld_for_retrieval") {
    if (projection.objectiveContext.learnerGoal !== null) context.addIssue({ code: "custom", path: ["objectiveContext", "learnerGoal"], message: "Learner goal must be redacted during uncued retrieval" });
    if (projection.objectiveContext.targetCapability !== null) context.addIssue({ code: "custom", path: ["objectiveContext", "targetCapability"], message: "Target capability must be redacted during uncued retrieval" });
    if (projection.objectiveContext.objectiveId !== null) context.addIssue({ code: "custom", path: ["objectiveContext", "objectiveId"], message: "Target identifiers must be redacted during uncued retrieval" });
    if (projection.objectiveContext.supportedFacetIds.length || projection.objectiveContext.unresolvedFacetIds.length) context.addIssue({ code: "custom", path: ["objectiveContext"], message: "Facet identifiers must be redacted during uncued retrieval" });
  } else {
    if (projection.objectiveContext.learnerGoal === null) context.addIssue({ code: "custom", path: ["objectiveContext", "learnerGoal"], message: "Visible source context requires the learner goal" });
    if (projection.objectiveContext.targetCapability === null) context.addIssue({ code: "custom", path: ["objectiveContext", "targetCapability"], message: "Visible source context requires the target capability" });
    if (projection.objectiveContext.objectiveId === null) context.addIssue({ code: "custom", path: ["objectiveContext", "objectiveId"], message: "Visible source context requires the target identifier" });
  }
  const active = projection.nodes.filter((node) => node.status === "active");
  if (active.length !== 1 || active[0]?.id !== projection.activeNodeId) {
    context.addIssue({ code: "custom", path: ["activeNodeId"], message: "Flow projections require exactly one matching active node" });
  }
  const canonicalNodeIds = new Set(projection.nodes.map((node) => node.id));
  const coachNodeIds = new Set(projection.coachChildren.map((child) => child.id));
  const nodeIds = new Set([...canonicalNodeIds, ...coachNodeIds]);
  if (nodeIds.size !== projection.nodes.length + projection.coachChildren.length) {
    context.addIssue({ code: "custom", path: ["nodes"], message: "Flow node identifiers must be unique" });
  }
  for (const [index, edge] of projection.edges.entries()) {
    if (!nodeIds.has(edge.from)) context.addIssue({ code: "custom", path: ["edges", index, "from"], message: "Flow edges must start at a visible node" });
    if (!nodeIds.has(edge.to)) context.addIssue({ code: "custom", path: ["edges", index, "to"], message: "Flow edges must end at a visible node" });
  }
  for (const [index, child] of projection.coachChildren.entries()) {
    if (!canonicalNodeIds.has(child.ownerNodeId)) context.addIssue({ code: "custom", path: ["coachChildren", index, "ownerNodeId"], message: "Coach children must belong to a visible canonical node" });
    if (child.ownerNodeId !== projection.activeNodeId) context.addIssue({ code: "custom", path: ["coachChildren", index, "ownerNodeId"], message: "Coach children can belong only to the current active node" });
    if (child.exchange.owner.visibleNodeId !== child.ownerNodeId) context.addIssue({ code: "custom", path: ["coachChildren", index, "exchange", "owner"], message: "Coach child ownership must match its Flow owner" });
    if (!projection.edges.some((edge) => edge.from === child.ownerNodeId && edge.to === child.id && edge.relationship === "supports")) context.addIssue({ code: "custom", path: ["coachChildren", index], message: "Coach children require a support edge" });
  }
  if (projection.safePreview && projection.nodes.some((node) => node.id === projection.safePreview?.id)) {
    context.addIssue({ code: "custom", path: ["safePreview"], message: "Safe preview metadata must remain separate from visible node content" });
  }
  for (const [index, node] of projection.nodes.entries()) {
    if (node.hook && (node.hook.studyId !== projection.studyId || node.hook.objectiveId !== projection.objectiveContext.objectiveId)) {
      context.addIssue({ code: "custom", path: ["nodes", index, "hook"], message: "Hook fixtures must belong to the projected study and objective" });
    }
  }
});

export function createDefaultPresentationPreference(route: PresentationRoute = "classic", reducedMotion = false): PresentationPreference {
  return presentationPreferenceSchema.parse({
    selectedRoute: route,
    selectedProjection: route === "classic" ? "guided" : "flow_journey",
    reducedMotion
  });
}

export function createDefaultFlowLayoutPreference(): FlowLayoutPreference {
  return flowLayoutPreferenceSchema.parse({
    schemaVersion: "flow-layout.v1",
    nodeRects: {},
    manualSizedNodeIds: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    collapsedRegionIds: ["earlier-completed"],
    focusedNodeId: null
  });
}

export type PresentationRoute = z.infer<typeof presentationRouteSchema>;
export type PresentationProjection = z.infer<typeof presentationProjectionSchema>;
export type FlowPhase = z.infer<typeof flowPhaseSchema>;
export type LearningFunction = z.infer<typeof learningFunctionSchema>;
export type FlowNodeStatus = z.infer<typeof flowNodeStatusSchema>;
export type HookSpec = z.infer<typeof hookSpecSchema>;
export type StudentProduct = z.infer<typeof studentProductSchema>;
export type PresentationPreference = z.infer<typeof presentationPreferenceSchema>;
export type PresentationPreferenceEnvelope = z.infer<typeof presentationPreferenceEnvelopeSchema>;
export type UpdatePresentationPreferenceRequest = z.infer<typeof updatePresentationPreferenceRequestSchema>;
export type FlowNodeRect = z.infer<typeof flowNodeRectSchema>;
export type FlowLayoutPreference = z.infer<typeof flowLayoutPreferenceSchema>;
export type FlowLayoutEnvelope = z.infer<typeof flowLayoutEnvelopeSchema>;
export type FlowLayoutOperation = z.infer<typeof flowLayoutOperationSchema>;
export type PatchFlowLayoutRequest = z.infer<typeof patchFlowLayoutRequestSchema>;
export type FlowSourceContext = z.infer<typeof flowSourceContextSchema>;
export type PublicFlowNode = z.infer<typeof publicFlowNodeSchema>;
export type PublicFlowEdge = z.infer<typeof publicFlowEdgeSchema>;
export type PublicFlowCoachChild = z.infer<typeof publicFlowCoachChildSchema>;
export type SafeFlowPreview = z.infer<typeof safeFlowPreviewSchema>;
export type PublicFlowProjection = z.infer<typeof publicFlowProjectionSchema>;
