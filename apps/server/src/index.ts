import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import type { ReadinessReason } from "@atlas/contracts";
import { buildServer } from "./app.js";
import { ProcessModelConfigurationStore } from "./provider/model-configuration-store.js";
import { resolveDataPaths, verifyPrivateDataAccess } from "./runtime/data-paths.js";
import { selectRuntimeArchive } from "./runtime/archive-selection.js";
import { RuntimeReadinessState } from "./runtime/readiness.js";
import { createGracefulShutdown } from "./runtime/graceful-shutdown.js";
import { ProcessKeyVault } from "./security/key-vault.js";

const workspaceEnvironmentFile = resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env");
if (existsSync(workspaceEnvironmentFile)) loadEnvFile(workspaceEnvironmentFile);

const runtimeKeyVault = new ProcessKeyVault();
const runtimeConfiguration = new ProcessModelConfigurationStore(runtimeKeyVault.status().configured ? "openai" : "fixture");

console.info("[atlas-api] Resolving the local data archive...");
const paths = resolveDataPaths({ environment: process.env });
const selection = await selectRuntimeArchive({ paths });
console.info(`[atlas-api] Data archive selection: ${selection.status}.`);
let app: FastifyInstance | undefined;

if (selection.status === "blocked") {
  app = await buildUnavailableServer(selection.reason ?? "migration_or_database_access");
} else {
  try {
    console.info("[atlas-api] Checking private data directories...");
    await verifyPrivateDataAccess(paths);
  } catch {
    app = await buildUnavailableServer("attachment_root_access");
  }
  if (app === undefined) {
    try {
      console.info("[atlas-api] Building the application server...");
      app = await buildServer({ dataPaths: paths, dependencies: { keyVault: runtimeKeyVault, configuration: runtimeConfiguration } });
      console.info("[atlas-api] Application server built.");
    } catch (error) {
      console.error(`[atlas-api] Application server initialization failed: ${startupErrorCode(error)}.`);
      app = await buildUnavailableServer("migration_or_database_access");
    }
  }
}

if (!app) throw new Error("runtime_server_initialization_failed");

const shutdown = createGracefulShutdown(app, {
  timeoutMs: 10_000,
  onFailure() {
    app.log.error({ code: "graceful_shutdown_failed" }, "graceful shutdown failed");
  }
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal).catch(() => {
      process.exitCode = 1;
      setImmediate(() => process.exit(1));
    });
  });
}

try {
  console.info("[atlas-api] Binding the local API listener...");
  const address = await listenWithRetry(app, {
    host: process.env.ATLAS_API_HOST ?? "127.0.0.1",
    port: Number(process.env.ATLAS_API_PORT ?? process.env.PORT ?? 4318)
  });
  app.log.info({ address }, "Atlas API listening");
} catch (error) {
  process.exitCode = 1;
  app.log.error({ err: error }, "Atlas API failed to listen");
  try { await app.close(); } catch { /* Startup already failed; keep the public error sanitized. */ }
  throw error;
}

function startupErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.name : "unknown_error";
}

async function listenWithRetry(
  server: FastifyInstance,
  options: { host: string; port: number },
  retryWindowMs = 15_000
): Promise<string> {
  const startedAt = Date.now();
  while (true) {
    try {
      return await server.listen(options);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || Date.now() - startedAt >= retryWindowMs) throw error;
      server.log.warn({ port: options.port }, "Atlas API port is still being released; retrying");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

async function buildUnavailableServer(reason: ReadinessReason): Promise<FastifyInstance> {
  return buildServer({
    serveWeb: false,
    readiness: new RuntimeReadinessState([reason]),
    blockWhenNotReady: true
  });
}
