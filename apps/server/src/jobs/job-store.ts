import type Database from "better-sqlite3";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";

export type EnqueueJob = {
  studyId: string;
  studyVersion: number;
  operationKey: string;
  jobKind: string;
  payload: unknown;
  effectiveConfig: unknown;
  promptVersion: string;
  schemaVersion: string;
  sourceEntityIds: string[];
  credentialFingerprint?: string | null;
};

export class DurableJobStore {
  constructor(private readonly sqlite: Database.Database, private readonly ids: IdGenerator, private readonly clock: Clock) {}

  enqueueOutbox(job: EnqueueJob): string {
    const id = this.ids.next();
    this.sqlite.prepare(
      "INSERT OR IGNORE INTO outbox (id, study_id, study_version, operation_key, job_kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(id, job.studyId, job.studyVersion, job.operationKey, job.jobKind, JSON.stringify({ payload: job.payload, effectiveConfig: job.effectiveConfig, promptVersion: job.promptVersion, schemaVersion: job.schemaVersion, sourceEntityIds: job.sourceEntityIds, credentialFingerprint: job.credentialFingerprint ?? null }), this.clock.now().toISOString());
    return id;
  }

  materializeOutbox(): number {
    return this.sqlite.transaction(() => {
      const rows = this.sqlite.prepare("SELECT * FROM outbox WHERE dispatched_at IS NULL ORDER BY created_at").all() as Array<Record<string, unknown>>;
      let count = 0;
      for (const row of rows) {
        const envelope = JSON.parse(String(row.payload_json)) as { payload: unknown; effectiveConfig: unknown; promptVersion: string; schemaVersion: string; sourceEntityIds: string[]; credentialFingerprint?: string | null };
        const inserted = this.sqlite.prepare(
          "INSERT OR IGNORE INTO jobs (id, study_id, operation_key, status, attempts, effective_config_json, prompt_version, schema_version, source_entity_ids_json, credential_fingerprint, created_at, updated_at) VALUES (?, ?, ?, 'queued', 0, ?, ?, ?, ?, ?, ?, ?)"
        ).run(this.ids.next(), row.study_id, row.operation_key, JSON.stringify(envelope.effectiveConfig), envelope.promptVersion, envelope.schemaVersion, JSON.stringify(envelope.sourceEntityIds), envelope.credentialFingerprint ?? null, row.created_at, this.clock.now().toISOString());
        this.sqlite.prepare("UPDATE outbox SET dispatched_at = ? WHERE id = ?").run(this.clock.now().toISOString(), row.id);
        count += inserted.changes;
      }
      return count;
    }).immediate();
  }

  leaseNext(workerId: string, leaseMilliseconds = 30_000): { id: string; status: string } | null {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.prepare("SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
      if (!row) return null;
      const expiresAt = new Date(this.clock.now().getTime() + leaseMilliseconds).toISOString();
      this.sqlite.prepare("UPDATE jobs SET status = 'leased', lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'")
        .run(workerId, expiresAt, this.clock.now().toISOString(), row.id);
      return { id: row.id, status: "leased" };
    }).immediate();
  }

  leaseOperation(operationKey: string, workerId: string, leaseMilliseconds = 30_000): { id: string; status: string } | null {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.prepare("SELECT id FROM jobs WHERE operation_key = ? AND status = 'queued'").get(operationKey) as { id: string } | undefined;
      if (!row) return null;
      const expiresAt = new Date(this.clock.now().getTime() + leaseMilliseconds).toISOString();
      const updated = this.sqlite.prepare("UPDATE jobs SET status = 'leased', lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'")
        .run(workerId, expiresAt, this.clock.now().toISOString(), row.id);
      return updated.changes === 1 ? { id: row.id, status: "leased" } : null;
    }).immediate();
  }

  heartbeat(jobId: string, workerId: string, leaseMilliseconds = 30_000): boolean {
    const now = this.clock.now();
    const result = this.sqlite.prepare("UPDATE jobs SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'leased' AND lease_owner = ?")
      .run(now.toISOString(), new Date(now.getTime() + leaseMilliseconds).toISOString(), now.toISOString(), jobId, workerId);
    return result.changes === 1;
  }

  beginDispatch(jobId: string, workerId: string): boolean {
    const result = this.sqlite.prepare("UPDATE jobs SET status = 'dispatching', dispatch_started_at = ?, updated_at = ? WHERE id = ? AND status = 'leased' AND lease_owner = ?")
      .run(this.clock.now().toISOString(), this.clock.now().toISOString(), jobId, workerId);
    return result.changes === 1;
  }

  requestCancellation(jobId: string): string {
    const row = this.sqlite.prepare("SELECT status FROM jobs WHERE id = ?").get(jobId) as { status: string } | undefined;
    if (!row) return "not_found";
    const next = row.status === "dispatching" ? "cancel_requested" : ["queued", "leased"].includes(row.status) ? "cancelled" : row.status;
    this.sqlite.prepare("UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?").run(next, this.clock.now().toISOString(), jobId);
    return next;
  }

  complete(jobId: string, resultStudyVersion: number): string {
    const row = this.sqlite.prepare("SELECT j.status, o.study_version, s.version AS current_version FROM jobs j JOIN outbox o ON o.operation_key = j.operation_key JOIN studies s ON s.id = j.study_id WHERE j.id = ?")
      .get(jobId) as { status: string; study_version: number; current_version: number } | undefined;
    if (!row) return "not_found";
    const next = row.status === "cancel_requested" ? "cancelled" : row.study_version !== resultStudyVersion || row.current_version !== resultStudyVersion ? "superseded" : "succeeded";
    this.sqlite.prepare("UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?").run(next, this.clock.now().toISOString(), jobId);
    return next;
  }

  markFailed(jobId: string, publicError: { code: string; message: string }): void {
    this.sqlite.prepare("UPDATE jobs SET status = 'failed', public_error_json = ?, updated_at = ? WHERE id = ? AND status IN ('dispatching', 'leased')")
      .run(JSON.stringify(publicError), this.clock.now().toISOString(), jobId);
  }

  markUnknownProviderOutcome(jobId: string): void {
    this.sqlite.prepare("UPDATE jobs SET status = 'unknown_provider_outcome', updated_at = ? WHERE id = ? AND status IN ('dispatching', 'cancel_requested')")
      .run(this.clock.now().toISOString(), jobId);
  }

  recoverAfterRestart(currentCredentialFingerprint: string | null = null): { requeued: number; uncertain: number; blockedAuth: number } {
    const now = this.clock.now().toISOString();
    const uncertain = this.sqlite.prepare("UPDATE jobs SET status = 'unknown_provider_outcome', updated_at = ? WHERE status IN ('dispatching', 'cancel_requested')").run(now).changes;
    const requeued = this.sqlite.prepare("UPDATE jobs SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE status = 'leased' AND lease_expires_at <= ?").run(now, now).changes;
    let blockedAuth = 0;
    const candidates = this.sqlite.prepare("SELECT id, effective_config_json, credential_fingerprint FROM jobs WHERE status IN ('queued', 'leased')").all() as Array<{ id: string; effective_config_json: string; credential_fingerprint: string | null }>;
    for (const candidate of candidates) {
      const configuration = JSON.parse(candidate.effective_config_json) as { provider?: string };
      if (configuration.provider === "openai" && (!candidate.credential_fingerprint || candidate.credential_fingerprint !== currentCredentialFingerprint)) {
        blockedAuth += this.sqlite.prepare("UPDATE jobs SET status = 'blocked_auth', lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status IN ('queued', 'leased')")
          .run(now, candidate.id).changes;
      }
    }
    return { requeued, uncertain, blockedAuth };
  }

  resumeBlockedAuth(credentialFingerprint: string): number {
    return this.sqlite.prepare("UPDATE jobs SET status = 'queued', updated_at = ? WHERE status = 'blocked_auth' AND credential_fingerprint = ?")
      .run(this.clock.now().toISOString(), credentialFingerprint).changes;
  }

  status(jobId: string): string | null {
    return (this.sqlite.prepare("SELECT status FROM jobs WHERE id = ?").get(jobId) as { status: string } | undefined)?.status ?? null;
  }
}
