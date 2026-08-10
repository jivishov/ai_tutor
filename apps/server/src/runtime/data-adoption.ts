import { rename, rm, writeFile, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import Database from "better-sqlite3";
import { checkpointAndTruncateWal } from "../db.js";
import { ensureDataDirectories, resolveDataPaths, type ResolvedDataPaths } from "./data-paths.js";
import { inspectArchive, selectRuntimeArchive, type ArchiveInspection } from "./archive-selection.js";

export const latestSupportedMigrationTimestamp = 1_784_498_400_000;

export type DataAdoptionResult = Readonly<{
  sourceDatabase: string;
  targetDatabase: string;
  backupFile: string;
  receiptFile: string;
  ignoredArchives: readonly string[];
}>;

export async function adoptArchive(input: { source: string; targetPaths?: ResolvedDataPaths; workspaceRoot?: string; now?: Date }): Promise<DataAdoptionResult> {
  const targetPaths = input.targetPaths ?? resolveDataPaths({ environment: process.env, ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}) });
  const sourceDatabase = await normalizeDatabaseFile(input.source);
  const sourceInspection = await inspectArchive(sourceDatabase);
  assertSupportedSource(sourceInspection);
  await ensureDataDirectories(targetPaths);

  const timestamp = (input.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const backupFile = resolve(targetPaths.backupsDirectory, `atlas-before-adoption-${timestamp}.db`);
  const sameArchive = pathKey(sourceDatabase) === pathKey(targetPaths.databaseFile);
  const targetInspection = await inspectArchive(targetPaths.databaseFile);
  if (targetInspection.kind === "invalid") throw new DataAdoptionError("target_archive_invalid");

  if (sameArchive) {
    const sqlite = new Database(sourceDatabase, { readonly: true, fileMustExist: true, timeout: 5_000 });
    try { await sqlite.backup(backupFile); } finally { sqlite.close(); }
  } else {
    const temporaryDatabase = resolve(targetPaths.temporaryDirectory, `adopt-${process.pid}-${Date.now()}.db`);
    try {
      const source = new Database(sourceDatabase, { readonly: true, fileMustExist: true, timeout: 5_000 });
      try { await source.backup(temporaryDatabase); } finally { source.close(); }
      const copied = await inspectArchive(temporaryDatabase);
      assertSupportedSource(copied);

      if (targetInspection.kind === "viable") {
        const target = new Database(targetPaths.databaseFile, { fileMustExist: true, timeout: 5_000 });
        try {
          checkpointAndTruncateWal(target);
          await target.backup(backupFile);
        } finally {
          target.close();
        }
      } else {
        const sourceBackup = new Database(temporaryDatabase, { readonly: true, fileMustExist: true, timeout: 5_000 });
        try { await sourceBackup.backup(backupFile); } finally { sourceBackup.close(); }
      }

      await rm(`${targetPaths.databaseFile}-wal`, { force: true });
      await rm(`${targetPaths.databaseFile}-shm`, { force: true });
      await rename(temporaryDatabase, targetPaths.databaseFile);
    } catch (error) {
      if (error instanceof DataAdoptionError) throw error;
      throw new DataAdoptionError("atomic_replacement_failed", { cause: error });
    } finally {
      await rm(temporaryDatabase, { force: true });
    }
  }

  const selection = await selectRuntimeArchive({ paths: targetPaths, ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}) });
  const ignored = selection.otherViableArchives
    .filter((archive) => pathKey(archive.databaseFile) !== pathKey(targetPaths.databaseFile) && archive.fingerprint)
    .map((archive) => ({ databaseFile: archive.databaseFile, fingerprint: archive.fingerprint! }));
  if (!sameArchive && sourceInspection.fingerprint && !ignored.some((archive) => pathKey(archive.databaseFile) === pathKey(sourceDatabase))) {
    ignored.push({ databaseFile: sourceDatabase, fingerprint: sourceInspection.fingerprint });
  }
  const receipt = {
    version: 1,
    authoritativeDatabase: targetPaths.databaseFile,
    sourceDatabase,
    sourceFingerprint: sourceInspection.fingerprint,
    ignoredArchives: ignored,
    adoptedAt: (input.now ?? new Date()).toISOString(),
    backupFile
  };
  const receiptTemp = `${targetPaths.adoptionReceiptFile}.${process.pid}.tmp`;
  await writeFile(receiptTemp, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
  await rename(receiptTemp, targetPaths.adoptionReceiptFile);
  return Object.freeze({ sourceDatabase, targetDatabase: targetPaths.databaseFile, backupFile, receiptFile: targetPaths.adoptionReceiptFile, ignoredArchives: Object.freeze(ignored.map((archive) => archive.databaseFile)) });
}

export class DataAdoptionError extends Error {
  constructor(readonly code: string, options?: ErrorOptions) { super(code, options); this.name = "DataAdoptionError"; }
}

function assertSupportedSource(inspection: ArchiveInspection): void {
  if (inspection.kind !== "viable") throw new DataAdoptionError("source_archive_not_viable");
  if (inspection.migrationTimestamp === null || inspection.migrationTimestamp > latestSupportedMigrationTimestamp) throw new DataAdoptionError("source_archive_version_unsupported");
}

async function normalizeDatabaseFile(input: string): Promise<string> {
  const absolute = resolve(input);
  try {
    const info = await stat(absolute);
    if (info.isDirectory()) return resolve(absolute, "atlas.db");
  } catch {
    // inspectArchive reports the actionable source error.
  }
  return extname(absolute).toLowerCase() === ".db" ? absolute : resolve(absolute, basename("atlas.db"));
}

function pathKey(path: string): string {
  return process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
}
