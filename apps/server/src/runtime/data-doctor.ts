import { selectRuntimeArchive } from "./archive-selection.js";
import { resolveDataPaths } from "./data-paths.js";

const paths = resolveDataPaths({ environment: process.env });
const result = await selectRuntimeArchive({ paths });

process.stdout.write(`${JSON.stringify({
  status: result.status,
  reason: result.reason,
  selectedRoot: result.selectedPaths.root,
  selectedArchive: summarize(result.selectedArchive),
  canonicalArchive: summarize(result.canonicalArchive),
  legacyArchive: summarize(result.legacyArchive),
  otherViableArchives: result.otherViableArchives.map(summarize),
  readOnly: true
}, null, 2)}\n`);

function summarize(archive: typeof result.selectedArchive) {
  return { databaseFile: archive.databaseFile, kind: archive.kind, byteSize: archive.byteSize, detail: archive.detail, migrationTimestamp: archive.migrationTimestamp };
}
