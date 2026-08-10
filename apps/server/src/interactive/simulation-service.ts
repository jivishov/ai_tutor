import type Database from "better-sqlite3";
import {
  objectiveContractSchema,
  publicInstructionTaskSchema,
  publicSimulationActivitySchema,
  simulationFallbackSchema,
  type ObjectiveContract,
  type PublicSimulationActivity,
  type SimulationGenerationRequest,
  type SimulationSpec
} from "@atlas/contracts";
import { validateSimulationSpec } from "@atlas/interactive-runtime";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";
import type { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import type { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { LearningArtifactStore } from "../instruction/artifact-store.js";
import { IntakeConflictError, IntakeNotFoundError } from "../intake/intake-service.js";
import { ProviderGatewayError } from "../provider/provider-errors.js";
import type { SimulationGenerationOperationInput } from "./private-contracts.js";

type CurrentStepRow = {
  id: string;
  plan_id: string;
  study_id: string;
  objective_id: string;
  current_step_id: string | null;
  route: SimulationGenerationOperationInput["route"];
  kind: SimulationGenerationOperationInput["stepKind"];
  title: string;
  purpose: string;
  task_json: string | null;
  contract_json: string;
  study_version: number;
};

export class SimulationService {
  private readonly artifacts: LearningArtifactStore;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault
  ) {
    this.artifacts = new LearningArtifactStore(sqlite);
  }

  async request(studyId: string, planId: string, stepId: string, request: SimulationGenerationRequest, signal: AbortSignal): Promise<PublicSimulationActivity> {
    const replay = this.artifacts.simulationForCommand(request.commandId);
    if (replay) return replay;
    const row = this.requireCurrentTask(studyId, planId, stepId);
    if (row.study_version !== request.expectedStudyVersion) throw new IntakeConflictError(`The study changed from version ${request.expectedStudyVersion} to ${row.study_version}. Refresh before generating an interactive.`);
    const objective = objectiveContractSchema.parse(JSON.parse(row.contract_json));
    const task = publicInstructionTaskSchema.parse(JSON.parse(row.task_json!));
    const input: SimulationGenerationOperationInput = {
      studyId,
      planId,
      ownerStepId: stepId,
      objective,
      route: row.route,
      stepKind: row.kind,
      visibleStepTitle: row.title,
      visibleStepPurpose: row.purpose,
      visibleTaskPrompt: task.prompt
    };
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    let execution;
    try {
      execution = await this.coordinator.execute<SimulationSpec>({
        studyId,
        sourceVersion: request.expectedStudyVersion,
        operationKey: `simulation:${stepId}:${request.commandId}:${configuration.catalogRevision}`,
        operationKind: "simulation_spec_generation",
        input,
        effectiveConfig: configuration,
        credentialFingerprint: key ? credentialFingerprint(key) : null,
        confirmationNonce: request.proConfirmationNonce ?? null
      }, signal);
    } catch (error) {
      if (error instanceof ProviderGatewayError && error.code === "provider_schema_invalid") return invalidFallback();
      throw error;
    }
    const validation = validateSimulationSpec(execution.output);
    if (!validation.valid) {
      this.coordinator.rejectResult(execution.jobId, "simulation_semantic_validation_failed");
      return invalidFallback();
    }
    if (!matchesObjective(validation.spec, objective, row)) {
      this.coordinator.rejectResult(execution.jobId, "simulation_semantic_validation_failed");
      return invalidFallback();
    }
    const generatedAt = this.clock.now().toISOString();
    const artifact = this.coordinator.commit(execution.jobId, request.expectedStudyVersion, () => this.artifacts.appendSimulation({
      artifactId: this.ids.next(),
      studyId,
      objectiveId: objective.id,
      ownerEntityId: stepId,
      ownerStepId: stepId,
      jobId: execution.jobId,
      commandId: request.commandId,
      provenance: this.artifacts.provenance(execution.jobId, request.expectedStudyVersion, generatedAt),
      spec: validation.spec,
      generatedAt
    }));
    return publicSimulationActivitySchema.parse(artifact);
  }

  private requireCurrentTask(studyId: string, planId: string, stepId: string): CurrentStepRow {
    const row = this.sqlite.prepare(`SELECT istep.id, istep.plan_id, istep.kind, istep.title, istep.purpose, istep.task_json,
      ip.study_id, ip.objective_id, ip.current_step_id, ip.route, o.contract_json, s.version AS study_version
      FROM instruction_steps istep
      JOIN instruction_plans ip ON ip.id = istep.plan_id
      JOIN objectives o ON o.id = ip.objective_id
      JOIN studies s ON s.id = ip.study_id
      WHERE istep.id = ? AND ip.id = ? AND ip.study_id = ? AND ip.status = 'active'
        AND ip.superseded_at IS NULL AND o.superseded_at IS NULL AND s.lifecycle = 'active'`).get(stepId, planId, studyId) as CurrentStepRow | undefined;
    if (!row) throw new IntakeNotFoundError("instruction_step");
    if (row.current_step_id !== stepId || !row.task_json) throw new IntakeConflictError("Scientific interactives are available only for the current parent-owned response task.");
    return row;
  }
}

function matchesObjective(spec: SimulationSpec | null, objective: ObjectiveContract, row: CurrentStepRow): boolean {
  if (!spec) return false;
  if (spec.objectiveBinding.objectiveId !== objective.id || spec.discipline !== objective.discipline) return false;
  if (normalize(spec.objectiveBinding.observableCapability) !== normalize(objective.studentFriendlyGoal)) return false;
  if (spec.template !== "restricted_spatial_3d") return true;
  const spatialContext = `${objective.studentFriendlyGoal} ${row.title} ${row.purpose}`;
  return /\b(spatial|geometry|geometric|structure|orientation|depth|three-dimensional|3d|molecular shape)\b/i.test(spatialContext);
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function invalidFallback(): PublicSimulationActivity {
  return simulationFallbackSchema.parse({
    schemaVersion: "simulation-fallback.v1",
    kind: "fallback",
    reason: "invalid_spec",
    title: "Interactive didn't open",
    message: "Try again, or keep working with the question above.",
    semanticAlternative: "Make a prediction, compare two examples, and explain what changed.",
    evidenceEligible: false
  });
}
