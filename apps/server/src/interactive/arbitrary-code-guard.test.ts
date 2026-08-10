import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

describe("interactive production source guard", () => {
  it("contains no arbitrary execution, computed import, shader, iframe, or WebGL surface", () => {
    const roots = [
      resolve(workspaceRoot, "packages/interactive-runtime/src"),
      resolve(workspaceRoot, "apps/web/src/interactive"),
      resolve(workspaceRoot, "apps/server/src/interactive")
    ];
    const offenders: string[] = [];
    const banned = [
      /\beval\s*\(/u,
      /\bnew\s+Function\b/u,
      /\bFunction\s*\(/u,
      /\bimport\s*\(\s*[^"']/u,
      /dangerouslySetInnerHTML/u,
      /\bWebGL\b/u,
      /\bshader\b/iu,
      /<iframe\b/iu
    ];
    for (const root of roots) for (const path of sourceFiles(root)) {
      if (path.endsWith("arbitrary-code-guard.test.ts")) continue;
      const source = readFileSync(path, "utf8");
      if (banned.some((pattern) => pattern.test(source))) offenders.push(relative(workspaceRoot, path));
    }
    expect(offenders).toEqual([]);
  });
});

function sourceFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if ([".ts", ".tsx"].includes(extname(path)) && !path.endsWith(".test.ts") && !path.endsWith(".test.tsx")) files.push(path);
  }
  return files;
}
