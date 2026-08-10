import { z } from "zod";
import { episodePhaseSchema } from "./domain.js";

export const atlasOverviewRetrievalRedaction = {
  markerId: "atlas:retrieval:current",
  regionId: "current-retrieval",
  regionTitle: "Current retrieval",
  regionPurpose: "Prior context is withheld until the uncued response is submitted.",
  title: "Fresh retrieval in progress",
  summary: "The source, target, prior instruction, attempts, support, media, resources, interactives, and evidence trail are resting until this response is submitted.",
  explanation: "Atlas history returns after this uncued retrieval response is submitted."
} as const;

export const atlasOverviewLandmarkKindSchema = z.enum([
  "source",
  "objective",
  "instruction",
  "coaching",
  "resource",
  "media",
  "interactive",
  "evidence",
  "review",
  "retrieval"
]);

export const atlasOverviewLandmarkStatusSchema = z.enum([
  "active",
  "complete",
  "pending",
  "needs_revisit",
  "due",
  "non_evidentiary",
  "redacted"
]);

export const atlasOverviewActionSchema = z.object({
  kind: z.enum([
    "return_to_current",
    "open_guided",
    "open_outline",
    "open_flow",
    "expand_region",
    "collapse_region",
    "fit_current",
    "home"
  ]),
  regionId: z.string().min(1).max(120).nullable()
}).strict().superRefine((action, context) => {
  const needsRegion = action.kind === "expand_region" || action.kind === "collapse_region";
  if (needsRegion !== (action.regionId !== null)) {
    context.addIssue({ code: "custom", path: ["regionId"], message: "Only region actions carry a region identifier" });
  }
});

export const atlasOverviewLandmarkSchema = z.object({
  id: z.string().startsWith("atlas:").max(240),
  canonicalEntityId: z.string().min(1).max(240).nullable(),
  kind: atlasOverviewLandmarkKindSchema,
  regionId: z.string().min(1).max(120),
  title: z.string().min(1).max(240),
  summary: z.string().min(1).max(2_000),
  status: atlasOverviewLandmarkStatusSchema,
  sequence: z.number().int().nonnegative(),
  occurredAt: z.string().datetime({ offset: true }).nullable(),
  interactionEvidenceEligible: z.literal(false),
  actions: z.array(atlasOverviewActionSchema).max(4)
}).strict();

export const atlasOverviewEdgeSchema = z.object({
  id: z.string().startsWith("atlas-edge:").max(520),
  from: z.string().startsWith("atlas:").max(240),
  to: z.string().startsWith("atlas:").max(240),
  relationship: z.enum(["targets", "prerequisite", "continues", "supports", "documents", "revisits", "explore"])
}).strict();

export const atlasOverviewRegionSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(120),
  purpose: z.string().min(1).max(500),
  landmarkIds: z.array(z.string().startsWith("atlas:").max(240)).max(500),
  collapsedByDefault: z.boolean()
}).strict();

export const atlasOverviewRetrievalStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available") }).strict(),
  z.object({
    state: z.literal("withheld_for_retrieval"),
    explanation: z.literal(atlasOverviewRetrievalRedaction.explanation)
  }).strict()
]);

export const publicAtlasOverviewProjectionSchema = z.object({
  schemaVersion: z.literal("atlas-overview.v1"),
  studyId: z.string().uuid(),
  studyVersion: z.number().int().nonnegative(),
  canonicalEpisodePhase: episodePhaseSchema,
  retrieval: atlasOverviewRetrievalStateSchema,
  regions: z.array(atlasOverviewRegionSchema).min(1).max(24),
  landmarks: z.array(atlasOverviewLandmarkSchema).min(1).max(500),
  edges: z.array(atlasOverviewEdgeSchema).max(1_000),
  currentLandmarkId: z.string().startsWith("atlas:").max(240),
  actions: z.array(atlasOverviewActionSchema).min(1).max(8)
}).strict().superRefine((projection, context) => {
  const landmarkIds = new Set(projection.landmarks.map((landmark) => landmark.id));
  if (landmarkIds.size !== projection.landmarks.length) {
    context.addIssue({ code: "custom", path: ["landmarks"], message: "Atlas landmark identifiers must be unique" });
  }
  if (!landmarkIds.has(projection.currentLandmarkId)) {
    context.addIssue({ code: "custom", path: ["currentLandmarkId"], message: "The current Atlas landmark must be visible" });
  }
  const regionIds = new Set(projection.regions.map((region) => region.id));
  if (regionIds.size !== projection.regions.length) {
    context.addIssue({ code: "custom", path: ["regions"], message: "Atlas region identifiers must be unique" });
  }
  const assigned = new Map<string, number>();
  for (const [regionIndex, region] of projection.regions.entries()) {
    for (const [landmarkIndex, landmarkId] of region.landmarkIds.entries()) {
      if (!landmarkIds.has(landmarkId)) {
        context.addIssue({ code: "custom", path: ["regions", regionIndex, "landmarkIds", landmarkIndex], message: "Atlas regions may reference only visible landmarks" });
      }
      assigned.set(landmarkId, (assigned.get(landmarkId) ?? 0) + 1);
    }
  }
  for (const [index, landmark] of projection.landmarks.entries()) {
    if (!regionIds.has(landmark.regionId)) {
      context.addIssue({ code: "custom", path: ["landmarks", index, "regionId"], message: "Every Atlas landmark must belong to a visible region" });
    }
    if (assigned.get(landmark.id) !== 1) {
      context.addIssue({ code: "custom", path: ["landmarks", index, "id"], message: "Every Atlas landmark must appear in exactly one region" });
    }
  }
  for (const [index, edge] of projection.edges.entries()) {
    if (!landmarkIds.has(edge.from)) context.addIssue({ code: "custom", path: ["edges", index, "from"], message: "Atlas edges must start at a visible landmark" });
    if (!landmarkIds.has(edge.to)) context.addIssue({ code: "custom", path: ["edges", index, "to"], message: "Atlas edges must end at a visible landmark" });
  }
  const current = projection.landmarks.find((landmark) => landmark.id === projection.currentLandmarkId);
  if (current?.status !== "active" && current?.status !== "redacted") {
    context.addIssue({ code: "custom", path: ["currentLandmarkId"], message: "The current Atlas landmark must be active or redacted" });
  }
  const actionKinds = projection.actions.map((action) => action.kind);
  if (new Set(actionKinds).size !== actionKinds.length) {
    context.addIssue({ code: "custom", path: ["actions"], message: "Atlas projection actions must be unique" });
  }
  if (projection.retrieval.state === "withheld_for_retrieval") {
    const marker = projection.landmarks[0];
    const region = projection.regions[0];
    const safe = projection.landmarks.length === 1
      && marker?.id === atlasOverviewRetrievalRedaction.markerId
      && marker?.canonicalEntityId === null
      && marker?.kind === "retrieval"
      && marker?.regionId === atlasOverviewRetrievalRedaction.regionId
      && marker?.title === atlasOverviewRetrievalRedaction.title
      && marker?.summary === atlasOverviewRetrievalRedaction.summary
      && marker?.status === "redacted"
      && marker?.sequence === 0
      && marker?.occurredAt === null
      && marker?.actions.length === 1
      && marker.actions[0]?.kind === "return_to_current"
      && marker.actions[0]?.regionId === null
      && projection.edges.length === 0
      && projection.regions.length === 1
      && region?.id === atlasOverviewRetrievalRedaction.regionId
      && region?.title === atlasOverviewRetrievalRedaction.regionTitle
      && region?.purpose === atlasOverviewRetrievalRedaction.regionPurpose
      && region?.collapsedByDefault === false
      && region?.landmarkIds.length === 1
      && region.landmarkIds[0] === atlasOverviewRetrievalRedaction.markerId
      && projection.currentLandmarkId === atlasOverviewRetrievalRedaction.markerId;
    if (!safe) context.addIssue({ code: "custom", path: ["retrieval"], message: "Uncued retrieval may expose only one generic redacted marker" });
    if (projection.actions.some((action) => action.kind !== "return_to_current")) {
      context.addIssue({ code: "custom", path: ["actions"], message: "Redacted Atlas projections may only return to current work" });
    }
  } else {
    for (const required of ["return_to_current", "open_guided", "open_outline", "open_flow"] as const) {
      if (!actionKinds.includes(required)) context.addIssue({ code: "custom", path: ["actions"], message: `Available Atlas projections require ${required}` });
    }
  }
});

export const atlasOverviewNodeRectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive()
}).strict();

export const atlasOverviewLayoutNodeIdSchema = z.string().startsWith("atlas:").max(240);

export const atlasOverviewViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().finite().positive()
}).strict();

export const atlasOverviewLayoutPreferenceSchema = z.object({
  schemaVersion: z.literal("atlas-overview-layout.v1"),
  nodeRects: z.record(atlasOverviewLayoutNodeIdSchema, atlasOverviewNodeRectSchema),
  viewport: atlasOverviewViewportSchema,
  collapsedRegionIds: z.array(z.string().min(1).max(120)).max(24),
  focusedNodeId: atlasOverviewLayoutNodeIdSchema.nullable()
}).strict();

export const atlasOverviewLayoutEnvelopeSchema = z.object({
  layoutRevision: z.number().int().nonnegative(),
  preference: atlasOverviewLayoutPreferenceSchema
}).strict();

export const atlasOverviewLayoutOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set_node_rect"), nodeId: atlasOverviewLayoutNodeIdSchema, rect: atlasOverviewNodeRectSchema }).strict(),
  z.object({ kind: z.literal("set_viewport"), viewport: atlasOverviewViewportSchema }).strict(),
  z.object({ kind: z.literal("set_collapsed_regions"), collapsedRegionIds: z.array(z.string().min(1).max(120)).max(24) }).strict(),
  z.object({ kind: z.literal("set_focused_node"), focusedNodeId: atlasOverviewLayoutNodeIdSchema.nullable() }).strict(),
  z.object({ kind: z.literal("reset_layout") }).strict()
]);

export const patchAtlasOverviewLayoutRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedLayoutRevision: z.number().int().nonnegative(),
  operations: z.array(atlasOverviewLayoutOperationSchema).min(1).max(500)
}).strict().superRefine((request, context) => {
  const resetIndex = request.operations.findIndex((operation) => operation.kind === "reset_layout");
  if (resetIndex >= 0 && request.operations.length !== 1) {
    context.addIssue({ code: "custom", path: ["operations", resetIndex], message: "Reset layout must be the only operation in its batch" });
  }
});

export function createDefaultAtlasOverviewLayoutPreference(): AtlasOverviewLayoutPreference {
  return atlasOverviewLayoutPreferenceSchema.parse({
    schemaVersion: "atlas-overview-layout.v1",
    nodeRects: {},
    viewport: { x: 0, y: 0, zoom: 1 },
    collapsedRegionIds: ["history", "explore"],
    focusedNodeId: null
  });
}

export type AtlasOverviewLandmarkKind = z.infer<typeof atlasOverviewLandmarkKindSchema>;
export type AtlasOverviewLandmarkStatus = z.infer<typeof atlasOverviewLandmarkStatusSchema>;
export type AtlasOverviewAction = z.infer<typeof atlasOverviewActionSchema>;
export type AtlasOverviewLandmark = z.infer<typeof atlasOverviewLandmarkSchema>;
export type AtlasOverviewEdge = z.infer<typeof atlasOverviewEdgeSchema>;
export type AtlasOverviewRegion = z.infer<typeof atlasOverviewRegionSchema>;
export type PublicAtlasOverviewProjection = z.infer<typeof publicAtlasOverviewProjectionSchema>;
export type AtlasOverviewNodeRect = z.infer<typeof atlasOverviewNodeRectSchema>;
export type AtlasOverviewViewport = z.infer<typeof atlasOverviewViewportSchema>;
export type AtlasOverviewLayoutPreference = z.infer<typeof atlasOverviewLayoutPreferenceSchema>;
export type AtlasOverviewLayoutEnvelope = z.infer<typeof atlasOverviewLayoutEnvelopeSchema>;
export type AtlasOverviewLayoutOperation = z.infer<typeof atlasOverviewLayoutOperationSchema>;
export type PatchAtlasOverviewLayoutRequest = z.infer<typeof patchAtlasOverviewLayoutRequestSchema>;
