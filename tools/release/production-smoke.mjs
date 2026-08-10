import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { workspaceRoot, writeJson } from "./lib.mjs";

if (!process.env.ATLAS_DATA_DIRECTORY) throw new Error("Production smoke requires an explicit ATLAS_DATA_DIRECTORY.");
const port = 46_000 + (process.pid % 1_000);
const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, [resolve(workspaceRoot, "apps/server/dist/index.js")], {
  cwd: workspaceRoot,
  env: { ...process.env, PORT: String(port), NODE_ENV: "production" },
  shell: false,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"]
});
let output = "";
child.stdout.on("data", (chunk) => { output += chunk.toString(); process.stdout.write(chunk); });
child.stderr.on("data", (chunk) => { output += chunk.toString(); process.stderr.write(chunk); });

try {
  await waitForHealth(`${origin}/api/health`);
  const [healthResponse, readinessResponse, shellResponse] = await Promise.all([
    fetch(`${origin}/api/health`),
    fetch(`${origin}/api/readiness`),
    fetch(origin)
  ]);
  const health = await healthResponse.json();
  const readiness = await readinessResponse.json();
  const shell = await shellResponse.text();
  if (!healthResponse.ok || health.status !== "ok") throw new Error("Production health response failed.");
  if (!readinessResponse.ok || readiness.status !== "ready") throw new Error(`Production readiness failed: ${JSON.stringify(readiness)}`);
  if (!shellResponse.ok || !shell.includes("Adaptive Learning Atlas")) throw new Error("Production server did not serve the built web shell.");
  const csp = shellResponse.headers.get("content-security-policy");
  if (!csp || !csp.includes("default-src 'self'")) throw new Error("Production shell is missing the strict CSP.");
  const report = {
    schemaVersion: "production-smoke-report.v1",
    generatedAt: new Date().toISOString(),
    status: "passed",
    sameOrigin: true,
    health,
    readiness,
    shellTitlePresent: true,
    cspPresent: true
  };
  if (process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY) {
    await writeJson(resolve(process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY, "production-smoke.json"), report);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    delay(5_000).then(() => child.kill("SIGKILL"))
  ]);
}

async function waitForHealth(url) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Production server exited early. ${output.slice(-2_000)}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The loopback listener is still starting.
    }
    await delay(250);
  }
  throw new Error(`Production server did not become healthy. ${output.slice(-2_000)}`);
}
