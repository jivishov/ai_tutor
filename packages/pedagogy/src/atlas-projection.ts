import {
  atlasOverviewRetrievalRedaction,
  publicAtlasOverviewProjectionSchema,
  type AtlasOverviewEdge,
  type AtlasOverviewLandmark,
  type AtlasOverviewLandmarkKind,
  type AtlasOverviewLandmarkStatus,
  type PublicAtlasOverviewProjection,
  type PublicStudySnapshot
} from "@atlas/contracts";

export type DerivedAtlasProjection = {
  studyVersion: number;
  nodes: Array<{ id: string; kind: "source" | "objective" | "evidence"; label: string; status: string }>;
  edges: Array<{ id: string; from: string; to: string; relationship: "targets" | "prerequisite" | "supports" }>;
};

export function deriveAtlasProjection(snapshot: PublicStudySnapshot): DerivedAtlasProjection {
  const nodes: DerivedAtlasProjection["nodes"] = [];
  const edges: DerivedAtlasProjection["edges"] = [];
  const sourceId = `source:${snapshot.id}`;

  if (snapshot.confirmedQuestion) nodes.push({ id: sourceId, kind: "source", label: snapshot.confirmedQuestion, status: "confirmed" });
  for (const objective of snapshot.objectives) {
    nodes.push({ id: objective.contract.id, kind: "objective", label: objective.contract.studentFriendlyGoal, status: objective.evidenceState });
    if (snapshot.confirmedQuestion) edges.push({ id: `${sourceId}:${objective.contract.id}`, from: sourceId, to: objective.contract.id, relationship: "targets" });
    for (const prerequisiteId of objective.contract.prerequisites) {
      edges.push({ id: `${prerequisiteId}:${objective.contract.id}`, from: prerequisiteId, to: objective.contract.id, relationship: "prerequisite" });
    }
  }
  for (const evidence of snapshot.evidence) {
    nodes.push({ id: evidence.id, kind: "evidence", label: evidence.requiredFacet, status: evidence.result });
    edges.push({ id: `${evidence.id}:${evidence.objectiveId}`, from: evidence.id, to: evidence.objectiveId, relationship: "supports" });
  }

  return { studyVersion: snapshot.version, nodes, edges };
}

export type AtlasOverviewProjectionRecord = {
  canonicalKey: string;
  canonicalEntityId: string;
  kind: Exclude<AtlasOverviewLandmarkKind, "retrieval">;
  regionId: "current-path" | "history" | "explore" | "review";
  title: string;
  summary: string;
  status: Exclude<AtlasOverviewLandmarkStatus, "active" | "redacted">;
  sequence: number;
  occurredAt: string | null;
};

export type AtlasOverviewProjectionRelationship = {
  fromCanonicalKey: string;
  toCanonicalKey: string;
  relationship: AtlasOverviewEdge["relationship"];
};

export type AtlasOverviewProjectionInput = {
  studyId: string;
  studyVersion: number;
  canonicalEpisodePhase: PublicAtlasOverviewProjection["canonicalEpisodePhase"];
  retrievalWithheld: boolean;
  records: AtlasOverviewProjectionRecord[];
  relationships: AtlasOverviewProjectionRelationship[];
  currentCanonicalKey: string | null;
};

const regionMetadata = {
  "current-path": {
    title: "Current learning trail",
    purpose: "The confirmed source, objectives, and the landmark that owns current work.",
    collapsedByDefault: false
  },
  history: {
    title: "Completed field history",
    purpose: "Earlier instruction, coaching context, and evidence records retained as navigable history.",
    collapsedByDefault: true
  },
  explore: {
    title: "Explore",
    purpose: "Optional resources and interactives. Opening them never creates learning evidence.",
    collapsedByDefault: true
  },
  review: {
    title: "Review trail",
    purpose: "Due and completed delayed-retrieval landmarks without permanent-retention claims.",
    collapsedByDefault: false
  }
} as const;

const regionOrder = ["current-path", "history", "review", "explore"] as const;
const kindOrder: Record<Exclude<AtlasOverviewLandmarkKind, "retrieval">, number> = {
  source: 0,
  objective: 1,
  instruction: 2,
  coaching: 3,
  resource: 4,
  media: 5,
  interactive: 6,
  evidence: 7,
  review: 8
};

export function deriveAtlasOverviewProjection(input: AtlasOverviewProjectionInput): PublicAtlasOverviewProjection {
  if (input.retrievalWithheld) return redactedProjection(input);
  if (!input.records.length) throw new Error("Atlas Overview requires at least one canonical public record");

  const sorted = [...input.records].sort(compareRecords);
  const currentCanonicalKey = input.currentCanonicalKey && sorted.some((record) => record.canonicalKey === input.currentCanonicalKey)
    ? input.currentCanonicalKey
    : sorted.at(-1)!.canonicalKey;
  const idByCanonicalKey = new Map(sorted.map((record) => [record.canonicalKey, landmarkId(record)]));
  const landmarks: AtlasOverviewLandmark[] = sorted.map((record, index) => ({
    id: idByCanonicalKey.get(record.canonicalKey)!,
    canonicalEntityId: record.canonicalEntityId,
    kind: record.kind,
    regionId: record.regionId,
    title: record.title,
    summary: record.summary,
    status: record.canonicalKey === currentCanonicalKey ? "active" : record.status,
    sequence: index,
    occurredAt: record.occurredAt,
    interactionEvidenceEligible: false,
    actions: record.canonicalKey === currentCanonicalKey
      ? [{ kind: "return_to_current", regionId: null }]
      : record.kind === "objective"
        ? [{ kind: "open_outline", regionId: null }]
        : []
  }));
  const regions = regionOrder.flatMap((id) => {
    const landmarkIds = landmarks.filter((landmark) => landmark.regionId === id).map((landmark) => landmark.id);
    if (!landmarkIds.length) return [];
    return [{ id, ...regionMetadata[id], landmarkIds }];
  });
  const edges = input.relationships.flatMap((relationship): AtlasOverviewEdge[] => {
    const from = idByCanonicalKey.get(relationship.fromCanonicalKey);
    const to = idByCanonicalKey.get(relationship.toCanonicalKey);
    if (!from || !to || from === to) return [];
    return [{ id: edgeId(from, to, relationship.relationship), from, to, relationship: relationship.relationship }];
  }).sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to) || left.relationship.localeCompare(right.relationship) || left.id.localeCompare(right.id));

  return publicAtlasOverviewProjectionSchema.parse({
    schemaVersion: "atlas-overview.v1",
    studyId: input.studyId,
    studyVersion: input.studyVersion,
    canonicalEpisodePhase: input.canonicalEpisodePhase,
    retrieval: { state: "available" },
    regions,
    landmarks,
    edges,
    currentLandmarkId: idByCanonicalKey.get(currentCanonicalKey)!,
    actions: [
      { kind: "return_to_current", regionId: null },
      { kind: "open_guided", regionId: null },
      { kind: "open_outline", regionId: null },
      { kind: "open_flow", regionId: null },
      { kind: "fit_current", regionId: null },
      { kind: "home", regionId: null }
    ]
  });
}

function redactedProjection(input: AtlasOverviewProjectionInput): PublicAtlasOverviewProjection {
  const markerId = atlasOverviewRetrievalRedaction.markerId;
  return publicAtlasOverviewProjectionSchema.parse({
    schemaVersion: "atlas-overview.v1",
    studyId: input.studyId,
    studyVersion: input.studyVersion,
    canonicalEpisodePhase: input.canonicalEpisodePhase,
    retrieval: {
      state: "withheld_for_retrieval",
      explanation: atlasOverviewRetrievalRedaction.explanation
    },
    regions: [{
      id: atlasOverviewRetrievalRedaction.regionId,
      title: atlasOverviewRetrievalRedaction.regionTitle,
      purpose: atlasOverviewRetrievalRedaction.regionPurpose,
      landmarkIds: [markerId],
      collapsedByDefault: false
    }],
    landmarks: [{
      id: markerId,
      canonicalEntityId: null,
      kind: "retrieval",
      regionId: atlasOverviewRetrievalRedaction.regionId,
      title: atlasOverviewRetrievalRedaction.title,
      summary: atlasOverviewRetrievalRedaction.summary,
      status: "redacted",
      sequence: 0,
      occurredAt: null,
      interactionEvidenceEligible: false,
      actions: [{ kind: "return_to_current", regionId: null }]
    }],
    edges: [],
    currentLandmarkId: markerId,
    actions: [{ kind: "return_to_current", regionId: null }]
  });
}

function compareRecords(left: AtlasOverviewProjectionRecord, right: AtlasOverviewProjectionRecord): number {
  const leftTime = left.occurredAt ?? "";
  const rightTime = right.occurredAt ?? "";
  return leftTime.localeCompare(rightTime)
    || left.sequence - right.sequence
    || kindOrder[left.kind] - kindOrder[right.kind]
    || left.canonicalKey.localeCompare(right.canonicalKey);
}

function landmarkId(record: AtlasOverviewProjectionRecord): string {
  return `atlas:${record.kind}:${record.canonicalEntityId}`;
}

function edgeId(from: string, to: string, relationship: AtlasOverviewEdge["relationship"]): string {
  return `atlas-edge:${relationship}:${from}:${to}`;
}
