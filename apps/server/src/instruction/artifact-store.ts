import type Database from "better-sqlite3";
import {
  artifactProvenanceSchema,
  differentExampleArtifactSchema,
  generatedFeedbackArtifactSchema,
  instructionEpisodeArtifactSchema,
  predictionArtifactSchema,
  sourceHelpArtifactSchema,
  studentProductArtifactSchema,
  remediationArtifactSchema,
  publicSimulationArtifactSchema,
  simulationFallbackSchema,
  type ArtifactProvenance,
  type PublicLearningArtifact
} from "@atlas/contracts";
import { validateSimulationSpec } from "@atlas/interactive-runtime";
import type { DifferentExampleProposal, InstructionEpisodeProposal, RemediationProposal, SourceSolutionProposal } from "./private-contracts.js";
import type { InstructionFeedback, InstructionRoute, StudentProduct } from "@atlas/contracts";
import type { PublicSimulationActivity, SimulationSpec } from "@atlas/contracts";

export class LearningArtifactStore {
  constructor(private readonly sqlite: Database.Database) {}

  provenance(jobId: string, sourceVersion: number, generatedAt: string): ArtifactProvenance {
    const row = this.sqlite.prepare("SELECT operation_kind, prompt_version, schema_version FROM jobs WHERE id = ?").get(jobId) as { operation_kind: string; prompt_version: string; schema_version: string } | undefined;
    if (!row) throw new Error("Provider provenance is unavailable");
    return artifactProvenanceSchema.parse({ operationKind: row.operation_kind, promptVersion: row.prompt_version, schemaVersion: row.schema_version, sourceVersion, generatedAt });
  }

  appendInstructionEpisode(input: Base & { route: InstructionRoute; proposal: InstructionEpisodeProposal }): PublicLearningArtifact {
    return this.append(input, "instruction_episode", instructionEpisodeArtifactSchema.parse({
      ...this.identity(input, "instruction_episode"), kind: "instruction_episode", route: input.route, title: input.proposal.title,
      routeBasis: input.proposal.routeBasis, stepCount: input.proposal.steps.length,
      purposePreview: input.proposal.steps.map((step, index) => ({ sequence: index + 1, title: step.title, purpose: step.purpose }))
    }), input.proposal);
  }

  appendStudentProduct(input: Base & { taskId: string; product: StudentProduct; response: string; assistanceLevel: string }): PublicLearningArtifact {
    return this.append(input, "student_product", studentProductArtifactSchema.parse({ ...this.identity(input, "student_product"), kind: "student_product", taskId: input.taskId, product: input.product, response: input.response, submittedExplicitly: true, assistanceLevel: input.assistanceLevel }), { response: input.response, product: input.product, assistanceLevel: input.assistanceLevel });
  }

  appendPrediction(input: Base & { taskId: string; prompt: string; response: string }): PublicLearningArtifact {
    return this.append(input, "prediction", predictionArtifactSchema.parse({ ...this.identity(input, "prediction"), kind: "prediction", taskId: input.taskId, prompt: input.prompt, response: input.response, nonEvidentiary: true }), { prompt: input.prompt, response: input.response, nonEvidentiary: true });
  }

  appendFeedback(input: Base & { taskId: string; feedback: InstructionFeedback }): PublicLearningArtifact {
    return this.append(input, "generated_feedback", generatedFeedbackArtifactSchema.parse({ ...this.identity(input, "generated_feedback"), kind: "generated_feedback", taskId: input.taskId, feedback: input.feedback }), input.feedback);
  }

  appendDifferentExample(input: Base & { parentStepId: string; proposal: DifferentExampleProposal; generatedAt: string }): PublicLearningArtifact {
    return this.append(input, "different_example", differentExampleArtifactSchema.parse({ ...this.identity(input, "different_example"), kind: "different_example", parentStepId: input.parentStepId, title: input.proposal.title, purpose: input.proposal.purpose, content: input.proposal.content, generatedAt: input.generatedAt }), input.proposal);
  }

  appendSourceHelp(input: Base & { taskId: string; proposal: SourceSolutionProposal }): PublicLearningArtifact {
    return this.append(input, "source_help", sourceHelpArtifactSchema.parse({ ...this.identity(input, "source_help"), kind: "source_help", taskId: input.taskId, explicitlyRequested: true, contaminated: true, solutionAvailable: true, requiresFreshTaskBeforeDecisiveEvidence: true }), input.proposal);
  }

  appendRemediation(input: Base & { targetFacetIds: string[]; proposal: RemediationProposal }): PublicLearningArtifact {
    return this.append(input, "remediation", remediationArtifactSchema.parse({ ...this.identity(input, "remediation"), kind: "remediation", targetFacetIds: input.targetFacetIds, prompt: input.proposal.task.prompt, task: input.proposal.task, whyThisTask: input.proposal.whyThisTask }), input.proposal);
  }

  appendSimulation(input: Base & { ownerStepId: string; spec: SimulationSpec; generatedAt: string }): PublicLearningArtifact {
    const validation = validateSimulationSpec(input.spec);
    if (!validation.valid) throw new Error("A simulation artifact cannot be stored before full semantic validation");
    return this.append(input, "simulation", publicSimulationArtifactSchema.parse({
      schemaVersion: "simulation-artifact.v1",
      kind: "simulation",
      id: input.artifactId,
      studyId: input.studyId,
      objectiveId: input.objectiveId,
      ownerStepId: input.ownerStepId,
      artifactVersion: this.nextVersion(input.studyId, "simulation", input.ownerEntityId),
      spec: validation.spec,
      generatedAt: input.generatedAt,
      evidenceEligible: false,
      explicitSubmissionRequired: true
    }), validation.spec);
  }

  latestSimulation(ownerStepId: string): PublicSimulationActivity | null {
    const row = this.sqlite.prepare("SELECT public_content_json FROM generated_artifacts WHERE artifact_kind = 'simulation' AND owner_entity_id = ? AND superseded_at IS NULL ORDER BY artifact_version DESC, created_at DESC LIMIT 1").get(ownerStepId) as { public_content_json: string | null } | undefined;
    if (!row) return null;
    try {
      if (!row.public_content_json) throw new Error("missing_public_content");
      const artifact = publicSimulationArtifactSchema.parse(JSON.parse(row.public_content_json));
      if (!validateSimulationSpec(artifact.spec).valid) throw new Error("invalid_semantics");
      return artifact;
    } catch {
      return simulationFallbackSchema.parse({
        schemaVersion: "simulation-fallback.v1",
        kind: "fallback",
        reason: "legacy_or_unknown",
        title: "Interactive unavailable",
        message: "This stored interactive does not satisfy the current simulation.v2 safety contract.",
        semanticAlternative: "Continue with the task prompt, written representation, and parent response form. The core lesson remains complete without this optional renderer.",
        evidenceEligible: false
      });
    }
  }

  simulationForCommand(commandId: string): PublicSimulationActivity | null {
    const row = this.sqlite.prepare("SELECT owner_entity_id FROM generated_artifacts WHERE artifact_kind = 'simulation' AND command_id = ? ORDER BY created_at DESC LIMIT 1").get(commandId) as { owner_entity_id: string | null } | undefined;
    return row?.owner_entity_id ? this.latestSimulation(row.owner_entity_id) : null;
  }

  listDifferentExamples(parentStepId: string): Array<{ artifactId: string; artifactVersion: number; title: string; content: unknown[]; purpose: string; generatedAt: string }> {
    return (this.sqlite.prepare("SELECT id, artifact_version, public_content_json FROM generated_artifacts WHERE artifact_kind = 'different_example' AND owner_entity_id = ? AND superseded_at IS NULL ORDER BY artifact_version").all(parentStepId) as Array<{ id: string; artifact_version: number; public_content_json: string }>).map((row) => {
      const parsed = differentExampleArtifactSchema.parse(JSON.parse(row.public_content_json));
      return { artifactId: row.id, artifactVersion: row.artifact_version, title: parsed.title, content: parsed.content, purpose: parsed.purpose, generatedAt: parsed.generatedAt };
    });
  }

  private identity(input: Base, artifactKind: string) {
    return { id: input.artifactId, studyId: input.studyId, objectiveId: input.objectiveId, artifactVersion: this.nextVersion(input.studyId, artifactKind, input.ownerEntityId), provenance: input.provenance };
  }

  private append(input: Base, artifactKind: string, publicArtifact: PublicLearningArtifact, privateContent: unknown): PublicLearningArtifact {
    this.sqlite.prepare("INSERT INTO generated_artifacts (id, study_id, objective_id, job_id, artifact_kind, schema_version, content_json, owner_entity_id, source_version, artifact_version, public_content_json, provenance_json, command_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(input.artifactId, input.studyId, input.objectiveId, input.jobId, artifactKind, input.provenance.schemaVersion, JSON.stringify(privateContent), input.ownerEntityId, input.provenance.sourceVersion, publicArtifact.artifactVersion, JSON.stringify(publicArtifact), JSON.stringify(input.provenance), input.commandId, input.provenance.generatedAt);
    return publicArtifact;
  }

  private nextVersion(studyId: string, kind: string, ownerEntityId: string): number {
    return Number((this.sqlite.prepare("SELECT COALESCE(MAX(artifact_version), 0) AS version FROM generated_artifacts WHERE study_id = ? AND artifact_kind = ? AND owner_entity_id = ?").get(studyId, kind, ownerEntityId) as { version: number }).version) + 1;
  }
}

type Base = {
  artifactId: string;
  studyId: string;
  objectiveId: string;
  ownerEntityId: string;
  jobId: string;
  commandId: string;
  provenance: ArtifactProvenance;
};
