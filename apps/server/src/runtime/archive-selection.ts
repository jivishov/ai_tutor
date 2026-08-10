import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import type { ReadinessReason } from "@atlas/contracts";
import {
  resolveDataPaths,
  resolveLegacyDataPaths,
  workspaceRootFromModule,
  type ResolvedDataPaths
} from "./data-paths.js";

const sqliteHeader = Buffer.from("SQLite format 3\0", "binary");
const canonicalTables = new Set(["studies", "source_revisions", "objectives", "attachments", "domain_events"]);

export type ArchiveInspection = Readonly<{
  databaseFile: string;
  kind: "missing" | "empty" | "viable" | "invalid";
  byteSize: number;
  fingerprint: string | null;
  migrationTimestamp: number | null;
  tableNames: readonly string[];
  detail: "not_found" | "zero_byte_file" | "valid_archive" | "invalid_sqlite_header" | "integrity_check_failed" | "atlas_schema_missing" | "database_access_failed";
}>;

export type ArchiveSelection = Readonly<{
  status: "ready" | "blocked";
  reason: ReadinessReason | null;
  selectedPaths: ResolvedDataPaths;
  selectedArchive: ArchiveInspection;
  canonicalArchive: ArchiveInspection;
  legacyArchive: ArchiveInspection;
  otherViableArchives: readonly ArchiveInspection[];
}>;

export type ArchiveSelectionOptions = {
  paths?: ResolvedDataPaths;
  workspaceRoot?: string;
};

export async function inspectArchive(databaseFile: string): Promise<ArchiveInspection> {
  const absolute = resolve(databaseFile);
  let info;
  try {
    info = await stat(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return inspection(absolute, "missing", 0, "not_found");
    return inspection(absolute, "invalid", 0, "database_access_failed");
  }
  if (!info.isFile()) return inspection(absolute, "invalid", info.size, "database_access_failed");
  if (info.size === 0) return inspection(absolute, "empty", 0, "zero_byte_file");

  try {
    const header = (await readFile(absolute)).subarray(0, sqliteHeader.byteLength);
    if (!header.equals(sqliteHeader)) return inspection(absolute, "invalid", info.size, "invalid_sqlite_header");
  } catch {
    return inspection(absolute, "invalid", info.size, "database_access_failed");
  }

  let sqlite: Database.Database | null = null;
  try {
    sqlite = new Database(absolute, { readonly: true, fileMustExist: true, timeout: 5_000 });
    sqlite.pragma("query_only = ON");
    const integrity = sqlite.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") return inspection(absolute, "invalid", info.size, "integrity_check_failed");
    const tableNames = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
    const hasJournal = tableNames.includes("__drizzle_migrations");
    const hasCanonicalTable = tableNames.some((name) => canonicalTables.has(name));
    if (!hasJournal && !hasCanonicalTable) return inspection(absolute, "invalid", info.size, "atlas_schema_missing", tableNames);
    const migrationTimestamp = hasJournal
      ? Number((sqlite.prepare("SELECT max(created_at) AS created_at FROM __drizzle_migrations").get() as { created_at: number | null }).created_at ?? 0) || null
      : null;
    const fingerprint = await fingerprintArchiveFiles(absolute);
    return Object.freeze({ databaseFile: absolute, kind: "viable", byteSize: info.size, fingerprint, migrationTimestamp, tableNames: Object.freeze(tableNames), detail: "valid_archive" });
  } catch {
    return inspection(absolute, "invalid", info.size, "database_access_failed");
  } finally {
    sqlite?.close();
  }
}

export async function selectRuntimeArchive(options: ArchiveSelectionOptions = {}): Promise<ArchiveSelection> {
  const workspaceRoot = resolve(options.workspaceRoot ?? workspaceRootFromModule());
  const selectedPaths = options.paths ?? resolveDataPaths({ workspaceRoot, environment: process.env });
  const canonicalPaths = resolveDataPaths({ workspaceRoot });
  const legacyPaths = resolveLegacyDataPaths(workspaceRoot);
  const [selectedArchive, canonicalArchive, legacyArchive] = await Promise.all([
    inspectArchive(selectedPaths.databaseFile),
    inspectArchive(canonicalPaths.databaseFile),
    inspectArchive(legacyPaths.databaseFile)
  ]);

  if (selectedPaths.source === "explicit_override") {
    const otherViableArchives = uniqueViableArchives(selectedArchive.databaseFile, canonicalArchive, legacyArchive);
    return selection(
      selectedArchive.kind === "invalid" ? "blocked" : "ready",
      selectedArchive.kind === "invalid" ? "invalid_archive" : null,
      selectedPaths,
      selectedArchive,
      canonicalArchive,
      legacyArchive,
      otherViableArchives
    );
  }

  if (canonicalArchive.kind === "invalid" || legacyArchive.kind === "invalid") {
    return selection("blocked", "invalid_archive", selectedPaths, selectedArchive, canonicalArchive, legacyArchive, []);
  }
  if (canonicalArchive.kind === "viable" && legacyArchive.kind === "viable") {
    const receiptAllowsCanonical = await adoptionReceiptAcknowledges(selectedPaths, legacyArchive);
    return receiptAllowsCanonical
      ? selection("ready", null, selectedPaths, canonicalArchive, canonicalArchive, legacyArchive, [legacyArchive])
      : selection("blocked", "data_root_conflict", selectedPaths, canonicalArchive, canonicalArchive, legacyArchive, [legacyArchive]);
  }
  if (canonicalArchive.kind === "viable") return selection("ready", null, selectedPaths, canonicalArchive, canonicalArchive, legacyArchive, []);
  if (legacyArchive.kind === "viable") return selection("blocked", "data_root_adoption_required", selectedPaths, canonicalArchive, canonicalArchive, legacyArchive, [legacyArchive]);
  return selection("ready", null, selectedPaths, canonicalArchive, canonicalArchive, legacyArchive, []);
}

type AdoptionReceipt = {
  version: 1;
  authoritativeDatabase: string;
  ignoredArchives: Array<{ databaseFile: string; fingerprint: string }>;
};

async function adoptionReceiptAcknowledges(paths: ResolvedDataPaths, legacy: ArchiveInspection): Promise<boolean> {
  if (!legacy.fingerprint) return false;
  try {
    const raw = JSON.parse(await readFile(paths.adoptionReceiptFile, "utf8")) as Partial<AdoptionReceipt>;
    if (raw.version !== 1 || pathKey(String(raw.authoritativeDatabase)) !== pathKey(paths.databaseFile) || !Array.isArray(raw.ignoredArchives)) return false;
    return raw.ignoredArchives.some((archive) => pathKey(archive.databaseFile) === pathKey(legacy.databaseFile) && archive.fingerprint === legacy.fingerprint);
  } catch {
    return false;
  }
}

function uniqueViableArchives(selected: string, ...archives: ArchiveInspection[]): ArchiveInspection[] {
  const seen = new Set([pathKey(selected)]);
  return archives.filter((archive) => {
    const key = pathKey(archive.databaseFile);
    if (archive.kind !== "viable" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function pathKey(path: string): string {
  return process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
}

function inspection(databaseFile: string, kind: ArchiveInspection["kind"], byteSize: number, detail: ArchiveInspection["detail"], tableNames: string[] = []): ArchiveInspection {
  return Object.freeze({ databaseFile, kind, byteSize, fingerprint: null, migrationTimestamp: null, tableNames: Object.freeze(tableNames), detail });
}

function selection(status: ArchiveSelection["status"], reason: ArchiveSelection["reason"], selectedPaths: ResolvedDataPaths, selectedArchive: ArchiveInspection, canonicalArchive: ArchiveInspection, legacyArchive: ArchiveInspection, otherViableArchives: ArchiveInspection[]): ArchiveSelection {
  return Object.freeze({ status, reason, selectedPaths, selectedArchive, canonicalArchive, legacyArchive, otherViableArchives: Object.freeze(otherViableArchives) });
}

async function fingerprintArchiveFiles(databaseFile: string): Promise<string> {
  const hash = createHash("sha256");
  for (const path of [databaseFile, `${databaseFile}-wal`]) {
    try {
      hash.update(await readFile(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return hash.digest("hex");
}

export function databaseRoot(databaseFile: string): string {
  return dirname(resolve(databaseFile));
}
