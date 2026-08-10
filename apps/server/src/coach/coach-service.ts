import type Database from "better-sqlite3";
import {
  contextualCoachingRequestSchema,
  contextualCoachingResponseSchema,
  studyCommandSchema,
  type CoachExchange,
  type ContextualCoachingRequest,
  type ContextualCoachingResponse
} from "@atlas/contracts";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { IdempotentCommandBoundary } from "../commands/idempotent-command-boundary.js";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";
import { IntakeConflictError } from "../intake/intake-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderGatewayError } from "../provider/provider-errors.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import { CoachContextBuilder } from "./context-builder.js";
import { CoachExposureLedger, maxAssistance } from "./exposure-ledger.js";
import { coachProviderOutputSchema, privateCoachContextSchema, type CoachProviderOutput } from "./private-contracts.js";
import { toPublicCoachExchange, type PrivateCoachExchangeRow } from "./public-mapper.js";

export class CoachService {
  private readonly commands: IdempotentCommandBoundary;
  private readonly ledger: CoachExposureLedger;
  private readonly contextBuilder: CoachContextBuilder;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault
  ) {
    this.commands = new IdempotentCommandBoundary(sqlite);
    this.ledger = new CoachExposureLedger(ids);
    this.contextBuilder = new CoachContextBuilder(sqlite, this.ledger);
  }

  async request(studyId: string, rawInput: ContextualCoachingRequest, signal = new AbortController().signal): Promise<ContextualCoachingResponse> {
    const input = contextualCoachingRequestSchema.parse(rawInput);
    const duplicate = this.byCommand(studyId, input.commandId);
    if (duplicate) return contextualCoachingResponseSchema.parse({ studyVersion: this.studyVersion(studyId), exchange: duplicate });
    const privateContext = this.contextBuilder.build(studyId, input);
    if (privateContext.objective.id !== input.objectiveId) throw new IntakeConflictError("The coaching objective no longer owns the current node.");
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute<CoachProviderOutput>({
      studyId,
      sourceVersion: input.expectedStudyVersion,
      operationKey: `contextual-coaching:${input.owner.canonicalEntityId}:${input.owner.taskVersion ?? 0}:${input.commandId}:${configuration.catalogRevision}`,
      operationKind: "contextual_coaching",
      effectiveConfig: configuration,
      credentialFingerprint: key ? credentialFingerprint(key) : null,
      confirmationNonce: input.proConfirmationNonce ?? null,
      input: privateContext
    }, signal);
    const output = coachProviderOutputSchema.parse(execution.output);
    if (!preflightCoachOutput(output)) {
      this.coordinator.rejectResult(execution.jobId, "coach_preflight_failed");
      throw new ProviderGatewayError("provider_schema_invalid");
    }
    const exchangeId = this.ids.next();
    const applied = this.coordinator.commit(execution.jobId, input.expectedStudyVersion, () => this.commands.execute(studyCommandSchema.parse({
      commandId: input.commandId,
      studyId,
      expectedStudyVersion: input.expectedStudyVersion,
      kind: "request_contextual_coaching",
      payload: { exchangeId, objectiveId: input.objectiveId, ownerEntityId: input.owner.canonicalEntityId, taskId: input.owner.taskId }
    }), (context) => {
      const currentContext = this.contextBuilder.build(studyId, input);
      if (JSON.stringify(currentContext) !== JSON.stringify(privateContext)) throw new IntakeConflictError("The coaching context changed before the result could be attached.");
      const now = this.clock.now().toISOString();
      const merged = this.ledger.merge(context.sqlite, {
        studyId,
        objectiveId: input.objectiveId,
        owner: input.owner,
        assistanceLevel: maxAssistance(privateContext.assistanceHistory.maximumLevel, output.assistanceLevel),
        exposure: {
          strategyExposed: privateContext.assistanceHistory.exposure.strategyExposed || output.exposure.strategyExposed,
          workedStepExposed: privateContext.assistanceHistory.exposure.workedStepExposed || output.exposure.workedStepExposed,
          solutionExposed: privateContext.assistanceHistory.exposure.solutionExposed || output.exposure.solutionExposed
        },
        now
      });
      const exchangeVersion = Number((context.sqlite.prepare("SELECT COALESCE(MAX(exchange_version), 0) AS version FROM coach_exchanges WHERE study_id = ? AND owner_entity_id = ?").get(studyId, input.owner.canonicalEntityId) as { version: number }).version) + 1;
      const requiresFreshTask = merged.exposure.strategyExposed || merged.exposure.workedStepExposed || merged.exposure.solutionExposed;
      const nextAction = requiresFreshTask && input.owner.taskId ? "fresh_task" : output.suggestedNextAction;
      context.sqlite.prepare(`INSERT INTO coach_exchanges (id, study_id, objective_id, owner_entity_id, visible_node_id, owner_kind, task_id, task_version, source_study_version, provider_job_id, schema_version, exchange_version, command_id, learner_question, focused_answer, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, suggested_next_action, private_context_json, provider_output_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'coach-exchange.v1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(exchangeId, studyId, input.objectiveId, input.owner.canonicalEntityId, input.owner.visibleNodeId, input.owner.kind, input.owner.taskId, input.owner.taskVersion, input.expectedStudyVersion, execution.jobId, exchangeVersion, input.commandId, input.learnerQuestion, output.focusedAnswer, merged.assistanceLevel, Number(merged.exposure.strategyExposed), Number(merged.exposure.workedStepExposed), Number(merged.exposure.solutionExposed), nextAction, JSON.stringify(privateCoachContextSchema.parse(privateContext)), JSON.stringify(coachProviderOutputSchema.parse(output)), now);
      return { event: { eventId: 1, studyId, studyVersion: context.nextVersion, kind: "coach_exchange_added", payload: { exchangeId, objectiveId: input.objectiveId, ownerEntityId: input.owner.canonicalEntityId, assistanceLevel: merged.assistanceLevel, freshTaskRequired: requiresFreshTask && input.owner.taskId !== null }, occurredAt: now } };
    }));
    const exchange = this.require(exchangeId);
    return contextualCoachingResponseSchema.parse({ studyVersion: applied.event.studyVersion, exchange });
  }

  listPublic(studyId: string): CoachExchange[] {
    return (this.sqlite.prepare("SELECT * FROM coach_exchanges WHERE study_id = ? ORDER BY created_at, exchange_version, id").all(studyId) as PrivateCoachExchangeRow[]).map(toPublicCoachExchange);
  }

  private require(id: string): CoachExchange {
    const row = this.sqlite.prepare("SELECT * FROM coach_exchanges WHERE id = ?").get(id) as PrivateCoachExchangeRow | undefined;
    if (!row) throw new IntakeConflictError("The coaching exchange was not committed.");
    return toPublicCoachExchange(row);
  }

  private byCommand(studyId: string, commandId: string): CoachExchange | null {
    const row = this.sqlite.prepare("SELECT * FROM coach_exchanges WHERE command_id = ? AND study_id = ?").get(commandId, studyId) as PrivateCoachExchangeRow | undefined;
    return row ? toPublicCoachExchange(row) : null;
  }

  private studyVersion(studyId: string): number {
    return Number((this.sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId) as { version: number } | undefined)?.version ?? 0);
  }
}

function preflightCoachOutput(output: CoachProviderOutput): boolean {
  const normalized = output.focusedAnswer.toLowerCase();
  if (/\b(you have|you've)\s+(mastered|demonstrated)\b/.test(normalized)) return false;
  if (/\b(permanent mastery|100% mastery|objective state|retention state)\b/.test(normalized)) return false;
  return output.focusedAnswer.length > 0 && output.focusedAnswer.length <= 8_000;
}
