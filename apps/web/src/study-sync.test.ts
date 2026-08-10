import { describe, expect, it } from "vitest";
import { shouldApplyStudySnapshot } from "./study-sync.js";

describe("study snapshot ordering", () => {
  it("rejects stale canonical versions and equal-version snapshots with stale presentation state", () => {
    expect(shouldApplyStudySnapshot(7, 3, 8, 3)).toBe(false);
    expect(shouldApplyStudySnapshot(8, 2, 8, 3)).toBe(false);
  });

  it("accepts equal current state and newer canonical snapshots", () => {
    expect(shouldApplyStudySnapshot(8, 3, 8, 3)).toBe(true);
    expect(shouldApplyStudySnapshot(9, 2, 8, 3)).toBe(true);
  });
});
