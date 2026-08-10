import type Database from "better-sqlite3";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";

export type RemoteCleanupReason = "credential_unavailable" | "remote_delete_failed" | "raced_upload_delete_failed";

export class RemoteCleanupDebtStore {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly ids: IdGenerator,
    private readonly clock: Clock
  ) {}

  record(input: {
    studyId: string;
    providerHandleId?: string | null;
    provider: string;
    providerFileId: string;
    credentialFingerprint: string;
    reason: RemoteCleanupReason;
  }): void {
    const existing = this.sqlite.prepare("SELECT id FROM cleanup_debt WHERE provider_file_id = ? AND credential_fingerprint = ? AND resolved_at IS NULL")
      .get(input.providerFileId, input.credentialFingerprint);
    if (existing) return;
    this.sqlite.prepare(
      "INSERT INTO cleanup_debt (id, study_id, provider_handle_id, provider, provider_file_id, credential_fingerprint, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(this.ids.next(), input.studyId, input.providerHandleId ?? null, input.provider, input.providerFileId, input.credentialFingerprint, input.reason, this.clock.now().toISOString());
  }
}
