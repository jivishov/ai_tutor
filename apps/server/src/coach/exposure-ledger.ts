import type Database from "better-sqlite3";
import { coachExposureSchema, type AssistanceLevel, type CoachExposure, type CoachOwner } from "@atlas/contracts";
import type { IdGenerator } from "../infrastructure/ports.js";

const levels = ["independent", "prompt_only", "strategy_hint", "worked_step", "solution_exposed"] as const;

export type ExposureLedgerState = { assistanceLevel: AssistanceLevel; exposure: CoachExposure };

export class CoachExposureLedger {
  constructor(private readonly ids: IdGenerator) {}

  get(sqlite: Database.Database, studyId: string, owner: CoachOwner): ExposureLedgerState {
    const row = sqlite.prepare("SELECT assistance_level, strategy_exposed, worked_step_exposed, solution_exposed FROM coach_exposure_ledger WHERE study_id = ? AND scope_key = ?")
      .get(studyId, scopeKey(owner)) as { assistance_level: AssistanceLevel; strategy_exposed: number; worked_step_exposed: number; solution_exposed: number } | undefined;
    return row ? {
      assistanceLevel: row.assistance_level,
      exposure: coachExposureSchema.parse({ strategyExposed: Boolean(row.strategy_exposed), workedStepExposed: Boolean(row.worked_step_exposed), solutionExposed: Boolean(row.solution_exposed) })
    } : { assistanceLevel: "independent", exposure: { strategyExposed: false, workedStepExposed: false, solutionExposed: false } };
  }

  merge(sqlite: Database.Database, input: { studyId: string; objectiveId: string; owner: CoachOwner; assistanceLevel: AssistanceLevel; exposure: CoachExposure; now: string }): ExposureLedgerState {
    const prior = this.get(sqlite, input.studyId, input.owner);
    const merged = {
      assistanceLevel: maxAssistance(prior.assistanceLevel, input.assistanceLevel),
      exposure: {
        strategyExposed: prior.exposure.strategyExposed || input.exposure.strategyExposed,
        workedStepExposed: prior.exposure.workedStepExposed || input.exposure.workedStepExposed,
        solutionExposed: prior.exposure.solutionExposed || input.exposure.solutionExposed
      }
    } satisfies ExposureLedgerState;
    sqlite.prepare(`INSERT INTO coach_exposure_ledger (id, study_id, objective_id, scope_key, owner_entity_id, task_id, task_version, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(study_id, scope_key) DO UPDATE SET assistance_level = excluded.assistance_level, strategy_exposed = excluded.strategy_exposed, worked_step_exposed = excluded.worked_step_exposed, solution_exposed = excluded.solution_exposed, updated_at = excluded.updated_at`)
      .run(this.ids.next(), input.studyId, input.objectiveId, scopeKey(input.owner), input.owner.canonicalEntityId, input.owner.taskId, input.owner.taskVersion, merged.assistanceLevel, Number(merged.exposure.strategyExposed), Number(merged.exposure.workedStepExposed), Number(merged.exposure.solutionExposed), input.now);
    contaminateCanonicalTask(sqlite, input.studyId, input.owner, merged, input.now);
    return merged;
  }
}

export function maxAssistance(left: AssistanceLevel, right: AssistanceLevel): AssistanceLevel {
  return levels[Math.max(levels.indexOf(left), levels.indexOf(right))]!;
}

function scopeKey(owner: CoachOwner): string {
  return owner.taskId ? `task:${owner.taskId}:v${owner.taskVersion}` : `owner:${owner.canonicalEntityId}`;
}

function contaminateCanonicalTask(sqlite: Database.Database, studyId: string, owner: CoachOwner, merged: ExposureLedgerState, now: string): void {
  if (!owner.taskId) return;
  if (owner.kind === "instruction_step") {
    sqlite.prepare("UPDATE instruction_steps SET assistance_level = ?, max_assistance_level = ?, solution_exposed = solution_exposed OR ?, updated_at = ? WHERE id = ?")
      .run(merged.assistanceLevel, merged.assistanceLevel, Number(merged.exposure.solutionExposed), now, owner.taskId);
  }
  if (owner.kind === "assessment_item") {
    sqlite.prepare("UPDATE assessment_items SET assistance_level = ?, coach_solution_exposed = coach_solution_exposed OR ? WHERE id = ?")
      .run(merged.assistanceLevel, Number(merged.exposure.solutionExposed), owner.taskId);
  }
  if (owner.kind === "remediation") {
    sqlite.prepare("UPDATE remediation_plans SET assistance_level = ?, solution_exposed = solution_exposed OR ?, updated_at = ? WHERE id = ?")
      .run(merged.assistanceLevel, Number(merged.exposure.solutionExposed), now, owner.taskId);
  }
  sqlite.prepare("UPDATE attempts SET assistance_level = ?, solution_previously_exposed = solution_previously_exposed OR ? WHERE study_id = ? AND task_id = ?")
    .run(merged.assistanceLevel, Number(merged.exposure.solutionExposed), studyId, owner.taskId);
  sqlite.prepare("UPDATE evidence_records SET assistance_level = ?, solution_previously_exposed = solution_previously_exposed OR ? WHERE study_id = ? AND attempt_id IN (SELECT id FROM attempts WHERE study_id = ? AND task_id = ?)")
    .run(merged.assistanceLevel, Number(merged.exposure.solutionExposed), studyId, studyId, owner.taskId);
}
