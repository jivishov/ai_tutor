import { readFile, readdir } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { assertDescendant, workspaceRoot, writeJson } from "./lib.mjs";

const explicitDataRootValue = process.env.ATLAS_DATA_DIRECTORY;
if (!explicitDataRootValue) throw new Error("The final canary scan requires an explicit ATLAS_DATA_DIRECTORY.");
const explicitDataRoot = resolve(explicitDataRootValue);
const releaseOutputValue = process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY;
const roots = [
  { path: resolve(workspaceRoot, "apps/web/dist"), surface: "production_bundle", scanPrivateFields: true },
  { path: explicitDataRoot, surface: "explicit_database", scanPrivateFields: false }
];
if (releaseOutputValue) roots.push({ path: resolve(releaseOutputValue), surface: "release_files_and_logs", scanPrivateFields: false });
assertDescendant(resolve(explicitDataRoot, ".."), explicitDataRoot, "Explicit data root");
if (releaseOutputValue) assertDescendant(workspaceRoot, resolve(releaseOutputValue), "Release output directory");
const banned = [
  "LEARNER_PRIVATE_CANARY_CYCLE_19",
  "FUTURE_TASK_SECRET_CYCLE_19",
  "PRIVATE_RUBRIC_CYCLE_19",
  "PROVIDER_FILE_ID_CYCLE_19",
  "CREDENTIAL_FINGERPRINT_CYCLE_19",
  "ATLAS_OVERVIEW_100_NODE_TEST_FIXTURE_ONLY"
];
const privateBundleFields = ["provider_file_id", "credential_fingerprint", "private_rubric_json", "answer_key_json", "cleanup_target"];
const scanned = [];
const offenders = [];
for (const root of roots) {
  for (const path of await listFiles(root.path)) {
    if (!shouldScan(path)) continue;
    const value = await readFile(path);
    scanned.push(relative(workspaceRoot, path));
    for (const marker of banned) if (value.includes(Buffer.from(marker))) offenders.push({ path: relative(workspaceRoot, path), marker });
    if (root.scanPrivateFields) {
      const text = value.toString("utf8").toLowerCase();
      for (const field of privateBundleFields) if (text.includes(field)) offenders.push({ path: relative(workspaceRoot, path), marker: field });
    }
  }
}
if (offenders.length) throw new Error(`Private canary or field leaked: ${JSON.stringify(offenders)}`);
const report = {
  schemaVersion: "private-canary-report.v1",
  generatedAt: new Date().toISOString(),
  status: "passed",
  scannedFileCount: scanned.length,
  surfaces: [...new Set([...roots.map((root) => root.surface), "wal", "shm"])],
  markers: banned,
  offenders
};
if (process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY) {
  await writeJson(resolve(process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY, "private-canary-report.json"), report);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

async function listFiles(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const nested = await Promise.all(entries.map((entry) => entry.isDirectory() ? listFiles(resolve(root, entry.name)) : [resolve(root, entry.name)]));
    return nested.flat();
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function shouldScan(path) {
  const extension = extname(path).toLowerCase();
  return [".js", ".css", ".html", ".json", ".log", ".txt", ".db", ".sqlite", ""].includes(extension)
    || path.endsWith("-wal")
    || path.endsWith("-shm");
}
