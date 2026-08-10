import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../app.js";

let app: FastifyInstance | undefined;
afterEach(async () => app?.close());

describe("production static serving", () => {
  it("serves only the web root across encoded, double-encoded, backslash, null-byte, and absolute-path probes", async () => {
    const root = await mkdtemp(join(tmpdir(), "atlas-static-"));
    const webRoot = resolve(root, "dist");
    const outside = resolve(root, "outside-secret.txt");
    await mkdir(webRoot, { recursive: true });
    await writeFile(resolve(webRoot, "index.html"), "<main>atlas-shell</main>");
    await writeFile(resolve(webRoot, "app.js"), "window.atlas=true;");
    await writeFile(outside, "STATIC_OUTSIDE_CANARY");
    app = await buildServer({ webRoot });

    const valid = await app.inject({ method: "GET", url: "/app.js" });
    expect(valid.statusCode).toBe(200);
    expect(valid.body).toContain("window.atlas=true");

    for (const url of [
      "/../outside-secret.txt",
      "/%2e%2e/outside-secret.txt",
      "/folder\\..\\outside-secret.txt"
    ]) {
      const response = await app.inject({ method: "GET", url });
      // Fastify's injector canonicalizes these before onRequest. The resulting
      // in-root SPA fallback is acceptable only while it cannot expose the
      // outside file.
      expect(response.statusCode).toBeLessThan(500);
      expect(response.body).not.toContain("STATIC_OUTSIDE_CANARY");
    }

    for (const url of [
      "/%252e%252e%252foutside-secret.txt",
      "/%2e%2e%5coutside-secret.txt",
      "/app.js%00.txt",
      `/${encodeURIComponent(dirname(outside))}/outside-secret.txt`
    ]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain("STATIC_OUTSIDE_CANARY");
    }
  });
});
