import { mkdir, access, writeFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DataRootSource = "workspace_default" | "explicit_override";
export type PrivateDataClassification = "server_private";

export type ResolvedDataPaths = Readonly<{
  root: string;
  databaseFile: string;
  attachmentsDirectory: string;
  temporaryDirectory: string;
  diagnosticsDirectory: string;
  backupsDirectory: string;
  adoptionReceiptFile: string;
  source: DataRootSource;
  classification: PrivateDataClassification;
}>;

export type DataPathResolutionOptions = {
  workspaceRoot?: string;
  dataDirectory?: string;
  environment?: { ATLAS_DATA_DIRECTORY?: string };
};

export function workspaceRootFromModule(): string {
  const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
  const serverRoot = resolve(runtimeDirectory, "../..");
  return resolve(serverRoot, "../..");
}

export function resolveDataPaths(options: DataPathResolutionOptions = {}): ResolvedDataPaths {
  const workspaceRoot = resolve(options.workspaceRoot ?? workspaceRootFromModule());
  const requested = options.dataDirectory ?? options.environment?.ATLAS_DATA_DIRECTORY;
  const root = resolve(requested ?? resolve(workspaceRoot, ".data"));
  return Object.freeze({
    root,
    databaseFile: resolve(root, "atlas.db"),
    attachmentsDirectory: resolve(root, "attachments"),
    temporaryDirectory: resolve(root, "temporary"),
    diagnosticsDirectory: resolve(root, "diagnostics"),
    backupsDirectory: resolve(root, "backups"),
    adoptionReceiptFile: resolve(root, "diagnostics", "data-adoption.json"),
    source: requested ? "explicit_override" : "workspace_default",
    classification: "server_private"
  });
}

export function resolveLegacyDataPaths(workspaceRoot = workspaceRootFromModule()): ResolvedDataPaths {
  return resolveDataPaths({ workspaceRoot, dataDirectory: resolve(workspaceRoot, "apps/server/.data") });
}

export async function ensureDataDirectories(paths: ResolvedDataPaths): Promise<void> {
  await Promise.all([
    paths.root,
    paths.attachmentsDirectory,
    paths.temporaryDirectory,
    paths.diagnosticsDirectory,
    paths.backupsDirectory
  ].map((directory) => mkdir(directory, { recursive: true })));
}

export async function verifyPrivateDataAccess(paths: ResolvedDataPaths): Promise<void> {
  await ensureDataDirectories(paths);
  await Promise.all([
    paths.root,
    paths.attachmentsDirectory,
    paths.temporaryDirectory,
    paths.diagnosticsDirectory,
    paths.backupsDirectory
  ].map((directory) => access(directory, constants.R_OK | constants.W_OK)));
  const probe = resolve(paths.temporaryDirectory, `.access-${process.pid}-${Date.now()}`);
  await writeFile(probe, "", { flag: "wx" });
  await rm(probe, { force: true });
}
