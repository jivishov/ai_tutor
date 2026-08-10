import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { stdout } from "node:process";

const root = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(root, "dist/.vite/manifest.json"), "utf8"));
const entryKey = Object.keys(manifest).find((key) => manifest[key].isEntry);
if (!entryKey) throw new Error("Production manifest has no core entry.");

const staticKeys = new Set();
const visitStatic = (key) => {
  if (staticKeys.has(key)) return;
  staticKeys.add(key);
  for (const imported of manifest[key]?.imports ?? []) visitStatic(imported);
};
visitStatic(entryKey);

const bytes = [...staticKeys].reduce((total, key) => total + statSync(resolve(root, "dist", manifest[key].file)).size, 0);
if (bytes >= 500 * 1024) throw new Error(`Initial core graph is ${bytes} bytes; it must stay below 500 kB.`);

const staticSources = [...staticKeys].map((key) => `${key}\n${readFileSync(resolve(root, "dist", manifest[key].file), "utf8")}`).join("\n");
if ([...staticKeys].some((key) => /FlowJourneyCanvas/.test(key)) || /@xyflow\/react|reactflow__|xyflow/i.test(staticSources)) throw new Error("The initial core graph contains Flow or @xyflow/react.");

const dynamicKeys = new Set([...staticKeys].flatMap((key) => manifest[key]?.dynamicImports ?? []));
const flowKey = [...dynamicKeys].find((key) => /FlowJourneyCanvas/.test(key));
const atlasKey = [...dynamicKeys].find((key) => /AtlasOverview/.test(key));
const simulationKey = [...dynamicKeys].find((key) => /SimulationActivity/.test(key));
if (!flowKey) throw new Error("FlowJourneyCanvas is not represented as a lazy production chunk.");
if (!atlasKey) throw new Error("AtlasOverview is not represented as a lazy production chunk.");
if (!simulationKey) throw new Error("SimulationActivity is not represented as a lazy production chunk.");
if (new Set([flowKey, atlasKey, simulationKey]).size !== 3) throw new Error("Flow, Atlas Overview, and SimulationActivity must remain separate lazy boundaries.");

const productionText = listFiles(resolve(root, "dist"))
  .filter((file) => /\.(?:js|css|html|json)$/.test(file))
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");
if (productionText.includes("ATLAS_OVERVIEW_100_NODE_TEST_FIXTURE_ONLY")) throw new Error("The test-only 100-node Atlas fixture leaked into the production bundle.");

stdout.write(`Core bundle assertion passed: ${bytes} bytes across ${staticKeys.size} static chunks.\n`);

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}
