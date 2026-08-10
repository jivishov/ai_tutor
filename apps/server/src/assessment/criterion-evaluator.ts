import type { EffectiveModelConfiguration } from "@atlas/contracts";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import {
  criterionEvaluationProposalSchema,
  type CriterionEvaluationProposal,
  type PrivateAssessmentCriterion
} from "./private-contracts.js";

export type CriterionEvaluationInput = {
  studyId: string;
  sourceVersion: number;
  itemId: string;
  revisionNumber: number;
  prompt: string;
  response: string;
  criteria: PrivateAssessmentCriterion[];
  confirmationNonce?: string;
};

export type CriterionEvaluation = {
  proposal: CriterionEvaluationProposal;
  jobId?: string;
  provenance: {
    source: "model_criterion_judgment";
    version: string;
    receiptId: string;
    configuration: EffectiveModelConfiguration;
  };
};

export interface CriterionEvaluator {
  evaluate(input: CriterionEvaluationInput, signal: AbortSignal): Promise<CriterionEvaluation>;
}

export class ConfiguredCriterionEvaluator implements CriterionEvaluator {
  constructor(
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault
  ) {}

  async evaluate(input: CriterionEvaluationInput, signal: AbortSignal): Promise<CriterionEvaluation> {
    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    const execution = await this.coordinator.execute({
      studyId: input.studyId,
      sourceVersion: input.sourceVersion,
      operationKey: `criterion:${input.itemId}:revision:${input.revisionNumber}:${configuration.catalogRevision}`,
      operationKind: "criterion_evaluation",
      effectiveConfig: configuration,
      credentialFingerprint: key ? credentialFingerprint(key) : null,
      confirmationNonce: input.confirmationNonce ?? null,
      input: {
        studyId: input.studyId,
        itemId: input.itemId,
        revisionNumber: input.revisionNumber,
        prompt: input.prompt,
        response: input.response,
        criteria: input.criteria
      }
    }, signal);
    return {
      proposal: criterionEvaluationProposalSchema.parse(execution.output),
      jobId: execution.jobId,
      provenance: {
        source: "model_criterion_judgment",
        version: configuration.provider === "fixture" ? "fixture-criterion-evaluator.v1" : `${configuration.model}@${configuration.catalogRevision}`,
        receiptId: execution.receiptId,
        configuration
      }
    };
  }
}

export function fixtureEvaluation(input: Omit<CriterionEvaluationInput, "sourceVersion">, configuration: EffectiveModelConfiguration): Omit<CriterionEvaluation, "jobId"> {
  const normalized = input.response.trim().toLowerCase();
  const judgments = input.criteria.map((criterion) => {
    const matched = criterion.expectedTerms.filter((term) => normalized.includes(term.toLowerCase())).length;
    const enough = input.response.trim().length >= criterion.minimumLength;
    const judgment = matched === criterion.expectedTerms.length && enough
      ? "supported"
      : matched > 0 && enough
        ? "partially_supported"
        : "not_yet_supported";
    return {
      criterionId: criterion.id,
      judgment,
      learnerFacingFeedback: judgment === "supported"
        ? "This criterion is supported by the relationship and justification in the response."
        : judgment === "partially_supported"
          ? "A relevant relationship is present, but one required link or justification is still implicit."
          : "The response does not yet apply the governing relationship or mechanism to this fresh context."
    };
  });
  const supported = judgments.filter((judgment) => judgment.judgment === "supported").length;
  const partial = judgments.some((judgment) => judgment.judgment === "partially_supported");
  return {
    proposal: criterionEvaluationProposalSchema.parse({
      judgments,
      preserved: supported > 0 || partial
        ? "The response identifies a relevant starting relationship or mechanism."
        : "The response records a starting point that can be refined without discarding the whole attempt.",
      exactMismatch: supported === judgments.length
        ? null
        : "The response does not yet make the required relationship, mechanism, or justification explicit enough for this criterion.",
      smallestUsefulCue: "Name the governing relationship first, then connect one operation or causal link to the conclusion.",
      revisionInvitation: "Revise this response once if that cue helps, or continue to a fresh task so the evidence does not depend on this wording."
    }),
    provenance: {
      source: "model_criterion_judgment",
      version: "fixture-criterion-evaluator.v1",
      receiptId: `fixture:${input.itemId}:${input.revisionNumber}`,
      configuration
    }
  };
}
