import { coachExchangeSchema, type CoachExchange } from "@atlas/contracts";

export type PrivateCoachExchangeRow = {
  id: string;
  study_id: string;
  objective_id: string;
  owner_entity_id: string;
  visible_node_id: string;
  owner_kind: CoachExchange["owner"]["kind"];
  task_id: string | null;
  task_version: number | null;
  source_study_version: number;
  provider_job_id: string;
  schema_version: string;
  exchange_version: number;
  learner_question: string;
  focused_answer: string;
  assistance_level: CoachExchange["assistanceLevel"];
  strategy_exposed: number;
  worked_step_exposed: number;
  solution_exposed: number;
  suggested_next_action: CoachExchange["suggestedNextAction"];
  created_at: string;
};

export function toPublicCoachExchange(row: PrivateCoachExchangeRow): CoachExchange {
  return coachExchangeSchema.parse({
    schemaVersion: row.schema_version,
    id: row.id,
    exchangeVersion: row.exchange_version,
    studyId: row.study_id,
    objectiveId: row.objective_id,
    owner: {
      visibleNodeId: row.visible_node_id,
      canonicalEntityId: row.owner_entity_id,
      kind: row.owner_kind,
      taskId: row.task_id,
      taskVersion: row.task_version
    },
    sourceStudyVersion: row.source_study_version,
    providerJobId: row.provider_job_id,
    learnerQuestion: row.learner_question,
    focusedAnswer: row.focused_answer,
    assistanceLevel: row.assistance_level,
    exposure: {
      strategyExposed: Boolean(row.strategy_exposed),
      workedStepExposed: Boolean(row.worked_step_exposed),
      solutionExposed: Boolean(row.solution_exposed)
    },
    suggestedNextAction: row.suggested_next_action,
    evidenceEligible: false,
    createdAt: row.created_at
  });
}
