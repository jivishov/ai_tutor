import type Database from "better-sqlite3";
import { objectiveContractSchema, publicInstructionTaskSchema, type AssistanceLevel, type CoachOwner, type ContextualCoachingRequest } from "@atlas/contracts";
import { StaleStudyVersionError } from "../domain/repository.js";
import { IntakeConflictError, IntakeNotFoundError } from "../intake/intake-service.js";
import { CoachExposureLedger, maxAssistance } from "./exposure-ledger.js";
import { privateCoachContextSchema, type PrivateCoachContext } from "./private-contracts.js";

export class CoachContextBuilder {
  constructor(private readonly sqlite: Database.Database, private readonly ledger: CoachExposureLedger) {}

  build(studyId: string, request: ContextualCoachingRequest): PrivateCoachContext {
    const study = this.sqlite.prepare("SELECT version FROM studies WHERE id = ? AND lifecycle = 'active'").get(studyId) as { version: number } | undefined;
    if (!study) throw new IntakeNotFoundError("study");
    if (study.version !== request.expectedStudyVersion) throw new StaleStudyVersionError(request.expectedStudyVersion, study.version);
    const objectiveRow = this.sqlite.prepare("SELECT contract_json FROM objectives WHERE id = ? AND study_id = ? AND superseded_at IS NULL").get(request.objectiveId, studyId) as { contract_json: string } | undefined;
    if (!objectiveRow) throw new IntakeNotFoundError("objective");
    const objective = objectiveContractSchema.parse(JSON.parse(objectiveRow.contract_json));
    const visible = this.resolveVisibleNode(studyId, request.owner);
    assertOwner(request.owner, visible.owner);
    if (visible.objectiveId !== objective.id) throw new IntakeConflictError("The coaching objective no longer owns the current visible node.");
    const prior = this.ledger.get(this.sqlite, studyId, visible.owner);
    return privateCoachContextSchema.parse({
      objective: {
        id: objective.id,
        learnerFacingGoal: objective.studentFriendlyGoal,
        discipline: objective.discipline,
        courseLevel: objective.courseLevel,
        knowledgeType: objective.knowledgeType
      },
      node: {
        owner: visible.owner,
        title: visible.title,
        purpose: visible.purpose,
        alreadyVisibleContent: visible.alreadyVisibleContent,
        currentSubmittedResponse: visible.currentSubmittedResponse
      },
      learnerQuestion: request.learnerQuestion,
      assistanceHistory: {
        maximumLevel: maxAssistance(visible.assistanceLevel, prior.assistanceLevel),
        exposure: {
          strategyExposed: prior.exposure.strategyExposed || ["strategy_hint", "worked_step", "solution_exposed"].includes(visible.assistanceLevel),
          workedStepExposed: prior.exposure.workedStepExposed || ["worked_step", "solution_exposed"].includes(visible.assistanceLevel),
          solutionExposed: prior.exposure.solutionExposed || visible.solutionExposed
        }
      }
    });
  }

  private resolveVisibleNode(studyId: string, owner: CoachOwner): VisibleCoachNode {
    if (owner.kind === "instruction_step") return this.instructionNode(studyId, owner.canonicalEntityId);
    if (owner.kind === "assessment_item") return this.assessmentNode(studyId, owner.canonicalEntityId);
    if (owner.kind === "remediation") return this.remediationNode(studyId, owner.canonicalEntityId);
    if (owner.kind === "diagnostic") return this.diagnosticNode(studyId, owner.canonicalEntityId);
    return this.decisionNode(studyId, owner.canonicalEntityId);
  }

  private instructionNode(studyId: string, entityId: string): VisibleCoachNode {
    const row = this.sqlite.prepare(`SELECT istep.*, ip.objective_id, ip.current_step_id, ip.status AS plan_status
      FROM instruction_steps istep JOIN instruction_plans ip ON ip.id = istep.plan_id
      WHERE istep.id = ? AND ip.study_id = ? AND ip.superseded_at IS NULL`).get(entityId, studyId) as InstructionRow | undefined;
    if (!row || row.plan_status !== "active" || row.current_step_id !== row.id || row.status !== "ready") throw new IntakeConflictError("Coaching is available only on the current visible node.");
    const task = row.task_json ? publicInstructionTaskSchema.parse(JSON.parse(row.task_json)) : null;
    const taskVersion = task ? row.attempt_count + 1 : null;
    return {
      owner: { visibleNodeId: `instruction:${row.id}`, canonicalEntityId: row.id, kind: "instruction_step", taskId: task ? row.id : null, taskVersion },
      objectiveId: row.objective_id,
      title: row.title,
      purpose: row.purpose,
      alreadyVisibleContent: [...visibleInstructionBlocks(row.public_content_json), ...(task ? [task.prompt] : [])],
      currentSubmittedResponse: task ? latestResponse(this.sqlite, studyId, row.id) : null,
      assistanceLevel: row.max_assistance_level,
      solutionExposed: Boolean(row.solution_exposed)
    };
  }

  private assessmentNode(studyId: string, entityId: string): VisibleCoachNode {
    const row = this.sqlite.prepare(`SELECT ai.*, s.study_id, s.objective_id AS session_objective_id, s.current_item_id, s.status AS session_status, s.review_number, s.delayed_retrieval_stage
      FROM assessment_items ai JOIN assessment_sessions s ON s.id = ai.session_id
      WHERE ai.id = ? AND s.study_id = ? AND s.id = (${currentAssessmentSessionSql("s.study_id")})`).get(entityId, studyId) as AssessmentRow | undefined;
    if (!row || row.current_item_id !== row.id || row.session_status !== "active" || !["ready", "needs_revision"].includes(row.status)) throw new IntakeConflictError("Coaching is available only on the current visible node.");
    if (row.review_number !== null && ["awaiting_confidence", "awaiting_response"].includes(row.delayed_retrieval_stage ?? "")) throw new IntakeConflictError("Coaching is withheld until the uncued delayed-review response is submitted.");
    return {
      owner: { visibleNodeId: `${row.review_number ? "retrieval" : "checkpoint"}:${row.id}`, canonicalEntityId: row.id, kind: "assessment_item", taskId: row.id, taskVersion: row.attempt_count + 1 },
      objectiveId: row.session_objective_id,
      title: row.representation,
      purpose: row.review_number ? "Retrieve before seeing earlier instructional context." : "Produce fresh evidence for one unresolved facet.",
      alreadyVisibleContent: [row.prompt, row.accessible_alternative],
      currentSubmittedResponse: latestResponse(this.sqlite, studyId, row.id),
      assistanceLevel: row.assistance_level,
      solutionExposed: Boolean(row.coach_solution_exposed)
    };
  }

  private remediationNode(studyId: string, entityId: string): VisibleCoachNode {
    const row = this.sqlite.prepare(`SELECT rp.*, s.study_id, s.objective_id, s.status AS session_status
      FROM remediation_plans rp JOIN assessment_sessions s ON s.id = rp.session_id
      WHERE rp.id = ? AND s.study_id = ? AND s.id = (${currentAssessmentSessionSql("s.study_id")})`).get(entityId, studyId) as RemediationRow | undefined;
    if (!row || row.session_status !== "remediating" || row.status !== "ready") throw new IntakeConflictError("Coaching is available only on the current visible node.");
    return {
      owner: { visibleNodeId: `remediation:${row.id}`, canonicalEntityId: row.id, kind: "remediation", taskId: row.id, taskVersion: row.cycle_number },
      objectiveId: row.objective_id,
      title: row.representation,
      purpose: row.rationale,
      alreadyVisibleContent: [row.instruction, row.fresh_task_prompt],
      currentSubmittedResponse: row.response,
      assistanceLevel: row.assistance_level,
      solutionExposed: Boolean(row.solution_exposed)
    };
  }

  private diagnosticNode(studyId: string, entityId: string): VisibleCoachNode {
    const row = this.sqlite.prepare(`SELECT ds.id, ds.target_objective_id, ds.status, ds.why_this_path, dp.id AS probe_id, dp.sequence, dp.prompt, dp.response
      FROM diagnostic_sessions ds JOIN diagnostic_probes dp ON dp.diagnostic_id = ds.id JOIN source_revisions sr ON sr.id = ds.source_revision_id
      WHERE ds.id = ? AND ds.study_id = ? AND sr.superseded_at IS NULL
        AND sr.id = (SELECT id FROM source_revisions WHERE study_id = ds.study_id AND superseded_at IS NULL ORDER BY revision_number DESC LIMIT 1)
        AND dp.answered_at IS NULL ORDER BY dp.sequence DESC LIMIT 1`).get(entityId, studyId) as DiagnosticRow | undefined;
    if (!row || row.status !== "awaiting_response") throw new IntakeConflictError("Coaching is available only on the current visible node.");
    return {
      owner: { visibleNodeId: `elicitation:${row.id}`, canonicalEntityId: row.id, kind: "diagnostic", taskId: row.probe_id, taskVersion: row.sequence },
      objectiveId: row.target_objective_id,
      title: "Find the useful starting point",
      purpose: row.why_this_path,
      alreadyVisibleContent: [row.prompt],
      currentSubmittedResponse: row.response,
      assistanceLevel: "independent",
      solutionExposed: false
    };
  }

  private decisionNode(studyId: string, entityId: string): VisibleCoachNode {
    const plan = this.sqlite.prepare(`SELECT id, objective_id FROM instruction_plans ip
      WHERE id = ? AND study_id = ? AND status = 'complete' AND superseded_at IS NULL
        AND id = (SELECT id FROM instruction_plans WHERE study_id = ip.study_id AND superseded_at IS NULL ORDER BY updated_at DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM assessment_sessions current_assessment
          JOIN instruction_plans current_plan ON current_plan.id = current_assessment.instruction_plan_id
          JOIN objectives current_objective ON current_objective.id = current_assessment.objective_id
          JOIN source_revisions current_source ON current_source.id = current_plan.source_revision_id
          WHERE current_assessment.study_id = ip.study_id AND current_assessment.status <> 'prerequisite_reset'
            AND current_plan.superseded_at IS NULL AND current_objective.superseded_at IS NULL AND current_source.superseded_at IS NULL)`)
      .get(entityId, studyId) as { id: string; objective_id: string } | undefined;
    if (plan) return {
      owner: { visibleNodeId: `plan:${plan.id}:complete`, canonicalEntityId: plan.id, kind: "decision", taskId: null, taskVersion: null },
      objectiveId: plan.objective_id,
      title: "Ready for an evidence checkpoint",
      purpose: "Open a fresh evidence checkpoint without turning practice into a status claim.",
      alreadyVisibleContent: ["Instruction is complete. The next checkpoint uses fresh tasks from unresolved evidence facets."],
      currentSubmittedResponse: null,
      assistanceLevel: "independent",
      solutionExposed: false
    };
    const assessment = this.sqlite.prepare(`SELECT id, objective_id, status FROM assessment_sessions s
      WHERE id = ? AND study_id = ? AND current_item_id IS NULL AND status IN ('demonstrated_now', 'review_failed')
        AND id = (${currentAssessmentSessionSql("s.study_id")})`).get(entityId, studyId) as { id: string; objective_id: string; status: string } | undefined;
    if (!assessment) throw new IntakeConflictError("Coaching is available only on the current visible node.");
    return {
      owner: { visibleNodeId: `assessment:${assessment.id}:decision`, canonicalEntityId: assessment.id, kind: "decision", taskId: null, taskVersion: null },
      objectiveId: assessment.objective_id,
      title: assessment.status === "review_failed" ? "Needs revisit" : "Evidence decision",
      purpose: "Explain the visible evidence status without changing it.",
      alreadyVisibleContent: [assessment.status.replaceAll("_", " ")],
      currentSubmittedResponse: null,
      assistanceLevel: "independent",
      solutionExposed: false
    };
  }
}

type VisibleCoachNode = {
  owner: CoachOwner;
  objectiveId: string;
  title: string;
  purpose: string;
  alreadyVisibleContent: string[];
  currentSubmittedResponse: string | null;
  assistanceLevel: AssistanceLevel;
  solutionExposed: boolean;
};

function assertOwner(requested: CoachOwner, actual: CoachOwner): void {
  if (requested.visibleNodeId !== actual.visibleNodeId || requested.canonicalEntityId !== actual.canonicalEntityId || requested.kind !== actual.kind || requested.taskId !== actual.taskId || requested.taskVersion !== actual.taskVersion) {
    throw new IntakeConflictError("The coaching target changed. Refresh the current node before asking again.");
  }
}

function latestResponse(sqlite: Database.Database, studyId: string, taskId: string): string | null {
  return (sqlite.prepare("SELECT response FROM attempts WHERE study_id = ? AND task_id = ? ORDER BY submitted_at DESC LIMIT 1").get(studyId, taskId) as { response: string } | undefined)?.response ?? null;
}

function visibleInstructionBlocks(json: string): string[] {
  const blocks = JSON.parse(json) as Array<Record<string, unknown>>;
  return blocks.flatMap((block) => {
    if (block.kind === "paragraph" && typeof block.text === "string") return [block.text];
    if (block.kind === "list" && Array.isArray(block.items)) return block.items.filter((item): item is string => typeof item === "string");
    if (block.kind === "math") return [block.expression, block.spokenLabel].filter((item): item is string => typeof item === "string");
    if (block.kind === "analogy") return [block.title, block.familiarSituation, block.conceptConnection, block.boundary].filter((item): item is string => typeof item === "string");
    if (block.kind === "diagram") {
      const items = Array.isArray(block.items) ? block.items.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const record = item as Record<string, unknown>;
        return [record.label, record.detail].filter((value): value is string => typeof value === "string");
      }) : [];
      return [block.title, ...items, block.caption, block.textAlternative].filter((item): item is string => typeof item === "string");
    }
    return [block.title, block.description, block.textAlternative].filter((item): item is string => typeof item === "string");
  }).slice(0, 20);
}

type InstructionRow = { id: string; objective_id: string; current_step_id: string; plan_status: string; status: string; title: string; purpose: string; public_content_json: string; task_json: string | null; attempt_count: number; max_assistance_level: AssistanceLevel; solution_exposed: number };
type AssessmentRow = { id: string; status: string; session_objective_id: string; current_item_id: string | null; session_status: string; review_number: number | null; delayed_retrieval_stage: string | null; prompt: string; accessible_alternative: string; representation: string; assistance_level: AssistanceLevel; coach_solution_exposed: number; attempt_count: number };
type RemediationRow = { id: string; objective_id: string; session_status: string; status: string; cycle_number: number; representation: string; rationale: string; instruction: string; fresh_task_prompt: string; response: string | null; assistance_level: AssistanceLevel; solution_exposed: number };
type DiagnosticRow = { id: string; target_objective_id: string; status: string; why_this_path: string; probe_id: string; sequence: number; prompt: string; response: string | null };

function currentAssessmentSessionSql(studyIdExpression: string): string {
  return `SELECT current_session.id FROM assessment_sessions current_session
    JOIN instruction_plans current_plan ON current_plan.id = current_session.instruction_plan_id
    JOIN objectives current_objective ON current_objective.id = current_session.objective_id
    JOIN source_revisions current_source ON current_source.id = current_plan.source_revision_id
    WHERE current_session.study_id = ${studyIdExpression} AND current_session.status <> 'prerequisite_reset'
      AND current_plan.superseded_at IS NULL AND current_objective.superseded_at IS NULL AND current_source.superseded_at IS NULL
    ORDER BY current_session.updated_at DESC LIMIT 1`;
}
