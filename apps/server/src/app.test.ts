import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { healthResponseSchema, publicModelCatalogSchema, readinessResponseSchema } from "@atlas/contracts";
import { buildServer } from "./app.js";
import { RuntimeReadinessState } from "./runtime/readiness.js";

let app: FastifyInstance | undefined;

afterEach(async () => app?.close());

describe("foundation server", () => {
  it("serves a typed health response", async () => {
    app = await buildServer({ serveWeb: false });
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(healthResponseSchema.parse(response.json()).status).toBe("ok");
    const readiness = await app.inject({ method: "GET", url: "/api/readiness" });
    expect(readinessResponseSchema.parse(readiness.json())).toEqual({ status: "ready", reasons: [] });
  }, 15_000);

  it("serves only the sanitized catalog", async () => {
    app = await buildServer({ serveWeb: false });
    const response = await app.inject({ method: "GET", url: "/api/settings/catalog" });
    const catalog = publicModelCatalogSchema.parse(response.json());
    expect(catalog.models.length).toBeGreaterThan(0);
    expect(response.body).not.toContain("providerFamily");
  });

  it("keeps liveness available while blocking application work behind sanitized readiness", async () => {
    app = await buildServer({ serveWeb: false, readiness: new RuntimeReadinessState(["data_root_conflict"]) });
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    const readiness = await app.inject({ method: "GET", url: "/api/readiness" });
    expect(readinessResponseSchema.parse(readiness.json())).toEqual({ status: "not_ready", reasons: ["data_root_conflict"] });
    const blocked = await app.inject({ method: "GET", url: "/api/studies" });
    expect(blocked.statusCode).toBe(503);
    expect(blocked.json()).toMatchObject({
      code: "not_ready",
      message: "Local study data is not ready. Run pnpm data:doctor in this project terminal, then follow the reported recovery step.",
      status: "not_ready",
      reasons: ["data_root_conflict"]
    });
    expect(blocked.body).not.toMatch(/[A-Z]:\\|atlas\.db|\.data/i);
  });
});
