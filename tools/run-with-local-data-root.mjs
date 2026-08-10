import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const commandArguments = process.argv.slice(2);
if (commandArguments.length === 0) {
  throw new Error("Expected a command to run.");
}

const workspaceRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const environment = {
  ...process.env,
  ATLAS_DATA_DIRECTORY:
    process.env.ATLAS_DATA_DIRECTORY ||
    resolve(workspaceRoot, ".hotfix-data", "019f7524-settings-clean")
};

const [requestedCommand, ...requestedArgs] = commandArguments;
const isPnpm = requestedCommand === "pnpm" && process.env.npm_execpath;
const pnpmEntrypoint = process.env.npm_execpath;
const pnpmIsJavaScript = pnpmEntrypoint?.endsWith(".js") || pnpmEntrypoint?.endsWith(".cjs");
const command = isPnpm
  ? pnpmIsJavaScript
    ? process.execPath
    : pnpmEntrypoint
  : requestedCommand;
const args = isPnpm && pnpmIsJavaScript
  ? [pnpmEntrypoint, ...requestedArgs]
  : requestedArgs;

const child = spawn(command, args, {
  cwd: workspaceRoot,
  env: environment,
  stdio: "inherit"
});

child.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});

child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
