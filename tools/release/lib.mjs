import { createWriteStream } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";

export const workspaceRoot = resolve(import.meta.dirname, "../..");
export const pnpmExecutable = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

export function assertDescendant(parent, child, label) {
  const relationship = relative(resolve(parent), resolve(child));
  if (!relationship || relationship.startsWith("..") || resolve(relationship) === relationship) {
    throw new Error(`${label} must be a strict descendant of ${parent}`);
  }
}

export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

export async function runCommand({ executable, args, cwd = workspaceRoot, env = process.env, logPath, shell = false }) {
  await mkdir(dirname(logPath), { recursive: true });
  const log = createWriteStream(logPath, { flags: "a" });
  const display = [executable, ...args].join(" ");
  log.write(`$ ${display}\n`);
  process.stdout.write(`\n$ ${display}\n`);
  const child = spawn(executable, args, { cwd, env, shell, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  const retain = (current, chunk) => `${current}${chunk}`.slice(-2_000_000);
  child.stdout.on("data", (chunk) => {
    const value = chunk.toString();
    stdout = retain(stdout, value);
    log.write(value);
    process.stdout.write(value);
  });
  child.stderr.on("data", (chunk) => {
    const value = chunk.toString();
    stderr = retain(stderr, value);
    log.write(value);
    process.stderr.write(value);
  });
  const errorPromise = once(child, "error").then(([error]) => { throw error; });
  const exitPromise = once(child, "exit").then(([code, signal]) => ({ code: code ?? 1, signal }));
  let exit;
  try {
    exit = await Promise.race([exitPromise, errorPromise]);
  } finally {
    log.end();
  }
  return { ...exit, stdout, stderr, display };
}

export function isoNow() {
  return new Date().toISOString();
}

export function elapsedMilliseconds(startedAt) {
  return Date.now() - new Date(startedAt).getTime();
}
