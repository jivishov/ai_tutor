import type Database from "better-sqlite3";
import { z } from "zod";
import {
  objectiveContractSchema,
  publicResourceCollectionSchema,
  resourceCollectionRequestSchema,
  resourceCollectionResponseSchema,
  type ObjectiveContract,
  type PublicGroundedResource,
  type PublicResourceCollection,
  type PublicReviewedMedia,
  type ResourceCollectionRequest,
  type ResourceCollectionResponse
} from "@atlas/contracts";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";
import { IntakeConflictError, IntakeNotFoundError } from "../intake/intake-service.js";
import type { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderGatewayError, UnknownProviderOutcomeError } from "../provider/provider-errors.js";
import {
  ProviderAuthorizationRequiredError,
  ProviderOperationBusyError,
  ProviderOperationCoordinator,
  ProviderOperationUnavailableError,
  ProviderStaleResultError,
  type ProviderExecution
} from "../provider/operation-coordinator.js";
import type { ProcessKeyVault } from "../security/key-vault.js";
import { issueCitationId, validateSynthesisCitations } from "./citation-policy.js";
import {
  resourceSearchProviderOutputSchema,
  resourceSynthesisProviderOutputSchema,
  type ResourceSearchProviderOutput,
  type ResourceSynthesisProviderOutput
} from "./private-contracts.js";
import { buildPrivacySafeResourceSearchInput } from "./query-builder.js";
import {
  ExternalUrlPolicyError,
  parseExternalHttpsUrl,
  probeExternalHttpsUrl,
  type ExternalHttpsProbeResult
} from "./url-policy.js";
import { normalizeYouTubeUrl } from "./youtube-identity.js";
import { reviewedMediaResolver } from "./reviewed-media-registry.js";

type ResourceProbe = (url: string, signal: AbortSignal) => Promise<ExternalHttpsProbeResult>;
type ReviewedMediaResolver = (normalizedUrl: string) => PublicReviewedMedia | null;

type ExplorationRow = {
  id: string;
  study_id: string;
  objective_id: string;
  command_id: string;
  source_study_version: number;
  status: string;
  unavailable_reason: string | null;
  normalized_topic: string;
  candidate_set_json: string | null;
  search_job_id: string | null;
  synthesis_job_id: string | null;
  result_count: number;
  is_complete: number;
  public_message: string;
  created_at: string;
  updated_at: string;
};

type ResourceRow = {
  id: string;
  objective_id: string;
  normalized_url: string;
  title: string;
  source_label: string;
  citation_id: string;
  availability: "unknown" | "available" | "unavailable";
  availability_checked_at: string | null;
  recommendation_basis: string;
  role: "recommendation" | "alternative";
  position: number;
  resource_kind: "article" | "video" | "reference";
  description: string;
};

type VerifiedCandidate = {
  citationId: string;
  title: string;
  normalizedUrl: string;
  sourceLabel: string;
  kind: "article" | "video" | "reference";
  description: string;
  availability: "unknown" | "available" | "unavailable";
  availabilityCheckedAt: string | null;
};

const terminalCollectionStatuses = new Set(["complete", "unavailable", "failed", "canceled"]);
const verifiedCandidateSchema = z.object({
  citationId: z.string().regex(/^cite_[0-9a-f]{32}$/),
  title: z.string().min(1).max(300),
  normalizedUrl: z.string().url().max(2_048),
  sourceLabel: z.string().min(1).max(160),
  kind: z.enum(["article", "video", "reference"]),
  description: z.string().min(1).max(600),
  availability: z.enum(["unknown", "available", "unavailable"]),
  availabilityCheckedAt: z.string().datetime({ offset: true }).nullable()
}).strict();
const verifiedCandidateSetSchema = z.array(verifiedCandidateSchema).max(6);
const recoverableProbeFailures = new Set([
  "dns_no_addresses",
  "dns_resolution_failed",
  "dns_timeout",
  "request_aborted",
  "request_deadline_exceeded",
  "request_failed",
  "request_timeout",
  "response_invalid",
  "response_too_large"
]);

export class ResourceService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly configuration: ProcessModelConfigurationStore,
    private readonly coordinator: ProviderOperationCoordinator,
    private readonly keyVault?: ProcessKeyVault,
    private readonly probe: ResourceProbe = (url, signal) => probeExternalHttpsUrl(url, { signal }),
    private readonly reviewedMediaForUrl: ReviewedMediaResolver = resolveReviewedMediaForUrl,
    private readonly probeDeadlineMs = 8_000
  ) {}

  getLatest(studyId: string, objectiveId?: string): PublicResourceCollection | null {
    if (this.hasPendingIndependentAssessmentResponse(studyId)) return null;
    const objective = objectiveId ? this.requireObjective(studyId, objectiveId) : this.currentObjective(studyId);
    if (!objective) return null;
    const row = this.sqlite.prepare("SELECT * FROM resource_explorations WHERE study_id = ? AND objective_id = ? ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1")
      .get(studyId, objective.id) as ExplorationRow | undefined;
    return row ? this.toPublicCollection(row) : this.notRequested(studyId, objective.id);
  }

  async request(studyId: string, rawInput: unknown, signal = new AbortController().signal): Promise<ResourceCollectionResponse> {
    const input = resourceCollectionRequestSchema.parse(rawInput);
    const objective = this.requireObjective(studyId, input.objectiveId);
    this.rejectDuringPendingIndependentAssessment(studyId);
    this.requireStudyVersion(studyId, input.expectedStudyVersion);

    let exploration = this.byCommand(studyId, input.commandId);
    if (exploration && (exploration.objective_id !== input.objectiveId || exploration.source_study_version !== input.expectedStudyVersion)) {
      throw new IntakeConflictError("That resource request identifier is already bound to different study state.");
    }
    if (!exploration) exploration = this.createExploration(studyId, objective, input);
    if (terminalCollectionStatuses.has(this.effectiveStatus(exploration))) return this.response(exploration);
    const explorationId = exploration.id;

    const configuration = this.configuration.get();
    const key = configuration.provider === "openai" ? this.keyVault?.get() ?? null : null;
    let stage: "search" | "synthesis" = "search";
    try {
      const searchInput = buildPrivacySafeResourceSearchInput({ studyId, objective });
      const searchExecution = await this.coordinator.execute<ResourceSearchProviderOutput>({
        studyId,
        sourceVersion: input.expectedStudyVersion,
        operationKey: `resource-search:${exploration.id}:${configuration.catalogRevision}`,
        operationKind: "resource_search",
        effectiveConfig: configuration,
        credentialFingerprint: key ? credentialFingerprint(key) : null,
        confirmationNonce: input.proConfirmationNonce ?? null,
        input: searchInput
      }, signal, (jobId) => this.bindJob(explorationId, "search", jobId));
      const searchOutput = resourceSearchProviderOutputSchema.parse(searchExecution.output);
      if (!candidatesAreGrounded(searchOutput)) {
        this.coordinator.rejectResult(searchExecution.jobId, "resource_citation_preflight_failed");
        return this.fail(exploration.id, "Resource citations could not be verified.");
      }
      const candidates = exploration.candidate_set_json
        ? verifiedCandidateSetSchema.parse(JSON.parse(exploration.candidate_set_json))
        : await this.verifyCandidates(exploration.id, searchExecution.jobId, searchOutput, signal);
      this.commitSearch(exploration.id, searchExecution, input.expectedStudyVersion, candidates, signal);
      exploration = this.requireExploration(exploration.id);
      if (candidates.length === 0) return this.response(exploration);

      stage = "synthesis";
      const synthesisExecution = await this.coordinator.execute<ResourceSynthesisProviderOutput>({
        studyId,
        sourceVersion: input.expectedStudyVersion,
        operationKey: `resource-synthesis:${exploration.id}:${configuration.catalogRevision}`,
        operationKind: "resource_synthesis",
        effectiveConfig: configuration,
        credentialFingerprint: key ? credentialFingerprint(key) : null,
        confirmationNonce: input.proConfirmationNonce ?? null,
        input: {
          studyId,
          objectiveId: objective.id,
          objective: searchInput.confirmedObjective,
          candidates: candidates.map((candidate) => ({
            citationId: candidate.citationId,
            title: candidate.title,
            sourceLabel: candidate.sourceLabel,
            kind: candidate.kind,
            description: candidate.description
          }))
        }
      }, signal, (jobId) => this.bindJob(explorationId, "synthesis", jobId));
      let synthesis: ResourceSynthesisProviderOutput;
      try {
        synthesis = validateSynthesisCitations(resourceSynthesisProviderOutputSchema.parse(synthesisExecution.output), candidates.map((candidate) => candidate.citationId));
      } catch {
        this.coordinator.rejectResult(synthesisExecution.jobId, "resource_citation_preflight_failed");
        return this.fail(exploration.id, "The resource selection referenced an unknown citation.");
      }
      this.commitSynthesis(exploration.id, synthesisExecution, input.expectedStudyVersion, candidates, synthesis, signal);
      return this.response(this.requireExploration(exploration.id));
    } catch (error) {
      if (error instanceof ProviderAuthorizationRequiredError) {
        this.setStatus(exploration.id, "awaiting_confirmation", null, "Confirm the selected Pro operation to continue this optional resource search.");
        throw error;
      }
      if (error instanceof UnknownProviderOutcomeError) {
        this.setStatus(exploration.id, "unknown_outcome", null, "The provider outcome is unknown. Instruction remains available while you review the job.");
        throw error;
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        this.cancelBoundJob(exploration.id, stage);
        this.setStatus(exploration.id, "canceled", null, "Resource search was canceled. Instruction was not changed.");
        throw error;
      }
      if (error instanceof ProviderGatewayError && error.code === "web_search_unsupported") {
        this.setStatus(exploration.id, "unavailable", "web_search_unsupported", "The selected model cannot run grounded web search. No model was substituted.");
        return this.response(this.requireExploration(exploration.id));
      }
      if (error instanceof ProviderGatewayError && error.code === "model_unavailable") {
        this.setStatus(exploration.id, "unavailable", "model_unavailable", "The selected model cannot run grounded resource search. No model was substituted.");
        return this.response(this.requireExploration(exploration.id));
      }
      if (error instanceof ProviderGatewayError && error.code === "authentication_required") {
        this.setStatus(exploration.id, "blocked_auth", null, "Provider authentication is needed for this optional resource search.");
        return this.response(this.requireExploration(exploration.id));
      }
      if (error instanceof ProviderOperationBusyError || error instanceof ProviderOperationUnavailableError || error instanceof ProviderStaleResultError) {
        throw error;
      }
      this.setStatus(exploration.id, "failed", null, "Resources could not be loaded. Instruction remains available.");
      return this.response(this.requireExploration(exploration.id));
    }
  }

  private async verifyCandidates(explorationId: string, searchJobId: string, output: ResourceSearchProviderOutput, signal: AbortSignal): Promise<VerifiedCandidate[]> {
    const verified: VerifiedCandidate[] = [];
    const seen = new Set<string>();
    const probeController = new AbortController();
    let probeDeadlineReached = false;
    const abortProbe = (): void => probeController.abort();
    signal.addEventListener("abort", abortProbe, { once: true });
    const deadline = setTimeout(() => {
      probeDeadlineReached = true;
      probeController.abort();
    }, this.probeDeadlineMs);

    try {
      for (const candidate of output.candidates) {
        this.assertProviderJobActive(searchJobId, signal);
        let normalizedUrl: string;
        try {
          const parsed = parseExternalHttpsUrl(candidate.url);
          normalizedUrl = isYouTubeHost(parsed.hostname) ? normalizeYouTubeUrl(parsed.href).canonicalWatchUrl : parsed.href;
        } catch { continue; }
        let availability: VerifiedCandidate["availability"] = "unknown";
        let availabilityCheckedAt: string | null = null;
        if (!probeDeadlineReached) {
          try {
            const result = await withAbort(this.probe(normalizedUrl, probeController.signal), probeController.signal);
            this.assertProviderJobActive(searchJobId, signal);
            parseExternalHttpsUrl(result.finalUrl);
            availability = result.statusCode >= 200 && result.statusCode < 300 ? "available" : result.statusCode === 404 || result.statusCode === 410 ? "unavailable" : "unknown";
            availabilityCheckedAt = this.clock.now().toISOString();
          } catch (error) {
            this.assertProviderJobActive(searchJobId, signal);
            if (signal.aborted || (error instanceof ExternalUrlPolicyError && error.code === "request_aborted" && !probeDeadlineReached)) {
              throw new DOMException("Cancelled", "AbortError");
            }
            if (!probeDeadlineReached && (!(error instanceof ExternalUrlPolicyError) || !recoverableProbeFailures.has(error.code))) continue;
          }
        }
        if (seen.has(normalizedUrl)) continue;
        seen.add(normalizedUrl);
        verified.push({
          citationId: issueCitationId(explorationId, normalizedUrl),
          title: candidate.title.trim(),
          normalizedUrl,
          sourceLabel: candidate.sourceLabel.trim(),
          kind: candidate.kind,
          description: candidate.description.trim(),
          availability,
          availabilityCheckedAt
        });
      }
      return verified.slice(0, 6);
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", abortProbe);
    }
  }

  private commitSearch(explorationId: string, execution: ProviderExecution, expectedStudyVersion: number, candidates: readonly VerifiedCandidate[], signal: AbortSignal): void {
    this.assertProviderJobActive(execution.jobId, signal);
    const complete = candidates.length === 0;
    const persistCandidates = () => {
      this.sqlite.prepare("UPDATE resource_explorations SET candidate_set_json = ? WHERE id = ?").run(JSON.stringify(verifiedCandidateSetSchema.parse(candidates)), explorationId);
      this.setStatus(explorationId, complete ? "complete" : "synthesizing", null, complete ? "No grounded results were found. This is a complete result." : "Grounded sources are ready for citation-only selection.", complete);
    };
    if (this.coordinator.publicJob(execution.jobId).status === "succeeded") {
      persistCandidates();
      return;
    }
    this.coordinator.commit(execution.jobId, expectedStudyVersion, () => {
      persistCandidates();
    });
  }

  private commitSynthesis(explorationId: string, execution: ProviderExecution, expectedStudyVersion: number, candidates: VerifiedCandidate[], synthesis: ResourceSynthesisProviderOutput, signal: AbortSignal): void {
    this.assertProviderJobActive(execution.jobId, signal);
    if (this.coordinator.publicJob(execution.jobId).status === "succeeded" && this.requireExploration(explorationId).is_complete) return;
    const candidateByCitation = new Map(candidates.map((candidate) => [candidate.citationId, candidate]));
    const selected = [
      ...(synthesis.recommendationCitationId ? [{
        citationId: synthesis.recommendationCitationId,
        role: "recommendation" as const,
        basis: "Selected from the server-verified citation-grounded result set for the confirmed objective and course level."
      }] : []),
      ...synthesis.alternativeCitationIds.map((citationId) => ({
        citationId,
        role: "alternative" as const,
        basis: "Retained as another server-verified citation-grounded result from the same bounded search."
      }))
    ];
    try {
      const exploration = this.requireExploration(explorationId);
      const prepared = selected.map((selection, position): ResourceRow => {
        const candidate = candidateByCitation.get(selection.citationId);
        if (!candidate) throw new Error("citation_allowlist_changed");
        return {
          id: this.ids.next(),
          objective_id: exploration.objective_id,
          normalized_url: candidate.normalizedUrl,
          title: candidate.title,
          source_label: candidate.sourceLabel,
          citation_id: candidate.citationId,
          availability: candidate.availability,
          availability_checked_at: candidate.availabilityCheckedAt,
          recommendation_basis: selection.basis,
          role: selection.role,
          position,
          resource_kind: candidate.kind,
          description: candidate.description
        };
      });
      this.buildPublicCollection({
        ...exploration,
        status: "complete",
        unavailable_reason: null,
        result_count: prepared.length,
        is_complete: 1,
        updated_at: this.clock.now().toISOString()
      }, prepared);
      this.coordinator.commit(execution.jobId, expectedStudyVersion, () => {
        this.sqlite.prepare("DELETE FROM resources WHERE exploration_id = ?").run(explorationId);
        const insert = this.sqlite.prepare(`INSERT INTO resources (id, study_id, objective_id, exploration_id, normalized_url, title, source_label, citation_id, availability, availability_checked_at, recommendation_basis, role, position, resource_kind, description, metadata_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        prepared.forEach((resource) => {
          insert.run(resource.id, exploration.study_id, resource.objective_id, explorationId, resource.normalized_url, resource.title, resource.source_label, resource.citation_id, resource.availability, resource.availability_checked_at, resource.recommendation_basis, resource.role, resource.position, resource.resource_kind, resource.description, JSON.stringify({ schemaVersion: "resource-private-metadata.v1" }), this.clock.now().toISOString());
        });
        this.setStatus(explorationId, "complete", null, selected.length === 0 ? "No resources were selected. This is a complete result." : "Grounded resources are ready. They do not count as learning evidence.", true, selected.length);
      });
    } catch (error) {
      if (this.coordinator.publicJob(execution.jobId).status === "running") {
        this.coordinator.rejectResult(execution.jobId, "resource_commit_preflight_failed");
      }
      throw error;
    }
  }

  private toPublicCollection(row: ExplorationRow): PublicResourceCollection {
    const status = this.effectiveStatus(row) as PublicResourceCollection["status"];
    const resources = status === "complete"
      ? this.sqlite.prepare("SELECT * FROM resources WHERE exploration_id = ? ORDER BY position, id").all(row.id) as ResourceRow[]
      : [];
    return this.buildPublicCollection(row, resources);
  }

  private buildPublicCollection(row: ExplorationRow, resources: ResourceRow[]): PublicResourceCollection {
    const status = this.effectiveStatus(row) as PublicResourceCollection["status"];
    const mapped = resources.map((resource): PublicGroundedResource => ({
      schemaVersion: "grounded-resource.v1",
      id: resource.id,
      objectiveId: resource.objective_id,
      citationId: resource.citation_id,
      kind: resource.resource_kind,
      title: resource.title,
      url: resource.normalized_url,
      sourceLabel: resource.source_label,
      availability: resource.availability,
      availabilityCheckedAt: resource.availability_checked_at,
      recommendationBasis: resource.recommendation_basis,
      reviewedMedia: this.reviewedMediaForUrl(resource.normalized_url),
      evidenceEligible: false
    }));
    return publicResourceCollectionSchema.parse({
      schemaVersion: "resource-collection.v1",
      collectionId: row.id,
      resumeBinding: isResumableCollectionStatus(status)
        ? { commandId: row.command_id, expectedStudyVersion: row.source_study_version }
        : null,
      studyId: row.study_id,
      objectiveId: row.objective_id,
      status,
      unavailableReason: status === "unavailable" ? row.unavailable_reason : null,
      recommendation: mapped.find((_, index) => resources[index]?.role === "recommendation") ?? null,
      alternatives: mapped.filter((_, index) => resources[index]?.role === "alternative").slice(0, 2),
      updatedAt: row.updated_at,
      evidenceEligible: false
    });
  }

  private effectiveStatus(row: ExplorationRow): string {
    if (terminalCollectionStatuses.has(row.status)) return row.status;
    if (row.source_study_version !== this.studyVersion(row.study_id)) return "canceled";
    const jobId = row.synthesis_job_id ?? row.search_job_id;
    if (!jobId) return row.status;
    const job = this.coordinator.publicJob(jobId);
    if (job.status === "awaiting_confirmation") return "awaiting_confirmation";
    if (job.status === "blocked_auth") return "blocked_auth";
    if (job.status === "unknown_outcome") return "unknown_outcome";
    if (job.status === "canceled" || job.status === "superseded") return "canceled";
    if (job.status === "failed") return "failed";
    return row.status;
  }

  private notRequested(studyId: string, objectiveId: string): PublicResourceCollection {
    return publicResourceCollectionSchema.parse({ schemaVersion: "resource-collection.v1", collectionId: null, resumeBinding: null, studyId, objectiveId, status: "not_requested", unavailableReason: null, recommendation: null, alternatives: [], updatedAt: this.clock.now().toISOString(), evidenceEligible: false });
  }

  private response(row: ExplorationRow): ResourceCollectionResponse {
    return resourceCollectionResponseSchema.parse({ studyVersion: this.studyVersion(row.study_id), collection: this.toPublicCollection(row) });
  }

  private fail(explorationId: string, message: string): ResourceCollectionResponse {
    this.setStatus(explorationId, "failed", null, message);
    return this.response(this.requireExploration(explorationId));
  }

  private createExploration(studyId: string, objective: ObjectiveContract, input: ResourceCollectionRequest): ExplorationRow {
    const now = this.clock.now().toISOString();
    const id = this.ids.next();
    const normalized = buildPrivacySafeResourceSearchInput({ studyId, objective });
    this.sqlite.prepare(`INSERT INTO resource_explorations (id, study_id, objective_id, command_id, source_study_version, status, unavailable_reason, normalized_topic, result_count, is_complete, public_message, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'searching', NULL, ?, 0, 0, ?, ?, ?)`)
      .run(id, studyId, objective.id, input.commandId, input.expectedStudyVersion, normalized.normalizedTopic, "Searching grounded sources. Instruction remains available.", now, now);
    return this.requireExploration(id);
  }

  private setStatus(explorationId: string, status: string, unavailableReason: string | null, message: string, complete = false, resultCount = 0): void {
    this.sqlite.prepare("UPDATE resource_explorations SET status = ?, unavailable_reason = ?, public_message = ?, is_complete = ?, result_count = ?, updated_at = ? WHERE id = ?")
      .run(status, unavailableReason, message, Number(complete), resultCount, this.clock.now().toISOString(), explorationId);
  }

  private bindJob(explorationId: string, stage: "search" | "synthesis", jobId: string): void {
    const column = stage === "search" ? "search_job_id" : "synthesis_job_id";
    this.sqlite.prepare(`UPDATE resource_explorations SET ${column} = ?, status = ?, updated_at = ? WHERE id = ?`)
      .run(jobId, stage === "search" ? "searching" : "synthesizing", this.clock.now().toISOString(), explorationId);
  }

  private cancelBoundJob(explorationId: string, stage: "search" | "synthesis"): void {
    const exploration = this.requireExploration(explorationId);
    const jobId = stage === "search" ? exploration.search_job_id : exploration.synthesis_job_id;
    if (jobId) this.coordinator.cancel(jobId);
  }

  private assertProviderJobActive(jobId: string, signal: AbortSignal): void {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const status = this.coordinator.publicJob(jobId).status;
    if (status === "canceled" || status === "superseded") throw new DOMException("Cancelled", "AbortError");
  }

  private byCommand(studyId: string, commandId: string): ExplorationRow | null {
    return this.sqlite.prepare("SELECT * FROM resource_explorations WHERE command_id = ? AND study_id = ?").get(commandId, studyId) as ExplorationRow | undefined ?? null;
  }

  private requireExploration(id: string): ExplorationRow {
    const row = this.sqlite.prepare("SELECT * FROM resource_explorations WHERE id = ?").get(id) as ExplorationRow | undefined;
    if (!row) throw new IntakeNotFoundError("resource_exploration");
    return row;
  }

  private currentObjective(studyId: string): ObjectiveContract | null {
    const assessment = this.sqlite.prepare(`SELECT o.contract_json
      FROM assessment_sessions s
      JOIN instruction_plans p ON p.id = s.instruction_plan_id
      JOIN objectives o ON o.id = s.objective_id
      JOIN source_revisions sr ON sr.id = p.source_revision_id
      WHERE s.study_id = ? AND s.status <> 'prerequisite_reset'
        AND p.superseded_at IS NULL AND o.superseded_at IS NULL AND sr.superseded_at IS NULL
      ORDER BY s.updated_at DESC, s.created_at DESC, s.rowid DESC LIMIT 1`).get(studyId) as { contract_json: string } | undefined;
    if (assessment) return objectiveContractSchema.parse(JSON.parse(assessment.contract_json));

    const instruction = this.sqlite.prepare(`SELECT o.contract_json
      FROM instruction_plans p
      JOIN objectives o ON o.id = p.objective_id
      JOIN source_revisions sr ON sr.id = p.source_revision_id
      WHERE p.study_id = ? AND p.superseded_at IS NULL AND o.superseded_at IS NULL AND sr.superseded_at IS NULL
      ORDER BY p.updated_at DESC, p.created_at DESC, p.rowid DESC LIMIT 1`).get(studyId) as { contract_json: string } | undefined;
    if (instruction) return objectiveContractSchema.parse(JSON.parse(instruction.contract_json));

    const row = this.sqlite.prepare("SELECT contract_json FROM objectives WHERE study_id = ? AND role = 'target' AND superseded_at IS NULL ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1").get(studyId) as { contract_json: string } | undefined;
    return row ? objectiveContractSchema.parse(JSON.parse(row.contract_json)) : null;
  }

  private requireObjective(studyId: string, objectiveId: string): ObjectiveContract {
    const row = this.sqlite.prepare("SELECT contract_json FROM objectives WHERE id = ? AND study_id = ? AND superseded_at IS NULL").get(objectiveId, studyId) as { contract_json: string } | undefined;
    if (!row) throw new IntakeNotFoundError("objective");
    return objectiveContractSchema.parse(JSON.parse(row.contract_json));
  }

  private rejectDuringPendingIndependentAssessment(studyId: string): void {
    if (this.hasPendingIndependentAssessmentResponse(studyId)) throw new IntakeConflictError("Resources stay hidden until the independent assessment response is complete.");
  }

  private hasPendingIndependentAssessmentResponse(studyId: string): boolean {
    return Boolean(this.sqlite.prepare(`SELECT 1
      FROM assessment_sessions s
      JOIN assessment_items ai ON ai.id = s.current_item_id AND ai.session_id = s.id
      JOIN instruction_plans p ON p.id = s.instruction_plan_id
      JOIN objectives o ON o.id = s.objective_id
      JOIN source_revisions sr ON sr.id = p.source_revision_id
      WHERE s.study_id = ? AND s.status <> 'prerequisite_reset'
        AND ai.status IN ('ready', 'needs_revision') AND ai.assistance_level = 'independent'
        AND p.superseded_at IS NULL AND o.superseded_at IS NULL AND sr.superseded_at IS NULL
      ORDER BY s.updated_at DESC, s.created_at DESC, s.rowid DESC LIMIT 1`).get(studyId));
  }

  private requireStudyVersion(studyId: string, expected: number): void {
    const actual = this.studyVersion(studyId);
    if (actual !== expected) throw new IntakeConflictError(`The study changed from version ${expected} to ${actual}. Refresh before searching resources.`);
  }

  private studyVersion(studyId: string): number {
    const row = this.sqlite.prepare("SELECT version FROM studies WHERE id = ? AND lifecycle <> 'deleted'").get(studyId) as { version: number } | undefined;
    if (!row) throw new IntakeNotFoundError("study");
    return Number(row.version);
  }
}

function isResumableCollectionStatus(status: PublicResourceCollection["status"]): boolean {
  return ["awaiting_confirmation", "searching", "synthesizing", "blocked_auth", "unknown_outcome"].includes(status);
}

function candidatesAreGrounded(output: ResourceSearchProviderOutput): boolean {
  const sources = new Set(output.consultedSources.map((source) => comparableUrl(source.url)));
  return output.candidates.every((candidate) => sources.has(comparableUrl(candidate.url)));
}

function comparableUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    if (url.port === "443") url.port = "";
    url.hostname = url.hostname.toLowerCase();
    return url.href;
  } catch { return "invalid"; }
}

function isYouTubeHost(hostname: string): boolean {
  return ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtube-nocookie.com"].includes(hostname.toLowerCase());
}

function resolveReviewedMediaForUrl(normalizedUrl: string): PublicReviewedMedia | null {
  try {
    return reviewedMediaResolver.resolveYouTubeReview(normalizeYouTubeUrl(normalizedUrl));
  } catch {
    return null;
  }
}

function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new ExternalUrlPolicyError("request_aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      cleanup();
      reject(new ExternalUrlPolicyError("request_aborted"));
    };
    const cleanup = (): void => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => { cleanup(); resolve(value); },
      (error: unknown) => { cleanup(); reject(error); }
    );
  });
}
