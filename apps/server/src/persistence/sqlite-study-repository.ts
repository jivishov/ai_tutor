import type Database from "better-sqlite3";
import { StaleStudyVersionError, StudyNotFoundError, type StudyTransactionBoundary, type StudyTransactionContext } from "../domain/repository.js";

export class SqliteStudyTransactionBoundary implements StudyTransactionBoundary {
  constructor(private readonly sqlite: Database.Database) {}

  createStudy(studyId: string, timestamp: string): void {
    this.sqlite.prepare(
      "INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)"
    ).run(studyId, timestamp, timestamp);
  }

  applyAtVersion<T>(
    studyId: string,
    expectedVersion: number,
    commandId: string,
    apply: (context: StudyTransactionContext) => T
  ): { value: T; nextVersion: number } {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.prepare("SELECT version FROM studies WHERE id = ?").get(studyId) as { version: number } | undefined;
      if (!row) throw new StudyNotFoundError(studyId);
      if (row.version !== expectedVersion) throw new StaleStudyVersionError(expectedVersion, row.version);

      const nextVersion = expectedVersion + 1;
      const value = apply({ sqlite: this.sqlite, studyId, commandId, previousVersion: expectedVersion, nextVersion });
      const updated = this.sqlite.prepare("UPDATE studies SET version = ?, updated_at = ? WHERE id = ? AND version = ?")
        .run(nextVersion, new Date().toISOString(), studyId, expectedVersion);
      if (updated.changes !== 1) throw new StaleStudyVersionError(expectedVersion, row.version);
      return { value, nextVersion };
    }).immediate();
  }
}
