import type { EffectiveModelConfiguration, ObjectiveContract } from "@atlas/contracts";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderGatewayError } from "../provider/provider-errors.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import { remediationProposalSchema, type RemediationProposal } from "../instruction/private-contracts.js";

export class ConfiguredRemediationGenerator {
  constructor(private readonly configuration: ProcessModelConfigurationStore, private readonly coordinator: ProviderOperationCoordinator, private readonly keyVault?: ProcessKeyVault) {}

  async generate(input: { studyId: string; assessmentId: string; sourceVersion: number; objective: ObjectiveContract; unresolvedFacetIds: string[]; priorContextFamilies: string[]; sourceQuestion: string; commandId: string; confirmationNonce?: string; signal: AbortSignal }): Promise<{ proposal: RemediationProposal; jobId: string; configuration: EffectiveModelConfiguration }> {
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute<RemediationProposal>({
      studyId: input.studyId, sourceVersion: input.sourceVersion,
      operationKey: `remediation:${input.assessmentId}:${input.commandId}:${configuration.catalogRevision}`,
      operationKind: "remediation_generation", effectiveConfig: configuration,
      credentialFingerprint: key ? credentialFingerprint(key) : null,
      confirmationNonce: input.confirmationNonce ?? null,
      input: { studyId: input.studyId, assessmentId: input.assessmentId, objective: input.objective, unresolvedFacetIds: input.unresolvedFacetIds, priorContextFamilies: input.priorContextFamilies, sourceQuestion: input.sourceQuestion }
    }, input.signal);
    const proposal = remediationProposalSchema.parse(execution.output);
    const serialized = JSON.stringify(proposal).toLowerCase();
    if (proposal.task.sourceQuestion || proposal.task.solutionRevealed || normalizedOverlap(proposal.task.prompt, input.sourceQuestion) >= 0.8 || /mastered|demonstrated_now|needs_revisit/.test(serialized)) {
      this.coordinator.rejectResult(execution.jobId);
      throw new ProviderGatewayError("provider_schema_invalid");
    }
    return { proposal, jobId: execution.jobId, configuration };
  }
}

function normalizedOverlap(left: string, right: string): number {
  const a = new Set(left.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((token) => token.length > 2));
  const b = new Set(right.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((token) => token.length > 2));
  if (!a.size || !b.size) return 0;
  const overlap = [...a].filter((token) => b.has(token)).length;
  return overlap / (a.size + b.size - overlap);
}
