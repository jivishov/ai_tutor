import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { workspaceRoot } from "./lib.mjs";

test("release check isolates Playwright output and verifies prior evidence survives", async () => {
  const source = await readFile(resolve(workspaceRoot, "tools/release/release-check.mjs"), "utf8");
  assert.match(source, /--output=test-results\/playwright-release/);
  assert.match(source, /PLAYWRIGHT_JSON_OUTPUT_FILE/);
  assert.match(source, /assert-release-evidence\.mjs/);
});

test("Windows pnpm commands use a shell while native commands remain direct", async () => {
  const source = await readFile(resolve(workspaceRoot, "tools/release/release-check.mjs"), "utf8");
  assert.match(source, /shell: process\.platform === "win32"/);
  assert.match(source, /const node = .*executable: process\.execPath/);
});

test("private-canary scanning includes the actual release output root", async () => {
  const source = await readFile(resolve(workspaceRoot, "tools/release/private-canary-scan.mjs"), "utf8");
  assert.match(source, /ATLAS_RELEASE_OUTPUT_DIRECTORY/);
  assert.match(source, /release_files_and_logs/);
  assert.match(source, /roots\.push/);
});

test("retention verification expects the production smoke artifact actually emitted", async () => {
  const source = await readFile(resolve(workspaceRoot, "tools/release/assert-release-evidence.mjs"), "utf8");
  assert.match(source, /"production-smoke\.json"/);
  assert.doesNotMatch(source, /"smoke-report\.json"/);
});
