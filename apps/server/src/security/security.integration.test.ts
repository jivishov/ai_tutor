import { beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../app.js";
import { DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { ProcessKeyVault } from "./key-vault.js";
import { SessionStore } from "./session-security.js";

describe("local trust boundary", () => {
  let app: FastifyInstance;
  let vault: ProcessKeyVault;

  beforeEach(async () => {
    const clock = new FakeClock();
    vault = new ProcessKeyVault(undefined);
    app = await buildServer({ serveWeb: false, dependencies: { keyVault: vault, sessions: new SessionStore(new DeterministicIdGenerator(), clock) } });
  });

  it("rejects invalid hosts, origins, fetch metadata, and missing CSRF", async () => {
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { host: "attacker.example" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { origin: "https://attacker.example" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { "sec-fetch-site": "cross-site" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/settings/key", payload: { apiKey: "sk-test-abcdefghijklmnopqrstuvwxyz" } })).statusCode).toBe(403);
    await app.close();
  });

  it("sets an HttpOnly SameSite session and accepts only its matching CSRF token", async () => {
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const rawCookie = session.headers["set-cookie"];
    const cookie = Array.isArray(rawCookie) ? rawCookie[0] : rawCookie;
    expect(cookie).toContain("HttpOnly");
    expect(cookie?.toLowerCase()).toContain("samesite=strict");
    const csrfToken = session.json<{ csrfToken: string }>().csrfToken;
    const headers = { cookie: cookie?.split(";")[0] ?? "", "x-csrf-token": csrfToken, origin: "http://127.0.0.1:4173" };
    const canary = "sk-test-SECRET-CANARY-abcdefghijklmnopqrstuvwxyz";
    const set = await app.inject({ method: "POST", url: "/api/settings/key", headers, payload: { apiKey: canary } });
    expect(set.statusCode).toBe(204);
    expect(set.headers["cache-control"]).toBe("no-store");
    const e2eOrigin = await app.inject({ method: "POST", url: "/api/studies", headers: { ...headers, origin: "http://127.0.0.1:4417" } });
    expect(e2eOrigin.statusCode).toBe(201);
    expect(e2eOrigin.headers["cache-control"]).toBe("no-store");
    const status = await app.inject({ method: "GET", url: "/api/settings/key-status", headers: { cookie: headers.cookie } });
    expect(status.json()).toEqual({ configured: true, source: "memory" });
    expect(status.body).not.toContain(canary);
    expect((await app.inject({ method: "DELETE", url: "/api/settings/key", headers })).statusCode).toBe(204);
    expect(vault.status()).toEqual({ configured: false, source: "none" });
    await app.close();
  });

  it("reports environment fallback without exposing any key fragment", async () => {
    await app.close();
    const environmentCanary = "sk-env-SECRET-CANARY-abcdefghijklmnopqrstuvwxyz";
    const environmentVault = new ProcessKeyVault(environmentCanary);
    app = await buildServer({ serveWeb: false, dependencies: { keyVault: environmentVault } });
    const response = await app.inject({ method: "GET", url: "/api/settings/key-status" });
    expect(response.json()).toEqual({ configured: true, source: "environment" });
    expect(response.body).not.toContain(environmentCanary);
    await app.close();
  });

  it("allows only the learner-started privacy-enhanced media frame origin", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    const policy = String(response.headers["content-security-policy"] ?? "");
    expect(policy).toContain("frame-src https://www.youtube-nocookie.com");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/frame-src[^;]*(?:\*|youtube\.com(?!-nocookie))/u);
    await app.close();
  });
});
