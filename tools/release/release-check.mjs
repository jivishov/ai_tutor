import { mkdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { assertDescendant, elapsedMilliseconds, isoNow, pnpmExecutable, runCommand, workspaceRoot, writeJson } from "./lib.mjs";

const explicitDataRootValue = process.env.ATLAS_DATA_DIRECTORY;
if (!explicitDataRootValue) throw new Error("release:check requires an explicit ATLAS_DATA_DIRECTORY.");
const explicitDataRoot = resolve(explicitDataRootValue);
for (const forbidden of [workspaceRoot, resolve(workspaceRoot, ".data"), resolve(workspaceRoot, "apps/server/.data")]) {
  if (explicitDataRoot === forbidden) throw new Error(`release:check refuses the non-isolated data root ${explicitDataRoot}`);
}

const outputDirectory = resolve(workspaceRoot, "test-results/release");
assertDescendant(resolve(workspaceRoot, "test-results"), outputDirectory, "Release output");
await rm(outputDirectory, { recursive: true, force: true });
await mkdir(resolve(outputDirectory, "stages"), { recursive: true });

const runId = `cycle19-${isoNow().replace(/[:.]/g, "-")}`;
const releaseSandbox = resolve(explicitDataRoot, "release-check");
assertDescendant(explicitDataRoot, releaseSandbox, "Release sandbox");
await rm(releaseSandbox, { recursive: true, force: true });
await mkdir(releaseSandbox, { recursive: true });

const sharedEnvironment = {
  ...process.env,
  ATLAS_DATA_DIRECTORY: explicitDataRoot,
  ATLAS_RELEASE_OUTPUT_DIRECTORY: outputDirectory,
  ATLAS_RELEASE_RUN_ID: runId,
  CI: "1"
};
const stages = [];

async function stage(id, title, commands, options = {}) {
  const startedAt = isoNow();
  const logPath = resolve(outputDirectory, "stages", `${id}.log`);
  const commandResults = [];
  let status = "passed";
  let reason = null;
  process.stdout.write(`\n=== ${title} ===\n`);
  try {
    if (options.before) await options.before();
    for (const command of commands) {
      const result = await runCommand({ ...command, logPath });
      commandResults.push({ command: result.display, exitCode: result.code, signal: result.signal ?? null });
      if (result.code !== 0) {
        if (options.externalExitCodes?.includes(result.code)) {
          status = "blocked_external";
          reason = options.externalReason ?? "external_gate_pending";
          break;
        }
        status = "failed";
        reason = `command_exit_${result.code}`;
        break;
      }
      if (command.validate) await command.validate(result.stdout);
    }
  } catch (error) {
    status = "failed";
    reason = error instanceof Error ? error.message : String(error);
  }
  const result = {
    schemaVersion: "release-stage.v1",
    id,
    title,
    status,
    reason,
    startedAt,
    finishedAt: isoNow(),
    durationMs: elapsedMilliseconds(startedAt),
    commands: commandResults,
    logPath: `stages/${id}.log`
  };
  stages.push(result);
  await writeJson(resolve(outputDirectory, "stages", `${id}.json`), result);
  return result;
}

const pnpm = (args, env = sharedEnvironment) => ({ executable: pnpmExecutable, args, cwd: workspaceRoot, env, shell: process.platform === "win32" });
const node = (script, args = [], env = sharedEnvironment) => ({ executable: process.execPath, args: [script, ...args], cwd: workspaceRoot, env });
const isolated = (name) => ({ ...sharedEnvironment, ATLAS_DATA_DIRECTORY: resolve(releaseSandbox, name) });

await stage("frozen-install", "Frozen dependency installation", [pnpm(["install", "--frozen-lockfile"])]);

const cleanMigrationEnvironment = isolated("clean-migration");
await stage("clean-migration", "Clean migration and explicit-root doctor", [
  pnpm(["db:migrate"], cleanMigrationEnvironment),
  {
    ...pnpm(["data:doctor"], cleanMigrationEnvironment),
    validate(stdout) {
      if (!stdout.includes('"status": "ready"') || !stdout.includes('"migrationTimestamp": 1784498400000')) {
        throw new Error("Clean migration doctor did not report the Cycle 18 migration head as ready.");
      }
    }
  }
]);

await stage("populated-migration", "Populated archive migration rehearsal", [
  pnpm(["exec", "vitest", "run", "--config", "vitest.integration.config.ts", "apps/server/src/persistence/populated-migration.integration.test.ts"])
]);
await stage("lint", "ESLint", [pnpm(["lint"])]);
await stage("typecheck", "Strict TypeScript", [pnpm(["typecheck"])]);
await stage("unit-ui-property", "Unit, property, and UI suites", [pnpm(["test"])]);
await stage("integration", "Integration suites", [pnpm(["test:integration"])]);
await stage("production-build", "Production package, web, and server builds", [pnpm(["build"])]);

await stage("release-tools", "Release-tool tests and preservation assertions", [
  pnpm(["test:release-tools"]),
  node("tools/release/assert-preservation.mjs")
]);

const smokeEnvironment = isolated("production-smoke");
await stage("production-smoke", "Built same-origin production smoke", [
  pnpm(["db:migrate"], smokeEnvironment),
  node("tools/release/production-smoke.mjs", [], smokeEnvironment)
]);

await stage("bundle-arbitrary-code", "Bundle separation, fixture, and arbitrary-code guards", [
  node("apps/web/scripts/assert-core-bundle.mjs"),
  pnpm(["exec", "vitest", "run", "apps/server/src/interactive/arbitrary-code-guard.test.ts"])
]);

await stage("scientific", "Scientific units, known cases, invariants, replay, reset, and fallbacks", [
  pnpm(["exec", "vitest", "run", "packages/interactive-runtime/src/runtime.test.ts", "apps/web/src/interactive/SimulationActivity.test.tsx"]),
  pnpm(["exec", "vitest", "run", "--config", "vitest.integration.config.ts", "apps/server/src/interactive/simulation-service.integration.test.ts"])
]);

await stage("privacy", "Public mappers, lifecycle deletion, database, WAL, logs, and bundle privacy", [
  pnpm(["exec", "vitest", "run", "apps/server/src/domain/public-mappers.test.ts", "apps/server/src/coach/public-mapper.test.ts"]),
  pnpm(["exec", "vitest", "run", "--config", "vitest.integration.config.ts", "apps/server/src/lifecycle/privacy-integrity.integration.test.ts"])
]);

await stage("security-recovery", "Security, SSRF, cancellation, unknown-outcome, restart, cleanup, and event recovery", [
  pnpm(["exec", "vitest", "run", "apps/server/src/provider/direct-dispatch-guard.test.ts", "apps/server/src/security/pro-confirmation.test.ts", "apps/server/src/security/static-path-guard.test.ts", "apps/server/src/resources/url-policy.test.ts", "packages/contracts/src/flow.test.ts", "packages/contracts/src/atlas-overview.test.ts"]),
  pnpm(["exec", "vitest", "run", "--config", "vitest.integration.config.ts", "apps/server/src/security/security.integration.test.ts", "apps/server/src/jobs/jobs.integration.test.ts", "apps/server/src/events/events.integration.test.ts", "apps/server/src/attachments/attachment.integration.test.ts", "apps/server/src/lifecycle/study-lifecycle.integration.test.ts"])
]);

await stage("production-audit", "Production dependency audit at moderate severity", [pnpm(["audit", "--prod", "--audit-level=moderate"])]);

await stage("chromium-matrix", "Four-surface Chromium viewport, keyboard, reduced-motion, and actual-200%-zoom matrix", [
  pnpm(["exec", "playwright", "test", "--reporter=line,json", "--output=test-results/playwright-release"], {
    ...sharedEnvironment,
    ATLAS_E2E_RUN_ID: runId,
    PLAYWRIGHT_JSON_OUTPUT_FILE: resolve(outputDirectory, "playwright-results.json")
  }),
  node("tools/release/assert-release-evidence.mjs")
]);

await stage("golden", "Strict 60-case educational and scientific golden evidence", [
  node("tools/release/golden-report.mjs")
], { externalExitCodes: [2], externalReason: "human_review_pending" });

const liveReady = Boolean(process.env.OPENAI_API_KEY) && process.env.ATLAS_LIVE_OPENAI === "1";
if (liveReady) {
  await stage("live-provider", "Credentialed fourteen-operation OpenAI journey", [pnpm(["test:live:openai"])]);
  await writeJson(resolve(outputDirectory, "live-provider.json"), {
    schemaVersion: "live-provider-report.v1",
    status: "passed",
    operationCount: 14,
    credentialsPresent: true,
    explicitOptIn: true,
    liveReadinessClaimed: true
  });
} else {
  const pending = {
    schemaVersion: "release-stage.v1",
    id: "live-provider",
    title: "Credentialed fourteen-operation OpenAI journey",
    status: "blocked_external",
    reason: "pending_credentials",
    startedAt: isoNow(),
    finishedAt: isoNow(),
    durationMs: 0,
    commands: [],
    logPath: null
  };
  stages.push(pending);
  await writeJson(resolve(outputDirectory, "stages/live-provider.json"), pending);
  await writeJson(resolve(outputDirectory, "live-provider.json"), {
    schemaVersion: "live-provider-report.v1",
    status: "pending_credentials",
    operationCount: 14,
    credentialsPresent: Boolean(process.env.OPENAI_API_KEY),
    explicitOptIn: process.env.ATLAS_LIVE_OPENAI === "1",
    liveReadinessClaimed: false
  });
  process.stdout.write("\n=== Credentialed fourteen-operation OpenAI journey ===\npending_credentials: no live request was made.\n");
}

await stage("final-private-canary", "Final production and explicit-root private-canary scan", [
  node("tools/release/private-canary-scan.mjs")
]);
await stage("diff-integrity", "Whitespace and patch integrity", [
  { executable: "git", args: ["diff", "--check", "--", "AI_Tutor"], cwd: resolve(workspaceRoot, ".."), env: sharedEnvironment }
]);

const byId = Object.fromEntries(stages.map((entry) => [entry.id, entry]));
const scientificReport = categoryReport("scientific-report.v1", ["scientific"], [
  "units", "known_cases", "limiting_cases", "invariants", "deterministic_replay", "reset", "semantic_fallback"
]);
const privacyReport = categoryReport("privacy-report.v1", ["privacy", "final-private-canary"], [
  "public_mappers", "client_state", "public_events", "database", "files", "logs", "wal", "post_cleanup"
]);
const securityReport = categoryReport("security-report.v1", ["security-recovery", "bundle-arbitrary-code", "production-audit"], [
  "prompt_injection", "ssrf", "path_leakage", "arbitrary_code", "cancellation", "unknown_outcome", "stale_commit", "restart", "key_rotation", "event_recovery"
]);
const browserReport = {
  ...categoryReport("browser-report.v1", ["chromium-matrix"], [
  "classic", "flow", "outline", "atlas", "768x1024", "1024x768", "1366x768", "1440x900",
  "reduced_motion", "keyboard", "actual_200_percent_zoom", "axe_accessibility", "route_resume_parity",
  "draft_preservation", "atlas_100_node", "performance"
  ]),
  matrix: await readPlaywrightStats()
};
await writeJson(resolve(outputDirectory, "scientific-report.json"), scientificReport);
await writeJson(resolve(outputDirectory, "privacy-report.json"), privacyReport);
await writeJson(resolve(outputDirectory, "security-report.json"), securityReport);
await writeJson(resolve(outputDirectory, "browser-report.json"), browserReport);

const engineeringFailures = stages.filter((entry) => entry.status === "failed").map((entry) => entry.id);
const humanReviewBlocked = byId.golden?.status === "blocked_external";
const summary = {
  schemaVersion: "cycle19-release-summary.v1",
  runId,
  generatedAt: isoNow(),
  explicitDataRoot,
  functionalStatus: engineeringFailures.length > 0 ? "failed" : humanReviewBlocked ? "blocked_human_review" : "passed",
  liveStatus: liveReady && byId["live-provider"]?.status === "passed" ? "passed" : "pending_credentials",
  liveReadinessClaimed: liveReady && byId["live-provider"]?.status === "passed",
  engineeringFailures,
  humanReviewGate: humanReviewBlocked ? "pending" : "passed",
  stages
};
await writeJson(resolve(outputDirectory, "release-summary.json"), summary);
process.stdout.write(`\nRelease evidence: ${resolve(outputDirectory, "release-summary.json")}\nFunctional status: ${summary.functionalStatus}\nLive status: ${summary.liveStatus}\n`);
process.exitCode = engineeringFailures.length > 0 ? 1 : humanReviewBlocked ? 2 : 0;

function categoryReport(schemaVersion, stageIds, checks) {
  const selected = stageIds.map((id) => byId[id]).filter(Boolean);
  return {
    schemaVersion,
    generatedAt: isoNow(),
    status: selected.every((entry) => entry.status === "passed") ? "passed" : "failed",
    checks,
    stages: selected.map(({ id, status, reason, durationMs }) => ({ id, status, reason, durationMs }))
  };
}

async function readPlaywrightStats() {
  try {
    const report = JSON.parse(await readFile(resolve(outputDirectory, "playwright-results.json"), "utf8"));
    const stats = report.stats ?? {};
    const passed = Number(stats.expected ?? 0);
    const skipped = Number(stats.skipped ?? 0);
    const failed = Number(stats.unexpected ?? 0);
    const flaky = Number(stats.flaky ?? 0);
    return { scheduled: passed + skipped + failed + flaky, passed, intentionallySkipped: skipped, failed, flaky, durationMs: Number(stats.duration ?? 0) };
  } catch {
    return null;
  }
}
