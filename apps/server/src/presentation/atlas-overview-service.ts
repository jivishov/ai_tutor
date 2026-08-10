import type Database from "better-sqlite3";
import { episodePhaseSchema, objectiveContractSchema, type PublicAtlasOverviewProjection } from "@atlas/contracts";
import {
  deriveAtlasOverviewProjection,
  type AtlasOverviewProjectionRecord,
  type AtlasOverviewProjectionRelationship
} from "@atlas/pedagogy";
import { IntakeNotFoundError } from "../intake/intake-service.js";
import { toAtlasInteractiveRecord, type AtlasSimulationArtifactRow } from "../interactive/atlas-interactive-mapper.js";
import { reviewedMediaResolver } from "../resources/reviewed-media-registry.js";
import { normalizeYouTubeUrl } from "../resources/youtube-identity.js";

export class AtlasOverviewService {
  constructor(private readonly sqlite: Database.Database) {}

  get(studyId: string): PublicAtlasOverviewProjection {
    const study = this.requireStudy(studyId);
    if (this.isRetrievalWithheld(studyId)) {
      return deriveAtlasOverviewProjection({
        studyId,
        studyVersion: study.version,
        canonicalEpisodePhase: episodePhaseSchema.parse(study.episode_phase),
        retrievalWithheld: true,
        records: [],
        relationships: [],
        currentCanonicalKey: null
      });
    }

    const records: AtlasOverviewProjectionRecord[] = [];
    const relationships: AtlasOverviewProjectionRelationship[] = [];
    let sequence = 0;

    const sources = this.sqlite.prepare(`SELECT id, revision_number, selected_question, learner_goal, confirmed_at, created_at
      FROM source_revisions WHERE study_id = ? AND confirmed_at IS NOT NULL
      ORDER BY revision_number, created_at, id`).all(studyId) as SourceRow[];
    for (const source of sources) {
      records.push({
        canonicalKey: `source:${source.id}`,
        canonicalEntityId: source.id,
        kind: "source",
        regionId: source.id === sources.at(-1)?.id ? "current-path" : "history",
        title: `Confirmed source · revision ${source.revision_number}`,
        summary: safeText(source.selected_question ?? source.learner_goal ?? "Confirmed learner source"),
        status: "complete",
        sequence: sequence++,
        occurredAt: source.confirmed_at ?? source.created_at
      });
    }

    const objectiveRows = this.sqlite.prepare(`SELECT id, source_revision_id, contract_json, evidence_state, retention_stage, superseded_at, created_at, updated_at
      FROM objectives WHERE study_id = ? ORDER BY created_at, id`).all(studyId) as ObjectiveRow[];
    const objectiveKeys = new Set<string>();
    for (const row of objectiveRows) {
      const parsed = objectiveContractSchema.safeParse(parseJson(row.contract_json));
      if (!parsed.success) continue;
      const objective = parsed.data;
      const key = `objective:${row.id}`;
      objectiveKeys.add(key);
      records.push({
        canonicalKey: key,
        canonicalEntityId: row.id,
        kind: "objective",
        regionId: row.superseded_at ? "history" : "current-path",
        title: objective.studentFriendlyGoal,
        summary: `${objective.role.replaceAll("_", " ")} · ${evidenceLabel(row.evidence_state)} · ${retentionLabel(row.retention_stage)}`,
        status: objectiveStatus(row.evidence_state, row.retention_stage),
        sequence: sequence++,
        occurredAt: row.updated_at ?? row.created_at
      });
      relationships.push({ fromCanonicalKey: `source:${row.source_revision_id}`, toCanonicalKey: key, relationship: "targets" });
      for (const prerequisiteId of objective.prerequisites) {
        relationships.push({ fromCanonicalKey: `objective:${prerequisiteId}`, toCanonicalKey: key, relationship: "prerequisite" });
      }
    }

    const plans = this.sqlite.prepare(`SELECT id, objective_id, current_step_id, status, superseded_at, created_at, updated_at
      FROM instruction_plans WHERE study_id = ? ORDER BY created_at, id`).all(studyId) as InstructionPlanRow[];
    let currentCanonicalKey: string | null = null;
    for (const plan of plans) {
      const steps = this.sqlite.prepare(`SELECT id, sequence, title, purpose, status, created_at, updated_at
        FROM instruction_steps WHERE plan_id = ? ORDER BY sequence, created_at, id`).all(plan.id) as InstructionStepRow[];
      let priorKey: string | null = null;
      for (const step of steps) {
        const isCurrent = !plan.superseded_at && step.id === plan.current_step_id;
        if (step.status !== "complete" && !isCurrent) continue;
        const key = `instruction:${step.id}`;
        records.push({
          canonicalKey: key,
          canonicalEntityId: step.id,
          kind: "instruction",
          regionId: isCurrent ? "current-path" : "history",
          title: safeText(step.title),
          summary: `${safeText(step.purpose)} · ${isCurrent ? "current work" : "completed waypoint"}`,
          status: isCurrent ? "pending" : "complete",
          sequence: sequence++,
          occurredAt: step.updated_at ?? step.created_at
        });
        if (objectiveKeys.has(`objective:${plan.objective_id}`)) {
          relationships.push({ fromCanonicalKey: `objective:${plan.objective_id}`, toCanonicalKey: key, relationship: "supports" });
        }
        if (priorKey) relationships.push({ fromCanonicalKey: priorKey, toCanonicalKey: key, relationship: "continues" });
        priorKey = key;
        if (isCurrent) currentCanonicalKey = key;
      }
    }

    const assessment = this.sqlite.prepare(`SELECT id, objective_id, review_number, status, delayed_retrieval_stage, created_at, updated_at
      FROM assessment_sessions WHERE study_id = ? ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 1`).get(studyId) as AssessmentRow | undefined;
    if (assessment && !["demonstrated_now", "review_failed"].includes(assessment.status)) {
      const key = `assessment:${assessment.id}`;
      records.push({
        canonicalKey: key,
        canonicalEntityId: assessment.id,
        kind: "instruction",
        regionId: "current-path",
        title: assessment.review_number ? "Current delayed retrieval" : "Current evidence checkpoint",
        summary: assessment.review_number ? "Fresh retrieval response remains parent-owned and uncued." : "Fresh evidence work remains parent-owned and sequential.",
        status: "pending",
        sequence: sequence++,
        occurredAt: assessment.updated_at ?? assessment.created_at
      });
      relationships.push({ fromCanonicalKey: `objective:${assessment.objective_id}`, toCanonicalKey: key, relationship: "supports" });
      currentCanonicalKey = key;
    }

    const coachRows = this.sqlite.prepare(`SELECT id, objective_id, owner_entity_id, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, created_at
      FROM coach_exchanges WHERE study_id = ? ORDER BY created_at, exchange_version, id`).all(studyId) as CoachRow[];
    for (const coach of coachRows) {
      const exposures = [coach.strategy_exposed ? "strategy" : null, coach.worked_step_exposed ? "worked step" : null, coach.solution_exposed ? "solution" : null].filter(Boolean);
      const key = `coach:${coach.id}`;
      records.push({
        canonicalKey: key,
        canonicalEntityId: coach.id,
        kind: "coaching",
        regionId: "history",
        title: "Contextual support",
        summary: `${coach.assistance_level.replaceAll("_", " ")} assistance${exposures.length ? ` · ${exposures.join(", ")} exposure recorded` : ""} · not evidence`,
        status: "non_evidentiary",
        sequence: sequence++,
        occurredAt: coach.created_at
      });
      relationships.push({ fromCanonicalKey: `objective:${coach.objective_id}`, toCanonicalKey: key, relationship: "supports" });
    }

    const resourceRows = this.sqlite.prepare(`SELECT id, objective_id, normalized_url, title, source_label, resource_kind, availability, created_at
      FROM resources WHERE study_id = ? ORDER BY created_at, position, id`).all(studyId) as ResourceRow[];
    for (const resource of resourceRows) {
      const key = `resource:${resource.id}`;
      const reviewedMedia = reviewedMediaSummary(resource.normalized_url);
      records.push({
        canonicalKey: key,
        canonicalEntityId: resource.id,
        kind: reviewedMedia ? "media" : "resource",
        regionId: "explore",
        title: safeText(resource.title),
        summary: reviewedMedia ?? `${safeText(resource.source_label)} · ${resource.resource_kind.replaceAll("_", " ")} · ${resource.availability.replaceAll("_", " ")} · optional · not evidence`,
        status: "non_evidentiary",
        sequence: sequence++,
        occurredAt: resource.created_at
      });
      relationships.push({ fromCanonicalKey: `objective:${resource.objective_id}`, toCanonicalKey: key, relationship: "explore" });
    }

    const simulationRows = this.sqlite.prepare(`SELECT id, owner_entity_id, public_content_json, created_at
      FROM generated_artifacts WHERE study_id = ? AND artifact_kind = 'simulation' AND superseded_at IS NULL
      ORDER BY created_at, artifact_version, id`).all(studyId) as AtlasSimulationArtifactRow[];
    for (const simulation of simulationRows) {
      const record = toAtlasInteractiveRecord(simulation, sequence++);
      records.push(record);
      if (simulation.owner_entity_id) relationships.push({ fromCanonicalKey: `instruction:${simulation.owner_entity_id}`, toCanonicalKey: record.canonicalKey, relationship: "explore" });
    }

    const evidenceRows = this.sqlite.prepare(`SELECT id, objective_id, required_facet, task_model, context_family, assistance_level,
      solution_previously_exposed, result, scoring_status, recorded_at
      FROM evidence_records WHERE study_id = ? ORDER BY recorded_at, id`).all(studyId) as EvidenceRow[];
    for (const evidence of evidenceRows) {
      const key = `evidence:${evidence.id}`;
      const independent = evidence.assistance_level === "independent" && !evidence.solution_previously_exposed;
      records.push({
        canonicalKey: key,
        canonicalEntityId: evidence.id,
        kind: "evidence",
        regionId: "history",
        title: `Evidence · ${safeText(evidence.required_facet)}`,
        summary: `${evidence.result.replaceAll("_", " ")} · ${evidence.scoring_status.replaceAll("_", " ")} · ${independent ? "independent" : "practice/assisted"} · ${evidence.task_model.replaceAll("_", " ")}`,
        status: evidenceStatus(evidence.result, evidence.scoring_status),
        sequence: sequence++,
        occurredAt: evidence.recorded_at
      });
      relationships.push({ fromCanonicalKey: key, toCanonicalKey: `objective:${evidence.objective_id}`, relationship: "documents" });
    }

    const reviewRows = this.sqlite.prepare(`SELECT id, objective_id, review_number, stage, due_at, completed_at
      FROM retention_schedule WHERE study_id = ? ORDER BY due_at, review_number, id`).all(studyId) as ReviewRow[];
    for (const review of reviewRows) {
      const key = `review:${review.id}`;
      records.push({
        canonicalKey: key,
        canonicalEntityId: review.id,
        kind: "review",
        regionId: "review",
        title: `Delayed review · window ${review.review_number}`,
        summary: `${retentionLabel(review.stage)} · fresh retrieval only · no permanent-retention claim`,
        status: reviewStatus(review.stage, review.completed_at),
        sequence: sequence++,
        occurredAt: review.completed_at ?? review.due_at
      });
      relationships.push({ fromCanonicalKey: `objective:${review.objective_id}`, toCanonicalKey: key, relationship: "revisits" });
    }

    if (!records.length) {
      records.push({
        canonicalKey: `study:${studyId}`,
        canonicalEntityId: studyId,
        kind: "source",
        regionId: "current-path",
        title: "Study trail",
        summary: "Confirm a source before the long-history Atlas can derive its learning landmarks.",
        status: "pending",
        sequence: 0,
        occurredAt: study.updated_at
      });
      currentCanonicalKey = `study:${studyId}`;
    }

    return deriveAtlasOverviewProjection({
      studyId,
      studyVersion: study.version,
      canonicalEpisodePhase: episodePhaseSchema.parse(study.episode_phase),
      retrievalWithheld: false,
      records: boundRecords(records, currentCanonicalKey),
      relationships,
      currentCanonicalKey
    });
  }

  isRetrievalWithheld(studyId: string): boolean {
    return Boolean(this.sqlite.prepare(`SELECT 1 FROM assessment_sessions
      WHERE study_id = ? AND review_number IS NOT NULL
        AND delayed_retrieval_stage IN ('awaiting_confidence', 'awaiting_response')
        AND status NOT IN ('demonstrated_now', 'review_failed')
      ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 1`).get(studyId));
  }

  private requireStudy(studyId: string): StudyRow {
    const row = this.sqlite.prepare("SELECT id, version, lifecycle, episode_phase, updated_at FROM studies WHERE id = ? AND lifecycle <> 'deleted'").get(studyId) as StudyRow | undefined;
    if (!row) throw new IntakeNotFoundError("study");
    return row;
  }
}

function boundRecords(records: AtlasOverviewProjectionRecord[], currentCanonicalKey: string | null): AtlasOverviewProjectionRecord[] {
  if (records.length <= 500) return records;
  const essential = records.filter((record) => record.regionId === "current-path" || record.canonicalKey === currentCanonicalKey);
  const essentialKeys = new Set(essential.map((record) => record.canonicalKey));
  const remaining = records.filter((record) => !essentialKeys.has(record.canonicalKey)).slice(-(500 - essential.length));
  return [...essential, ...remaining].slice(0, 500);
}

function objectiveStatus(evidenceState: string, retentionStage: string): AtlasOverviewProjectionRecord["status"] {
  if (evidenceState === "needs_revisit" || retentionStage === "review_failed") return "needs_revisit";
  if (retentionStage === "review_due_1" || retentionStage === "review_due_2") return "due";
  if (evidenceState === "demonstrated_now" || retentionStage === "demonstrated_after_delay") return "complete";
  return "pending";
}

function evidenceStatus(result: string, scoringStatus: string): AtlasOverviewProjectionRecord["status"] {
  if (scoringStatus !== "scored" && scoringStatus !== "valid") return "needs_revisit";
  return result === "supported" ? "complete" : result === "partially_supported" ? "pending" : "needs_revisit";
}

function reviewStatus(stage: string, completedAt: string | null): AtlasOverviewProjectionRecord["status"] {
  if (stage === "review_failed") return "needs_revisit";
  if (completedAt) return "complete";
  return stage === "review_due_1" || stage === "review_due_2" ? "due" : "pending";
}

function evidenceLabel(value: string): string {
  return value.replaceAll("_", " ");
}

function retentionLabel(value: string): string {
  const labels: Record<string, string> = {
    demonstrated_now: "Demonstrated now",
    review_due_1: "Review due",
    review_1_demonstrated: "First delayed review demonstrated",
    review_due_2: "Review due",
    demonstrated_after_delay: "Demonstrated after delay",
    review_failed: "Needs revisit",
    not_scheduled: "No delayed review scheduled"
  };
  return labels[value] ?? value.replaceAll("_", " ");
}

function safeText(value: string): string {
  return value.trim().replace(/\s+/g, " ").slice(0, 2_000) || "Untitled learning landmark";
}

function parseJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

function reviewedMediaSummary(normalizedUrl: string): string | null {
  try {
    const review = reviewedMediaResolver.resolveYouTubeReview(normalizeYouTubeUrl(normalizedUrl));
    if (!review) return null;
    return `Reviewed media · captions ${review.captionStatus.replaceAll("_", " ")} · ${review.targetExplanationClassification.replaceAll("_", " ")} · optional · not evidence`;
  } catch {
    return null;
  }
}

type StudyRow = { id: string; version: number; lifecycle: string; episode_phase: string; updated_at: string };
type SourceRow = { id: string; revision_number: number; selected_question: string | null; learner_goal: string | null; confirmed_at: string | null; created_at: string };
type ObjectiveRow = { id: string; source_revision_id: string; contract_json: string; evidence_state: string; retention_stage: string; superseded_at: string | null; created_at: string; updated_at: string };
type InstructionPlanRow = { id: string; objective_id: string; current_step_id: string | null; status: string; superseded_at: string | null; created_at: string; updated_at: string };
type InstructionStepRow = { id: string; sequence: number; title: string; purpose: string; status: string; created_at: string; updated_at: string };
type AssessmentRow = { id: string; objective_id: string; review_number: number | null; status: string; delayed_retrieval_stage: string | null; created_at: string; updated_at: string };
type CoachRow = { id: string; objective_id: string; owner_entity_id: string; assistance_level: string; strategy_exposed: number; worked_step_exposed: number; solution_exposed: number; created_at: string };
type ResourceRow = { id: string; objective_id: string; normalized_url: string; title: string; source_label: string; resource_kind: string; availability: string; created_at: string };
type EvidenceRow = { id: string; objective_id: string; required_facet: string; task_model: string; context_family: string; assistance_level: string; solution_previously_exposed: number; result: string; scoring_status: string; recorded_at: string };
type ReviewRow = { id: string; objective_id: string; review_number: number; stage: string; due_at: string; completed_at: string | null };
