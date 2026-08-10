import type Database from "better-sqlite3";

export type StudyTransactionContext = {
  sqlite: Database.Database;
  studyId: string;
  commandId: string;
  previousVersion: number;
  nextVersion: number;
};

export interface StudyTransactionBoundary {
  createStudy(studyId: string, timestamp: string): void;
  applyAtVersion<T>(studyId: string, expectedVersion: number, commandId: string, apply: (context: StudyTransactionContext) => T): { value: T; nextVersion: number };
}

export class StaleStudyVersionError extends Error {
  readonly code = "stale_version" as const;

  constructor(readonly expectedVersion: number, readonly actualVersion: number) {
    super(`Expected study version ${expectedVersion}, but current version is ${actualVersion}`);
    this.name = "StaleStudyVersionError";
  }
}

export class StudyNotFoundError extends Error {
  readonly code = "not_found" as const;

  constructor(readonly studyId: string) {
    super(`Study ${studyId} was not found`);
    this.name = "StudyNotFoundError";
  }
}
