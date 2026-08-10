import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { writeJson } from "./lib.mjs";

const outputDirectory = resolve(process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY ?? "");
if (!process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY) throw new Error("ATLAS_RELEASE_OUTPUT_DIRECTORY is required.");

const requiredFiles = [
  "stages/frozen-install.json",
  "stages/frozen-install.log",
  "stages/clean-migration.json",
  "stages/populated-migration.json",
  "stages/unit-ui-property.json",
  "stages/integration.json",
  "stages/production-build.json",
  "stages/production-smoke.json",
  "stages/scientific.json",
  "stages/privacy.json",
  "stages/security-recovery.json",
  "preservation-report.json",
  "production-smoke.json",
  "playwright-results.json"
];
const missing = [];
for (const relativePath of requiredFiles) {
  try { await access(resolve(outputDirectory, relativePath)); }
  catch { missing.push(relativePath); }
}
const report = {
  schemaVersion: "release-evidence-retention.v1",
  generatedAt: new Date().toISOString(),
  status: missing.length ? "failed" : "passed",
  requiredFiles,
  missing
};
await writeJson(resolve(outputDirectory, "evidence-retention-report.json"), report);
if (missing.length) throw new Error(`Release evidence was not retained: ${missing.join(", ")}`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
