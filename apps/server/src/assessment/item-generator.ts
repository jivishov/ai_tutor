import type { EffectiveModelConfiguration, ObjectiveContract } from "@atlas/contracts";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderGatewayError } from "../provider/provider-errors.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import { preflightAssessmentItem, type ItemPreflightResult } from "./item-preflight.js";
import { privateAssessmentItemBatchSchema, type PrivateAssessmentItemCandidate } from "./private-contracts.js";

export type GeneratedAssessmentItem = {
  candidate: PrivateAssessmentItemCandidate;
  preflight: ItemPreflightResult;
};

export type AssessmentItemGenerationInput = {
  studyId: string;
  sourceVersion: number;
  objective: ObjectiveContract;
  sourceQuestion: string;
  unresolvedFacetIds: string[];
  roundNumber: number;
  count: number;
  priorItems: Array<{ contextFamily: string; prompt: string }>;
  confirmationNonce?: string;
};

export interface AssessmentItemGenerator {
  generateBatch(input: AssessmentItemGenerationInput, signal: AbortSignal): Promise<{
    items: GeneratedAssessmentItem[];
    jobId: string;
    provenance: { source: "fixture" | "model_item_generation"; version: string; configuration: EffectiveModelConfiguration };
  }>;
}

export class ConfiguredAssessmentItemGenerator implements AssessmentItemGenerator {
  constructor(
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault
  ) {}

  async generateBatch(input: AssessmentItemGenerationInput, signal: AbortSignal) {
    const configuration = this.configuration.get();
    const facetSchedule = Array.from({ length: input.count }, (_, index) => input.unresolvedFacetIds[index % input.unresolvedFacetIds.length]!);
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute({
      studyId: input.studyId,
      sourceVersion: input.sourceVersion,
      operationKey: `assessment-items:${input.objective.id}:round:${input.roundNumber}:${configuration.catalogRevision}`,
      operationKind: "assessment_item_generation",
      effectiveConfig: configuration,
      credentialFingerprint: key ? credentialFingerprint(key) : null,
      confirmationNonce: input.confirmationNonce ?? null,
      input: {
        studyId: input.studyId,
        objective: input.objective,
        sourceQuestion: input.sourceQuestion,
        unresolvedFacetIds: input.unresolvedFacetIds,
        itemFacetSchedule: facetSchedule,
        roundNumber: input.roundNumber,
        requiredItemCount: input.count,
        priorItems: input.priorItems
      }
    }, signal);
    const candidates = privateAssessmentItemBatchSchema.parse(execution.output).items;
    if (candidates.length !== input.count) return this.reject(execution.jobId);
    const prior = [...input.priorItems];
    const items = candidates.map((candidate, index) => {
      const preflight = preflightAssessmentItem({ candidate, objective: input.objective, priorItems: prior, sourceQuestion: input.sourceQuestion });
      if (!preflight.valid || candidate.facetIds.length !== 1 || candidate.facetIds[0] !== facetSchedule[index]) return this.reject(execution.jobId);
      prior.push({ contextFamily: candidate.contextFamily, prompt: candidate.prompt });
      return { candidate, preflight };
    });
    return {
      items,
      jobId: execution.jobId,
      provenance: {
        source: configuration.provider === "fixture" ? "fixture" as const : "model_item_generation" as const,
        version: configuration.provider === "fixture" ? "construct-fixture-generator.v1" : `${configuration.model}@${configuration.catalogRevision}`,
        configuration
      }
    };
  }

  private reject(jobId: string): never {
    this.coordinator.rejectResult(jobId);
    throw new ProviderGatewayError("provider_schema_invalid");
  }
}
