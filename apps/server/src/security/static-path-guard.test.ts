import { describe, expect, it } from "vitest";
import { isUnsafeStaticRequestTarget } from "./static-path-guard.js";

describe("production static path guard", () => {
  const root = "C:\\atlas\\web\\dist";

  it.each([
    "/../outside.txt",
    "/%2e%2e/outside.txt",
    "/%252e%252e%252foutside.txt",
    "/%2e%2e%5coutside.txt",
    "/folder\\..\\outside.txt",
    "/asset%00.js",
    "/folder/%2Foutside.txt",
    "/folder/%255coutside.txt"
  ])("rejects traversal target %s", (target) => {
    expect(isUnsafeStaticRequestTarget(target, root)).toBe(true);
  });

  it.each(["/", "/assets/app.js", "/study/opaque-id", "/assets/name%20with%20space.js"])("allows an in-root target %s", (target) => {
    expect(isUnsafeStaticRequestTarget(target, root)).toBe(false);
  });
});
