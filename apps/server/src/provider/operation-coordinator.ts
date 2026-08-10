import type Database from "better-sqlite3";
import {
  effectiveModelConfigurationSchema,
  publicProviderAuthorizationChallengeSchema,
  publicProviderJobSchema,
  type EffectiveModelConfiguration,
  type PublicProviderAuthorizationChallenge,
  type PublicProviderJob,
  type PublicProviderJobStatus
} from "@atlas/contracts";
import { requiresExplicitConfirmation, supportsOperationConfiguration } from "@atlas/model-catalog";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import type { Clock, IdGenerator, OpenAIGateway, ProviderDispatchHooks } from "../infrastructure/ports.js";
import { ProConfirmationError, ProConfirmationService, type ProConfirmationBinding } from "../security/pro-confirmation.js";
import { ProviderGatewayError, UnknownProviderOutcomeError } from "./provider-errors.js";
import { getOperationDefinition, type ProviderOperationKind } from "./operation-registry.js";

export type EnqueueProviderOperation = {
  studyId: string;
  sourceVersion: number;
  operationKey: string;
  operationKind: ProviderOperationKind;
  input: unknown;
  effectiveConfig: EffectiveModelConfiguration;
  credentialFingerprint?: string | null;
  predecessorJobId?: string | null;
};

export type ProviderExecution<T = unknown> = {
  jobId: string;
  output: T;
  receiptId: string;
  reusedReceipt: boolean;
};

export type SelectedProviderJobCallback = (jobId: string) => void;

type OperationRow = {
  job_id: string;
  study_id: string;
  operation_key: string;
  operation_kind: ProviderOperationKind;
  source_version: number;
  input_json: string;
  output_json: string | null;
  receipt_id: string | null;
  dispatch_phase: string;
  effective_config_json: string;
  credential_fingerprint: string | null;
  status: string;
};

export class ProviderOperationCoordinator {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly pendingSupersessions = new Set<string>();
  private commitParticipants: Set<string> | null = null;
  private commitDepth = 0;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly fixtureGateway: OpenAIGateway,
    private readonly liveGateway: OpenAIGateway,
    private readonly confirmations: ProConfirmationService,
    private readonly currentApiKey: () => string | null
  ) {}

  enqueue(input: EnqueueProviderOperation): PublicProviderJob {
    const definition = getOperationDefinition(input.operationKind);
    const validatedInput = definition.inputSchema.parse(input.input);
    const configuration = effectiveModelConfigurationSchema.parse(input.effectiveConfig);
    if (input.operationKind === "resource_search" && configuration.provider === "openai" && !supportsOperationConfiguration(input.operationKind, configuration.model)) {
      throw new ProviderGatewayError("web_search_unsupported");
    }
    const existing = this.rowByOperationKey(input.operationKey);
    if (existing) return this.publicJob(existing.job_id);
    const work = () => {
      const duplicate = this.rowByOperationKey(input.operationKey);
      if (duplicate) return duplicate.job_id;
      const now = this.clock.now().toISOString();
      const jobId = this.ids.next();
      const outboxId = this.ids.next();
      const status = definition.proPolicy === "model_confirmation_policy" && requiresExplicitConfirmation(configuration.model, configuration.mode) ? "awaiting_confirmation" : "queued";
      this.sqlite.prepare(
        "INSERT INTO jobs (id, study_id, operation_key, operation_kind, predecessor_job_id, status, attempts, effective_config_json, prompt_version, schema_version, source_entity_ids_json, credential_fingerprint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)"
      ).run(jobId, input.studyId, input.operationKey, input.operationKind, input.predecessorJobId ?? null, status, JSON.stringify(configuration), definition.promptVersion, definition.schemaVersion, JSON.stringify(sourceEntityIds(validatedInput)), input.credentialFingerprint ?? null, now, now);
      this.sqlite.prepare(
        "INSERT INTO provider_operations (job_id, study_id, operation_key, operation_kind, source_version, input_json, prompt_version, schema_version, allowed_tools_json, privacy_classification, dispatch_phase, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pre_dispatch', ?, ?)"
      ).run(jobId, input.studyId, input.operationKey, input.operationKind, input.sourceVersion, JSON.stringify(validatedInput), definition.promptVersion, definition.schemaVersion, JSON.stringify(definition.allowedTools), definition.privacyClassification, now, now);
      this.sqlite.prepare(
        "INSERT INTO outbox (id, study_id, study_version, operation_key, job_kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(outboxId, input.studyId, input.sourceVersion, input.operationKey, input.operationKind, JSON.stringify({ jobId }), now);
      this.recordJobEvent(jobId);
      return jobId;
    };
    const jobId = this.sqlite.inTransaction ? work() : this.sqlite.transaction(work).immediate();
    return this.publicJob(jobId);
  }

  async execute<T = unknown>(
    input: EnqueueProviderOperation & { confirmationNonce?: string | null },
    signal = new AbortController().signal,
    onSelectedJob?: SelectedProviderJobCallback
  ): Promise<ProviderExecution<T>> {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    let row = this.selectExecutionJob(input, onSelectedJob);
    if (row.status === "awaiting_confirmation") {
      if (!input.confirmationNonce) throw new ProviderAuthorizationRequiredError(this.issueAuthorization(row));
      try { this.authorize(row, input.confirmationNonce); }
      catch (error) {
        if (error instanceof ProConfirmationError) throw new ProviderAuthorizationRequiredError(this.issueAuthorization(row));
        throw error;
      }
      row = this.requireOperation(row.job_id);
    }
    if (row.status === "unknown_outcome" || row.status === "unknown_provider_outcome") throw new UnknownProviderOutcomeError();
    if (["failed", "canceled", "cancelled", "superseded"].includes(row.status)) throw new ProviderOperationUnavailableError(row.status);
    if (row.output_json && row.receipt_id) {
      if (["queued", "blocked_auth"].includes(row.status)) {
        if (!this.transition(row.job_id, [row.status], "running")) throw new ProviderOperationBusyError(row.job_id);
        row = this.requireOperation(row.job_id);
      }
      if (!["running", "succeeded"].includes(row.status)) throw new ProviderOperationUnavailableError(row.status);
      if (!row.output_json || !row.receipt_id) throw new ProviderOperationUnavailableError("receipt_lost_during_resume");
      const definition = getOperationDefinition(row.operation_kind);
      return { jobId: row.job_id, output: definition.outputSchema.parse(JSON.parse(row.output_json)) as T, receiptId: row.receipt_id, reusedReceipt: true };
    }
    if (row.status === "blocked_auth") {
      if (!this.hasMatchingCredential(row)) throw new ProviderGatewayError("authentication_required");
      this.transition(row.job_id, ["blocked_auth"], "queued");
      row = this.requireOperation(row.job_id);
    }
    if (row.status === "succeeded") throw new ProviderOperationUnavailableError("succeeded_without_output");
    if (row.status !== "queued") throw new ProviderOperationBusyError(row.job_id);
    if (!this.transition(row.job_id, ["queued"], "running", { incrementAttempts: true })) throw new ProviderOperationBusyError(row.job_id);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    this.activeControllers.set(row.job_id, controller);
    const hooks: ProviderDispatchHooks = {
      onUploadBoundary: () => this.markDispatchPhase(row.job_id, "upload_started"),
      onInferenceBoundary: () => this.markDispatchPhase(row.job_id, "inference_started")
    };
    try {
      row = this.requireOperation(row.job_id);
      if (row.effective_config_json && effectiveModelConfigurationSchema.parse(JSON.parse(row.effective_config_json)).provider === "openai" && !this.hasMatchingCredential(row)) {
        this.transition(row.job_id, ["running"], "blocked_auth");
        throw new ProviderGatewayError("authentication_required");
      }
      const configuration = effectiveModelConfigurationSchema.parse(JSON.parse(row.effective_config_json));
      const gateway = configuration.provider === "openai" ? this.liveGateway : this.fixtureGateway;
      const definition = getOperationDefinition(row.operation_kind);
      const validatedInput = definition.inputSchema.parse(JSON.parse(row.input_json));
      const result = await gateway.dispatch({
        operationKey: row.operation_key,
        operationKind: row.operation_kind,
        studyId: row.study_id,
        effectiveConfig: configuration,
        payload: definition.buildRequest(validatedInput)
      }, controller.signal, hooks);
      const output = definition.outputSchema.parse(result.output);
      const saved = this.sqlite.transaction(() => {
        const current = this.requireOperation(row.job_id);
        if (current.status !== "running") return false;
        const now = this.clock.now().toISOString();
        this.sqlite.prepare("UPDATE provider_operations SET output_json = ?, receipt_id = ?, dispatch_phase = 'provider_received', updated_at = ? WHERE job_id = ?")
          .run(JSON.stringify(output), result.receiptId, now, row.job_id);
        return true;
      }).immediate();
      if (!saved) throw new DOMException("Cancelled", "AbortError");
      return { jobId: row.job_id, output: output as T, receiptId: result.receiptId, reusedReceipt: false };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        this.transition(row.job_id, ["queued", "running"], "canceled", { finish: true });
        throw error;
      }
      if (error instanceof UnknownProviderOutcomeError) {
        const phase = this.requireOperation(row.job_id).dispatch_phase;
        this.sqlite.prepare("UPDATE provider_operations SET unknown_cleanup_possible = ?, updated_at = ? WHERE job_id = ?")
          .run(phase === "upload_started" ? 1 : 0, this.clock.now().toISOString(), row.job_id);
        this.transition(row.job_id, ["running"], "unknown_outcome", { finish: true });
        throw error;
      }
      if (error instanceof ProviderGatewayError && error.code === "authentication_required") {
        this.transition(row.job_id, ["queued", "running"], "blocked_auth");
        throw error;
      }
      const publicError = error instanceof ProviderGatewayError
        ? { code: error.code, message: error.publicMessage }
        : { code: "provider_failed", message: "The provider operation failed." };
      this.sqlite.prepare("UPDATE jobs SET public_error_json = ? WHERE id = ?").run(JSON.stringify(publicError), row.job_id);
      this.transition(row.job_id, ["running"], "failed", { finish: true });
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      this.activeControllers.delete(row.job_id);
    }
  }

  markSucceeded(jobId: string): PublicProviderJob {
    this.transition(jobId, ["running"], "succeeded", { finish: true });
    return this.publicJob(jobId);
  }

  commit<T>(jobId: string, expectedStudyVersion: number, commitCanonicalState: () => T): T {
    if (this.sqlite.inTransaction && this.commitDepth === 0) throw new ProviderOperationUnavailableError("commit_requires_coordinator_transaction");
    const isRootCommit = this.commitDepth === 0;
    if (isRootCommit) this.commitParticipants = new Set<string>();
    let supersedeAfterRollback = false;
    let completed = false;
    this.commitDepth += 1;
    try {
      const result = this.sqlite.transaction(() => {
        const operation = this.requireOperation(jobId);
        const currentVersion = Number((this.sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(operation.study_id) as { version: number } | undefined)?.version ?? -1);
        if (currentVersion !== expectedStudyVersion) {
          supersedeAfterRollback = true;
          throw new ProviderStaleResultError(expectedStudyVersion, currentVersion);
        }
        if (!operation.output_json || !operation.receipt_id || operation.status !== "running") throw new ProviderOperationUnavailableError("result_not_ready_for_commit");
        this.commitParticipants?.add(jobId);
        supersedeAfterRollback = true;
        const committed = commitCanonicalState();
        if (!this.transition(jobId, ["running"], "succeeded", { finish: true })) {
          throw new ProviderOperationUnavailableError("commit_state_changed");
        }
        return committed;
      }).immediate();
      supersedeAfterRollback = false;
      completed = true;
      return result;
    } catch (error) {
      if (supersedeAfterRollback) {
        this.pendingSupersessions.add(jobId);
      }
      throw error;
    } finally {
      this.commitDepth -= 1;
      if (isRootCommit) {
        if (!completed) {
          for (const participantJobId of this.commitParticipants ?? []) this.pendingSupersessions.add(participantJobId);
        }
        this.commitParticipants = null;
      }
      if (this.commitDepth === 0) this.flushPendingSupersessions();
    }
  }

  markSuperseded(jobId: string): PublicProviderJob {
    this.transition(jobId, ["queued", "awaiting_confirmation", "running", "blocked_auth"], "superseded", { finish: true });
    return this.publicJob(jobId);
  }

  rejectResult(jobId: string, code = "provider_schema_invalid"): PublicProviderJob {
    const publicError = { code, message: "The generated result did not meet the app's local requirements." };
    this.sqlite.prepare("UPDATE jobs SET public_error_json = ? WHERE id = ? AND status = 'running'").run(JSON.stringify(publicError), jobId);
    this.transition(jobId, ["running"], "failed", { finish: true });
    return this.publicJob(jobId);
  }

  cancel(jobId: string): PublicProviderJob {
    this.activeControllers.get(jobId)?.abort();
    this.transition(jobId, ["queued", "awaiting_confirmation", "running", "blocked_auth"], "canceled", { finish: true });
    return this.publicJob(jobId);
  }

  cancelStudy(studyId: string): number {
    const jobs = this.sqlite.prepare("SELECT id FROM jobs WHERE study_id = ? AND status IN ('queued', 'awaiting_confirmation', 'running', 'blocked_auth', 'leased', 'dispatching')")
      .all(studyId) as Array<{ id: string }>;
    for (const job of jobs) {
      this.activeControllers.get(job.id)?.abort();
      this.transition(job.id, ["queued", "awaiting_confirmation", "running", "blocked_auth", "leased", "dispatching"], "canceled", { finish: true });
    }
    return jobs.length;
  }

  retryUnknown(jobId: string, commandId?: string): PublicProviderJob {
    const prior = this.requireOperation(jobId);
    if (!["unknown_outcome", "unknown_provider_outcome"].includes(prior.status)) throw new ProviderOperationUnavailableError(prior.status);
    const existingSuccessor = this.retrySuccessor(prior.job_id);
    if (existingSuccessor) return this.publicJob(existingSuccessor.job_id);
    const configuration = effectiveModelConfigurationSchema.parse(JSON.parse(prior.effective_config_json));
    return this.enqueue({
      studyId: prior.study_id,
      sourceVersion: prior.source_version,
      operationKey: `${prior.operation_key}:retry:${commandId ?? this.ids.next()}`,
      operationKind: prior.operation_kind,
      input: JSON.parse(prior.input_json),
      effectiveConfig: configuration,
      credentialFingerprint: configuration.provider === "openai" ? prior.credential_fingerprint : null,
      predecessorJobId: prior.job_id
    });
  }

  recoverAfterRestart(): { requeued: number; uncertain: number; blockedAuth: number; receiptReady: number } {
    const now = this.clock.now().toISOString();
    const receiptReady = this.sqlite.prepare("UPDATE jobs SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id IN (SELECT job_id FROM provider_operations WHERE output_json IS NOT NULL AND receipt_id IS NOT NULL) AND status = 'running'").run(now).changes;
    const requeued = this.sqlite.prepare("UPDATE jobs SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id IN (SELECT job_id FROM provider_operations WHERE dispatch_phase = 'pre_dispatch' AND output_json IS NULL) AND status = 'running'").run(now).changes;
    const uncertain = this.sqlite.prepare("UPDATE jobs SET status = 'unknown_outcome', finished_at = ?, updated_at = ? WHERE id IN (SELECT job_id FROM provider_operations WHERE dispatch_phase IN ('upload_started', 'inference_started') AND output_json IS NULL) AND status = 'running'").run(now, now).changes;
    let blockedAuth = 0;
    const rows = this.sqlite.prepare("SELECT po.job_id FROM provider_operations po JOIN jobs j ON j.id = po.job_id WHERE j.status = 'queued' AND (po.output_json IS NULL OR po.receipt_id IS NULL)").all() as Array<{ job_id: string }>;
    for (const candidate of rows) {
      const row = this.requireOperation(candidate.job_id);
      const configuration = effectiveModelConfigurationSchema.parse(JSON.parse(row.effective_config_json));
      if (configuration.provider === "openai" && !this.hasMatchingCredential(row)) {
        blockedAuth += this.transition(row.job_id, ["queued"], "blocked_auth") ? 1 : 0;
      }
    }
    for (const row of this.sqlite.prepare("SELECT job_id FROM provider_operations WHERE job_id IN (SELECT id FROM jobs WHERE updated_at = ?)").all(now) as Array<{ job_id: string }>) this.recordJobEvent(row.job_id);
    return { requeued, uncertain, blockedAuth, receiptReady };
  }

  resumeBlockedAuth(fingerprint: string): number {
    this.sqlite.prepare("UPDATE jobs SET credential_fingerprint = ? WHERE status = 'blocked_auth' AND credential_fingerprint IS NULL AND id IN (SELECT job_id FROM provider_operations WHERE dispatch_phase = 'pre_dispatch')")
      .run(fingerprint);
    const rows = this.sqlite.prepare("SELECT id FROM jobs WHERE status = 'blocked_auth' AND credential_fingerprint = ?").all(fingerprint) as Array<{ id: string }>;
    for (const row of rows) this.transition(row.id, ["blocked_auth"], "queued");
    return rows.length;
  }

  listPublicJobs(studyId: string): PublicProviderJob[] {
    const rows = this.sqlite.prepare("SELECT id FROM jobs WHERE study_id = ? ORDER BY created_at, id").all(studyId) as Array<{ id: string }>;
    return rows.flatMap((row) => {
      try { return [this.publicJob(row.id)]; }
      catch { return []; }
    });
  }

  publicJob(jobId: string): PublicProviderJob {
    const row = this.sqlite.prepare("SELECT j.*, COALESCE(NULLIF(j.operation_kind, 'legacy_operation'), (SELECT o.job_kind FROM outbox o WHERE o.operation_key = j.operation_key LIMIT 1)) AS public_operation_kind FROM jobs j WHERE j.id = ?").get(jobId) as Record<string, unknown> | undefined;
    if (!row) throw new ProviderOperationUnavailableError("not_found");
    const error = row.public_error_json ? safePublicError(String(row.public_error_json)) : null;
    return publicProviderJobSchema.parse({
      id: row.id,
      studyId: row.study_id,
      operationKind: row.public_operation_kind,
      status: toPublicStatus(String(row.status)),
      predecessorJobId: row.predecessor_job_id ?? null,
      possibleDuplicateCost: Boolean(row.predecessor_job_id),
      error,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    });
  }

  private issueAuthorization(row: OperationRow): PublicProviderAuthorizationChallenge {
    const configuration = effectiveModelConfigurationSchema.parse(JSON.parse(row.effective_config_json));
    const binding = bindingFor(row, configuration);
    const challenge = this.confirmations.issue(binding);
    return publicProviderAuthorizationChallengeSchema.parse({
      jobId: row.job_id,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      operationKind: row.operation_kind,
      model: configuration.model,
      effort: configuration.effort,
      mode: "pro",
      catalogRevision: configuration.catalogRevision,
      possibleDuplicateCost: Boolean(this.publicJob(row.job_id).predecessorJobId)
    });
  }

  private authorize(row: OperationRow, nonce: string): void {
    const configuration = effectiveModelConfigurationSchema.parse(JSON.parse(row.effective_config_json));
    const binding = bindingFor(row, configuration);
    this.confirmations.validate(nonce, binding);
    const authorization = {
      jobId: row.job_id,
      studyId: row.study_id,
      sourceVersion: row.source_version,
      operationKind: row.operation_kind,
      model: configuration.model,
      effort: configuration.effort,
      mode: configuration.mode,
      catalogRevision: configuration.catalogRevision,
      authorizedAt: this.clock.now().toISOString()
    };
    const persist = () => {
      const saved = this.sqlite.prepare("UPDATE provider_operations SET authorization_json = ?, updated_at = ? WHERE job_id = ? AND authorization_json IS NULL")
        .run(JSON.stringify(authorization), authorization.authorizedAt, row.job_id);
      if (saved.changes !== 1) throw new ProviderOperationUnavailableError("authorization_already_stored");
      const queued = this.sqlite.prepare("UPDATE jobs SET authorized_at = ?, status = 'queued', updated_at = ? WHERE id = ? AND status = 'awaiting_confirmation'")
        .run(authorization.authorizedAt, authorization.authorizedAt, row.job_id);
      if (queued.changes !== 1) throw new ProviderOperationUnavailableError("authorization_state_changed");
      this.recordJobEvent(row.job_id);
    };
    if (this.sqlite.inTransaction) persist();
    else this.sqlite.transaction(persist).immediate();
    this.confirmations.consume(nonce, binding);
  }

  private hasMatchingCredential(row: OperationRow): boolean {
    const key = this.currentApiKey();
    return Boolean(key && row.credential_fingerprint && credentialFingerprint(key!) === row.credential_fingerprint);
  }

  private rowByOperationKey(operationKey: string): OperationRow | null {
    const row = this.sqlite.prepare("SELECT po.*, j.status, j.effective_config_json, j.credential_fingerprint FROM provider_operations po JOIN jobs j ON j.id = po.job_id WHERE po.operation_key = ?").get(operationKey) as OperationRow | undefined;
    return row ?? null;
  }

  private selectExecutionJob(input: EnqueueProviderOperation, onSelectedJob?: SelectedProviderJobCallback): OperationRow {
    const select = () => {
      const job = this.enqueue(input);
      const original = this.requireOperation(job.id);
      const selected = ["unknown_outcome", "unknown_provider_outcome"].includes(original.status)
        ? this.retrySuccessor(original.job_id) ?? original
        : original;
      onSelectedJob?.(selected.job_id);
      return selected.job_id;
    };
    const selectedJobId = this.sqlite.inTransaction ? select() : this.sqlite.transaction(select).immediate();
    return this.requireOperation(selectedJobId);
  }

  private requireOperation(jobId: string): OperationRow {
    const row = this.sqlite.prepare("SELECT po.*, j.status, j.effective_config_json, j.credential_fingerprint FROM provider_operations po JOIN jobs j ON j.id = po.job_id WHERE po.job_id = ?").get(jobId) as OperationRow | undefined;
    if (!row) throw new ProviderOperationUnavailableError("not_found");
    return row;
  }

  private retrySuccessor(predecessorJobId: string): OperationRow | null {
    const row = this.sqlite.prepare("SELECT po.*, j.status, j.effective_config_json, j.credential_fingerprint FROM provider_operations po JOIN jobs j ON j.id = po.job_id WHERE j.predecessor_job_id = ? ORDER BY j.created_at DESC, j.id DESC LIMIT 1")
      .get(predecessorJobId) as OperationRow | undefined;
    return row ?? null;
  }

  private markDispatchPhase(jobId: string, phase: "upload_started" | "inference_started"): void {
    this.sqlite.prepare("UPDATE provider_operations SET dispatch_phase = ?, updated_at = ? WHERE job_id = ? AND dispatch_phase <> 'provider_received'")
      .run(phase, this.clock.now().toISOString(), jobId);
  }

  private flushPendingSupersessions(): void {
    const pending = [...this.pendingSupersessions];
    this.pendingSupersessions.clear();
    for (const jobId of pending) {
      try { this.markSuperseded(jobId); } catch { /* Preserve the canonical commit result or error. */ }
    }
  }

  private transition(jobId: string, from: string[], to: string, options: { incrementAttempts?: boolean; finish?: boolean } = {}): boolean {
    if (from.length === 0) return false;
    const update = () => {
      const now = this.clock.now().toISOString();
      const placeholders = from.map(() => "?").join(", ");
      const result = this.sqlite.prepare(`UPDATE jobs SET status = ?, attempts = attempts + ?, finished_at = ?, updated_at = ? WHERE id = ? AND status IN (${placeholders})`)
        .run(to, options.incrementAttempts ? 1 : 0, options.finish ? now : null, now, jobId, ...from);
      if (result.changes !== 1) return false;
      if (to === "running") this.sqlite.prepare("UPDATE outbox SET dispatched_at = COALESCE(dispatched_at, ?) WHERE operation_key = (SELECT operation_key FROM jobs WHERE id = ?)").run(now, jobId);
      this.recordJobEvent(jobId);
      return true;
    };
    return this.sqlite.inTransaction ? update() : this.sqlite.transaction(update).immediate();
  }

  private recordJobEvent(jobId: string): void {
    const job = this.publicJob(jobId);
    const studyVersion = Number((this.sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(job.studyId) as { version: number }).version);
    this.sqlite.prepare("INSERT INTO public_stream_events (study_id, study_version, kind, public_payload_json, job_id, occurred_at) VALUES (?, ?, 'provider_job', ?, ?, ?)")
      .run(job.studyId, studyVersion, JSON.stringify(job), jobId, this.clock.now().toISOString());
  }
}

export class ProviderAuthorizationRequiredError extends Error {
  readonly code = "pro_confirmation_required" as const;
  constructor(readonly challenge: PublicProviderAuthorizationChallenge) {
    super("Confirm this exact Pro operation before it runs.");
    this.name = "ProviderAuthorizationRequiredError";
  }
}

export class ProviderOperationBusyError extends Error {
  readonly code = "provider_operation_busy" as const;
  constructor(readonly jobId: string) { super("The provider operation is already running."); this.name = "ProviderOperationBusyError"; }
}

export class ProviderOperationUnavailableError extends Error {
  readonly code = "provider_operation_unavailable" as const;
  constructor(readonly status: string) { super(`The provider operation cannot run from ${status}.`); this.name = "ProviderOperationUnavailableError"; }
}

export class ProviderStaleResultError extends Error {
  readonly code = "stale_provider_result" as const;
  constructor(readonly expectedVersion: number, readonly actualVersion: number) {
    super("The study changed before this provider result could be committed.");
    this.name = "ProviderStaleResultError";
  }
}

function bindingFor(row: OperationRow, configuration: EffectiveModelConfiguration): ProConfirmationBinding {
  return {
    jobId: row.job_id,
    studyId: row.study_id,
    sourceVersion: row.source_version,
    operationKind: row.operation_kind,
    model: configuration.model,
    effort: configuration.effort,
    mode: "pro",
    catalogRevision: configuration.catalogRevision
  };
}

function sourceEntityIds(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  const candidate = input as Record<string, unknown>;
  return [candidate.sourceRevisionId, candidate.objective && typeof candidate.objective === "object" ? (candidate.objective as Record<string, unknown>).id : null, candidate.itemId, candidate.taskId, candidate.planId, candidate.parentStepId, candidate.assessmentId]
    .filter((value): value is string => typeof value === "string");
}

export function toPublicStatus(status: string): PublicProviderJobStatus {
  if (["leased", "dispatching", "running"].includes(status)) return "running";
  if (["cancel_requested", "cancelled", "canceled"].includes(status)) return "canceled";
  if (["unknown_provider_outcome", "unknown_outcome"].includes(status)) return "unknown_outcome";
  if (["queued", "awaiting_confirmation", "succeeded", "failed", "blocked_auth", "superseded"].includes(status)) return status as PublicProviderJobStatus;
  return "failed";
}

function safePublicError(value: string): { code: string; message: string } | null {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return typeof parsed.code === "string" && typeof parsed.message === "string"
      ? { code: parsed.code.slice(0, 80), message: parsed.message.slice(0, 500) }
      : null;
  } catch { return null; }
}
