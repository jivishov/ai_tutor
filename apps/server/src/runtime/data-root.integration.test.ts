import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { checkpointAndTruncateWal, createDatabase } from "../db.js";
import { adoptArchive } from "./data-adoption.js";
import { inspectArchive, selectRuntimeArchive } from "./archive-selection.js";
import { resolveDataPaths, resolveLegacyDataPaths } from "./data-paths.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("runtime data-root integrity", () => {
  it("resolves one immutable server-private root and redirects every artifact together", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "atlas-paths-"));
    const custom = resolve(workspace, "custom-root");
    const paths = resolveDataPaths({ workspaceRoot: workspace, dataDirectory: custom });
    expect(Object.isFrozen(paths)).toBe(true);
    expect(paths).toMatchObject({ root: custom, source: "explicit_override", classification: "server_private" });
    for (const path of [paths.databaseFile, paths.attachmentsDirectory, paths.temporaryDirectory, paths.diagnosticsDirectory, paths.backupsDirectory, paths.adoptionReceiptFile]) {
      expect(path.toLowerCase().startsWith(custom.toLowerCase())).toBe(true);
    }
    expect(await inspectArchive(paths.databaseFile)).toMatchObject({ kind: "missing", detail: "not_found" });
    await expect(stat(paths.root)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("applies the canonical, legacy, conflict, empty, invalid, and explicit-override matrix without mutation", async () => {
    const canonicalOnly = await workspaceFixture();
    await createArchive(canonicalOnly.canonical.databaseFile, "canonical");
    await expect(selectRuntimeArchive({ paths: canonicalOnly.canonical, workspaceRoot: canonicalOnly.workspace })).resolves.toMatchObject({ status: "ready", reason: null, selectedArchive: { kind: "viable" } });

    const legacyOnly = await workspaceFixture();
    await createArchive(legacyOnly.legacy.databaseFile, "legacy");
    await expect(selectRuntimeArchive({ paths: legacyOnly.canonical, workspaceRoot: legacyOnly.workspace })).resolves.toMatchObject({ status: "blocked", reason: "data_root_adoption_required" });

    const neither = await workspaceFixture();
    await mkdir(neither.canonical.root, { recursive: true });
    await writeFile(neither.canonical.databaseFile, new Uint8Array());
    await expect(selectRuntimeArchive({ paths: neither.canonical, workspaceRoot: neither.workspace })).resolves.toMatchObject({ status: "ready", reason: null, selectedArchive: { kind: "empty" } });
    expect((await stat(neither.canonical.databaseFile)).size).toBe(0);

    const invalid = await workspaceFixture();
    await mkdir(invalid.canonical.root, { recursive: true });
    await writeFile(invalid.canonical.databaseFile, "not a SQLite archive");
    await expect(selectRuntimeArchive({ paths: invalid.canonical, workspaceRoot: invalid.workspace })).resolves.toMatchObject({ status: "blocked", reason: "invalid_archive" });

    const conflict = await workspaceFixture();
    await createArchive(conflict.canonical.databaseFile, "canonical");
    await createArchive(conflict.legacy.databaseFile, "legacy");
    const before = await Promise.all([archiveBytes(conflict.canonical.databaseFile), archiveBytes(conflict.legacy.databaseFile)]);
    await expect(selectRuntimeArchive({ paths: conflict.canonical, workspaceRoot: conflict.workspace })).resolves.toMatchObject({ status: "blocked", reason: "data_root_conflict" });
    expect(await Promise.all([archiveBytes(conflict.canonical.databaseFile), archiveBytes(conflict.legacy.databaseFile)])).toEqual(before);

    const explicitPaths = resolveDataPaths({ workspaceRoot: conflict.workspace, dataDirectory: resolve(conflict.workspace, "explicit") });
    const explicit = await selectRuntimeArchive({ paths: explicitPaths, workspaceRoot: conflict.workspace });
    expect(explicit).toMatchObject({ status: "ready", reason: null, selectedArchive: { kind: "missing" } });
    expect(explicit.otherViableArchives).toHaveLength(2);
  });

  it("adopts one whole archive with a backup, no row merge, an atomic target, and an unchanged source", async () => {
    const fixture = await workspaceFixture();
    await createArchive(fixture.canonical.databaseFile, "target-before");
    await createArchive(fixture.legacy.databaseFile, "source-wins");
    const sourceBefore = await archiveBytes(fixture.legacy.databaseFile);
    const initial = await selectRuntimeArchive({ paths: fixture.canonical, workspaceRoot: fixture.workspace });
    expect(initial).toMatchObject({ status: "blocked", reason: "data_root_conflict" });

    const result = await adoptArchive({ source: fixture.legacy.databaseFile, targetPaths: fixture.canonical, workspaceRoot: fixture.workspace, now: new Date("2026-07-15T04:00:00.000Z") });
    expect(await archiveBytes(fixture.legacy.databaseFile)).toBe(sourceBefore);
    expect(result.backupFile).not.toBeNull();
    expect((await stat(result.backupFile!)).size).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(result.receiptFile, "utf8"))).toMatchObject({ version: 1, authoritativeDatabase: fixture.canonical.databaseFile, sourceDatabase: fixture.legacy.databaseFile });
    expect(readStudyLabels(fixture.canonical.databaseFile)).toEqual(["source-wins"]);
    expect(readStudyLabels(fixture.legacy.databaseFile)).toEqual(["source-wins"]);
    await expect(selectRuntimeArchive({ paths: fixture.canonical, workspaceRoot: fixture.workspace })).resolves.toMatchObject({ status: "ready", reason: null });
  });

  it("adopts into a missing target with a valid source backup rather than a fabricated marker", async () => {
    const fixture = await workspaceFixture();
    await createArchive(fixture.legacy.databaseFile, "source-only");

    const result = await adoptArchive({ source: fixture.legacy.databaseFile, targetPaths: fixture.canonical, workspaceRoot: fixture.workspace, now: new Date("2026-07-15T04:30:00.000Z") });

    expect(await inspectArchive(result.backupFile)).toMatchObject({ kind: "viable", detail: "valid_archive" });
    expect(JSON.parse(await readFile(result.receiptFile, "utf8"))).toMatchObject({ backupFile: result.backupFile });
    expect(readStudyLabels(fixture.canonical.databaseFile)).toEqual(["source-only"]);
  });
});

async function workspaceFixture() {
  const workspace = await mkdtemp(join(tmpdir(), "atlas-archive-"));
  return { workspace, canonical: resolveDataPaths({ workspaceRoot: workspace }), legacy: resolveLegacyDataPaths(workspace) };
}

async function createArchive(databaseFile: string, label: string): Promise<void> {
  await mkdir(dirname(databaseFile), { recursive: true });
  const { sqlite, db } = createDatabase(databaseFile);
  migrate(db, { migrationsFolder });
  const now = "2026-07-15T03:30:00.000Z";
  sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?, ?)").run(randomUUID(), label, now, now);
  checkpointAndTruncateWal(sqlite);
  sqlite.close();
}

function readStudyLabels(databaseFile: string): string[] {
  const { sqlite } = createDatabase(databaseFile);
  try { return (sqlite.prepare("SELECT learner_goal FROM studies ORDER BY learner_goal").all() as Array<{ learner_goal: string }>).map((row) => row.learner_goal); }
  finally { checkpointAndTruncateWal(sqlite); sqlite.close(); }
}

async function archiveBytes(databaseFile: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await readFile(databaseFile));
  for (const suffix of ["-wal"]) {
    try { hash.update(await readFile(`${databaseFile}${suffix}`)); } catch { /* Optional SQLite sidecars. */ }
  }
  return hash.digest("hex");
}
