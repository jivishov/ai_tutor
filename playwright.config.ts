import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";
import { resolveDataPaths } from "./apps/server/src/runtime/data-paths.js";

// Every invocation owns a clean archive. Reusing `.data/e2e` made later runs
// resume studies created by earlier runs and eventually made axe traverse
// thousands of stale History rows. The server still exercises real SQLite
// persistence for the duration of a run; only cross-run state is isolated.
const workspaceDataPaths = resolveDataPaths();
const requestedDataRoot = process.env.ATLAS_DATA_DIRECTORY ? resolve(process.env.ATLAS_DATA_DIRECTORY) : workspaceDataPaths.root;
const e2eRunId = process.env.ATLAS_E2E_RUN_ID ?? String(process.pid);
process.env.ATLAS_E2E_RUN_ID = e2eRunId;
const e2eDataPaths = resolveDataPaths({ dataDirectory: resolve(requestedDataRoot, `e2e-${e2eRunId}`) });
process.env.ATLAS_E2E_DATABASE_FILE = e2eDataPaths.databaseFile;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  // The product is a single-user, local-first application backed by one SQLite
  // file. Parallel browser workers would mutate the same local study archive and
  // manufacture optimistic-concurrency conflicts that cannot occur in one UI.
  workers: 1,
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:4417",
    trace: "retain-on-failure"
  },
  projects: [
    { name: "chromium-768", use: { ...devices["Desktop Chrome"], viewport: { width: 768, height: 1024 } } },
    { name: "chromium-1024", use: { ...devices["Desktop Chrome"], viewport: { width: 1024, height: 768 } } },
    { name: "chromium-1366", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 768 } } },
    { name: "chromium-1440", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }
  ],
  webServer: [
    {
      command: "pnpm build:packages && pnpm --filter @atlas/server exec tsx src/index.ts",
      url: "http://127.0.0.1:4418/api/health",
      reuseExistingServer: false,
      timeout: 180_000,
      env: { ...process.env, PORT: "4418", ATLAS_DATA_DIRECTORY: e2eDataPaths.root }
    },
    {
      command: "pnpm --filter @atlas/web exec vite --host 127.0.0.1 --port 4417 --strictPort",
      url: "http://127.0.0.1:4417",
      reuseExistingServer: false,
      timeout: 180_000,
      env: { ...process.env, ATLAS_API_PORT: "4418" }
    }
  ]
});
