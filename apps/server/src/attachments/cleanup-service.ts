import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Clock, IdGenerator, OpenAIGateway, PrivateFileSystem } from "../infrastructure/ports.js";
import { RemoteCleanupDebtStore, type RemoteCleanupReason } from "./cleanup-debt-store.js";

export class AttachmentCleanupService {
  private readonly debt: RemoteCleanupDebtStore;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly files: PrivateFileSystem,
    private readonly gateway: OpenAIGateway,
    ids: IdGenerator,
    private readonly clock: Clock,
    private readonly currentApiKey: () => string | null = () => null,
    debt?: RemoteCleanupDebtStore
  ) { this.debt = debt ?? new RemoteCleanupDebtStore(sqlite, ids, clock); }

  async remove(attachmentId: string): Promise<{ localDeleted: boolean; remoteDeleted: boolean; cleanupPending: boolean }> {
    const row = this.sqlite.prepare("SELECT study_id, local_path FROM attachments WHERE id = ?").get(attachmentId) as { study_id: string; local_path: string } | undefined;
    if (!row) return { localDeleted: true, remoteDeleted: true, cleanupPending: false };
    const handles = this.sqlite.prepare(
      "SELECT id, provider, provider_file_id, credential_fingerprint FROM provider_handles WHERE attachment_id = ? AND deleted_at IS NULL"
    ).all(attachmentId) as Array<{ id: string; provider: string; provider_file_id: string; credential_fingerprint: string }>;

    await this.files.remove(row.local_path);
    let remoteDeleted = true;
    let cleanupPending = false;
    for (const handle of handles) {
      const currentKey = this.currentApiKey();
      if (!currentKey || credentialFingerprint(currentKey) !== handle.credential_fingerprint) {
        remoteDeleted = false;
        cleanupPending = true;
        this.recordDebt(row.study_id, handle, "credential_unavailable");
        continue;
      }
      try {
        await this.gateway.deleteFile(handle.provider_file_id);
      } catch {
        remoteDeleted = false;
        cleanupPending = true;
        this.recordDebt(row.study_id, handle, "remote_delete_failed");
      }
    }
    this.sqlite.prepare("DELETE FROM attachments WHERE id = ?").run(attachmentId);
    return { localDeleted: true, remoteDeleted, cleanupPending };
  }

  async retryMatchingDebt(apiKey: string): Promise<number> {
    const fingerprint = credentialFingerprint(apiKey);
    const rows = this.sqlite.prepare("SELECT id, provider_file_id FROM cleanup_debt WHERE credential_fingerprint = ? AND resolved_at IS NULL").all(fingerprint) as Array<{ id: string; provider_file_id: string }>;
    let resolved = 0;
    for (const row of rows) {
      try {
        await this.gateway.deleteFile(row.provider_file_id);
        this.sqlite.prepare("UPDATE cleanup_debt SET resolved_at = ?, last_attempt_at = ?, retry_count = retry_count + 1 WHERE id = ?")
          .run(this.clock.now().toISOString(), this.clock.now().toISOString(), row.id);
        resolved += 1;
      } catch {
        this.sqlite.prepare("UPDATE cleanup_debt SET last_attempt_at = ?, retry_count = retry_count + 1 WHERE id = ?")
          .run(this.clock.now().toISOString(), row.id);
      }
    }
    return resolved;
  }

  private recordDebt(studyId: string, handle: { id: string; provider: string; provider_file_id: string; credential_fingerprint: string }, reason: RemoteCleanupReason): void {
    this.debt.record({
      studyId,
      providerHandleId: handle.id,
      provider: handle.provider,
      providerFileId: handle.provider_file_id,
      credentialFingerprint: handle.credential_fingerprint,
      reason
    });
  }
}

export function credentialFingerprint(apiKey: string): string {
  return createHash("sha256").update("adaptive-learning-atlas:v1:").update(apiKey).digest("hex");
}
