import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/**/*.live.test.ts"],
    testTimeout: 180_000,
    hookTimeout: 30_000,
    passWithNoTests: false
  }
});
