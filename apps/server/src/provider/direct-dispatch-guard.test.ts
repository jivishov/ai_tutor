import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const permitted = new Set([
  "provider/operation-coordinator.ts",
  "intake/fixture-provider.ts"
]);

describe("provider dispatch architecture guard", () => {
  it("keeps production inference dispatch inside the coordinator boundary", () => {
    const offenders = sourceFiles(sourceRoot).flatMap((path) => {
      const local = relative(sourceRoot, path).replaceAll("\\", "/");
      if (local.endsWith(".test.ts") || permitted.has(local)) return [];
      return /\.dispatch\s*\(/.test(readFileSync(path, "utf8")) ? [local] : [];
    });
    expect(offenders).toEqual([]);
  });
});

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = resolve(directory, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
  });
}
