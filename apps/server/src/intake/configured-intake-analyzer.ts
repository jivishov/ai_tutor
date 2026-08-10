import { intakeAnalysisSchema } from "@atlas/contracts";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import { getOperationDefinition } from "../provider/operation-registry.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import type { IntakeAnalyzer, IntakeAnalyzerSnapshot, IntakeProviderInput } from "./fixture-provider.js";

export class ConfiguredIntakeAnalyzer implements IntakeAnalyzer {
  constructor(
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault
  ) {}

  snapshot(): IntakeAnalyzerSnapshot {
    const definition = getOperationDefinition("intake_analysis");
    const effectiveConfig = this.configuration.get();
    const key = effectiveConfig.provider === "openai" ? this.keyVault?.get() ?? null : null;
    return {
      operationKind: "intake_analysis",
      effectiveConfig,
      promptVersion: definition.promptVersion,
      schemaVersion: definition.schemaVersion,
      credentialFingerprint: key ? credentialFingerprint(key) : null
    };
  }

  async analyze(input: IntakeProviderInput, signal: AbortSignal, snapshot: IntakeAnalyzerSnapshot, confirmationNonce?: string) {
    const execution = await this.coordinator.execute({
      operationKey: input.operationKey,
      operationKind: snapshot.operationKind,
      studyId: input.studyId,
      sourceVersion: input.sourceVersion,
      effectiveConfig: snapshot.effectiveConfig,
      credentialFingerprint: snapshot.credentialFingerprint ?? null,
      input: {
        studyId: input.studyId,
        sourceRevisionId: input.sourceRevisionId,
        sourceKind: input.sourceKind,
        text: input.text,
        sourceAttempt: input.sourceAttempt,
        crop: input.crop,
        attachmentId: input.attachmentId,
        ...(input.fixtureVariant ? { fixtureVariant: input.fixtureVariant } : {})
      },
      confirmationNonce: confirmationNonce ?? null
    }, signal);
    return { analysis: intakeAnalysisSchema.parse(execution.output), jobId: execution.jobId };
  }
}
