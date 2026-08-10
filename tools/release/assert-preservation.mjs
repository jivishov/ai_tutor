import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { listOperationDefinitions } from "../../apps/server/dist/provider/operation-registry.js";
import { providerOperationKindSchema } from "../../packages/contracts/dist/index.js";
import { workspaceRoot, writeJson } from "./lib.mjs";

const expectedOperations = [
  "intake_analysis",
  "objective_proposal",
  "diagnostic_probe",
  "instruction_episode",
  "guided_practice",
  "different_example",
  "source_solution",
  "assessment_item_generation",
  "criterion_evaluation",
  "remediation_generation",
  "contextual_coaching",
  "resource_search",
  "resource_synthesis",
  "simulation_spec_generation"
];
const contractOperations = [...providerOperationKindSchema.options];
const registryOperations = Object.keys(listOperationDefinitions());
assertExact("public provider-operation contract", contractOperations, expectedOperations);
assertExact("coordinator registry", registryOperations, expectedOperations);

const journal = JSON.parse(await readFile(resolve(workspaceRoot, "apps/server/drizzle/meta/_journal.json"), "utf8"));
const expectedTail = [
  { idx: 18, when: 1_784_325_600_000, tag: "0018_contextual_coaching" },
  { idx: 19, when: 1_784_412_000_000, tag: "0019_grounded_resources" },
  { idx: 20, when: 1_784_498_400_000, tag: "0020_atlas_overview" }
];
const tail = journal.entries.slice(-3).map(({ idx, when, tag }) => ({ idx, when, tag }));
if (JSON.stringify(tail) !== JSON.stringify(expectedTail)) throw new Error(`Migration tail changed: ${JSON.stringify(tail)}`);

const migration18 = await source("apps/server/drizzle/0018_contextual_coaching.sql");
const migration19 = await source("apps/server/drizzle/0019_grounded_resources.sql");
const migration20 = await source("apps/server/drizzle/0020_atlas_overview.sql");
for (const [name, contents, marker] of [
  ["0018_contextual_coaching", migration18, "coach_exposure_ledger"],
  ["0019_grounded_resources", migration19, "resource_explorations"],
  ["0020_atlas_overview", migration20, "atlas_overview_layout_preferences"]
]) {
  if (!contents.includes(marker)) throw new Error(`${name} no longer contains ${marker}`);
}
if (migration20.includes("flow_layout") || migration20.includes("atlas_layout_preferences")) {
  throw new Error("Atlas Overview migration reuses Flow or legacy Atlas layout state.");
}

const flowContracts = await source("packages/contracts/src/flow.ts");
const atlasContracts = await source("packages/contracts/src/atlas-overview.ts");
const learningArtifacts = await source("packages/contracts/src/learning-artifacts.ts");
const simulationContracts = await source("packages/contracts/src/simulation.ts");
for (const required of ["flow-layout.v1", "presentationRevision", "coach:"]) {
  if (!flowContracts.includes(required)) throw new Error(`Flow preservation marker missing: ${required}`);
}
for (const required of ["atlas-overview-layout.v1", "withheld_for_retrieval", "Uncued retrieval may expose only one generic redacted marker"]) {
  if (!atlasContracts.includes(required)) throw new Error(`Atlas preservation marker missing: ${required}`);
}
for (const required of ["submittedExplicitly: z.literal(true)", "simulation_spec_generation"]) {
  if (!learningArtifacts.includes(required)) throw new Error(`Learning-artifact preservation marker missing: ${required}`);
}
for (const required of ["evidenceEligible: z.literal(false)", "explicitSubmissionRequired: z.literal(true)", "restricted_spatial_3d"]) {
  if (!simulationContracts.includes(required)) throw new Error(`Simulation preservation marker missing: ${required}`);
}

const report = {
  schemaVersion: "preservation-report.v1",
  generatedAt: new Date().toISOString(),
  status: "passed",
  operationCount: registryOperations.length,
  operations: registryOperations,
  migrationTail: tail,
  invariants: [
    "strict_public_private_boundaries",
    "parent_owned_explicit_submission",
    "non_evidentiary_optional_surfaces",
    "independent_flow_and_atlas_layout_state",
    "exact_delayed_retrieval_redaction",
    "fourteen_coordinator_owned_operations"
  ]
};
if (process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY) {
  await writeJson(resolve(process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY, "preservation-report.json"), report);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

async function source(path) {
  return readFile(resolve(workspaceRoot, path), "utf8");
}

function assertExact(label, actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label} must contain exactly fourteen preserved operations. Actual: ${actual.join(", ")}`);
  }
}
