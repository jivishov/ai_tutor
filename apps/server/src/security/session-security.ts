import { timingSafeEqual } from "node:crypto";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Clock, IdGenerator } from "../infrastructure/ports.js";

const sessionCookieName = "atlas_session";

type Session = { csrfToken: string; createdAt: number };

export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly ids: IdGenerator, private readonly clock: Clock) {}

  create(): { sessionId: string; csrfToken: string } {
    const sessionId = this.ids.next();
    const csrfToken = this.ids.next();
    this.sessions.set(sessionId, { csrfToken, createdAt: this.clock.now().getTime() });
    return { sessionId, csrfToken };
  }

  get(sessionId: string | undefined): Session | undefined { return sessionId ? this.sessions.get(sessionId) : undefined; }
}

export async function registerSessionSecurity(app: FastifyInstance, store: SessionStore): Promise<void> {
  const publicOrigin = publicOriginFromEnvironment(process.env.ATLAS_PUBLIC_ORIGIN);
  const publicHost = publicOrigin ? new URL(publicOrigin).host : null;
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'"],
        frameSrc: ["https://www.youtube-nocookie.com"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"]
      }
    },
    crossOriginEmbedderPolicy: false
  });
  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute",
    allowList: (request) => !request.url.startsWith("/api/"),
    keyGenerator: (request) => request.cookies[sessionCookieName] ?? request.ip
  });

  let activeMutations = 0;
  const countedMutations = new WeakSet<FastifyRequest>();
  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/api/health" && !request.headers.origin) return;
    const host = request.headers.host ?? "";
    if (!isAllowedHost(host, publicHost)) return reply.code(400).send({ code: "invalid_host" });

    const origin = request.headers.origin;
    if (origin && !isAllowedOrigin(origin, publicOrigin)) return reply.code(403).send({ code: "invalid_origin" });
    if (request.headers["sec-fetch-site"] === "cross-site") return reply.code(403).send({ code: "cross_site_request" });

    if (isMutation(request) && request.url.startsWith("/api/")) {
      if (activeMutations >= 8) return reply.code(503).send({ code: "concurrency_limit" });
      activeMutations += 1;
      countedMutations.add(request);
      const session = store.get(request.cookies[sessionCookieName]);
      const suppliedToken = request.headers["x-csrf-token"];
      if (!session || typeof suppliedToken !== "string" || !safeEqual(session.csrfToken, suppliedToken)) {
        countedMutations.delete(request);
        activeMutations -= 1;
        return reply.code(403).send({ code: "csrf_failed" });
      }
    }
  });

  app.addHook("onResponse", async (request) => {
    if (countedMutations.delete(request)) activeMutations = Math.max(0, activeMutations - 1);
  });

  app.addHook("onSend", async (request, reply, payload) => {
    if (isMutation(request) || request.url.startsWith("/api/settings/") || request.url.startsWith("/api/studies")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  app.get("/api/session", async (request, reply) => {
    const existing = store.get(request.cookies[sessionCookieName]);
    if (existing) return { csrfToken: existing.csrfToken };
    const created = store.create();
    reply.setCookie(sessionCookieName, created.sessionId, { httpOnly: true, sameSite: "strict", secure: publicOrigin !== null, path: "/" });
    return { csrfToken: created.csrfToken };
  });
}

function isMutation(request: FastifyRequest): boolean { return !["GET", "HEAD", "OPTIONS"].includes(request.method); }
function isAllowedHost(host: string, publicHost: string | null): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) || (publicHost !== null && host === publicHost);
}
function isAllowedOrigin(origin: string, publicOrigin: string | null): boolean {
  if (publicOrigin !== null && origin === publicOrigin) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && ["4173", "4318", "4417", "4418"].includes(url.port);
  } catch { return false; }
}
function publicOriginFromEnvironment(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.origin : null;
  } catch { return null; }
}
function safeEqual(expected: string, actual: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}
