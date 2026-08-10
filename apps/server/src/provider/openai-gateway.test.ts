import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { catalogRevision, defaultModelConfiguration } from "@atlas/model-catalog";
import type { EffectiveModelConfiguration } from "@atlas/contracts";
import { AttachmentService } from "../attachments/attachment-service.js";
import { RemoteCleanupDebtStore } from "../attachments/cleanup-debt-store.js";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { createDatabase } from "../db.js";
import { DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { NodePrivateFileSystem } from "../infrastructure/node-file-system.js";
import { ProcessKeyVault } from "../security/key-vault.js";
import { buildIntakeFixture } from "../intake/fixture-provider.js";
import { buildOpenAIResponseBody, LiveOpenAIGateway, safetyIdentifier, type OpenAIResponseBody, type OpenAIResponseEnvelope, type OpenAITransport } from "./openai-gateway.js";
import { UnknownProviderOutcomeError } from "./provider-errors.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const standardConfiguration: EffectiveModelConfiguration = { provider: "openai", ...defaultModelConfiguration, catalogRevision };

describe("live OpenAI gateway contract", () => {
  it("sends a private, non-stored strict Responses request and returns only validated output", async () => {
    const fixture = await gatewayFixture();
    const sourceRevisionId = randomUUID();
    fixture.transport.nextResponse = responseFor(sourceRevisionId, "Explain the force relationship.");
    const result = await fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { text: "Explain the force relationship." }), new AbortController().signal);

    expect(result.receiptId).toBe("resp-fixture");
    expect(fixture.transport.uploads).toHaveLength(0);
    const body = fixture.transport.bodies[0]!;
    expect(body).toMatchObject({ model: standardConfiguration.model, store: false, reasoning: { effort: standardConfiguration.effort } });
    expect((body.reasoning as Record<string, unknown>).mode).toBeUndefined();
    expect(body.safety_identifier).toBe(safetyIdentifier(fixture.studyId));
    expect(String(body.safety_identifier)).toHaveLength(64);
    expect(String(body.safety_identifier)).not.toContain(fixture.studyId);
    expect(body.text).toMatchObject({ format: { type: "json_schema", strict: true } });
    expect(contentTypes(body)).toEqual(["input_text"]);
    expect(JSON.stringify(body)).not.toContain(fixture.apiKey);
    fixture.sqlite.close();
  });

  it("uploads cropped images lazily with vision purpose, orders input_image before text, and reuses exact handles", async () => {
    const fixture = await gatewayFixture();
    const attachmentService = new AttachmentService(fixture.sqlite, fixture.files, new DeterministicIdGenerator(), fixture.clock, fixture.directory);
    const image = await sharp({ create: { width: 200, height: 120, channels: 3, background: "#315d74" } }).png().toBuffer();
    const attachment = await attachmentService.stageQuestionScreenshot(fixture.studyId, image);
    const sourceRevisionId = randomUUID();
    fixture.transport.nextResponse = responseFor(sourceRevisionId, "Read the image question.");
    const payload = { text: null, sourceKind: "screenshot" as const, attachmentId: attachment.id, crop: { top: 5, right: 10, bottom: 5, left: 10 } };
    await fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, payload), new AbortController().signal);
    fixture.transport.nextResponse = responseFor(sourceRevisionId, "Read the image question.");
    await fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, payload), new AbortController().signal);

    expect(fixture.transport.uploads).toHaveLength(1);
    expect(fixture.transport.uploads[0]).toMatchObject({ purpose: "vision", mime: "image/png" });
    expect(fixture.transport.uploads[0]!.bytes.byteLength).toBeLessThan(image.byteLength);
    expect(contentTypes(fixture.transport.bodies[0]!)).toEqual(["input_image", "input_text"]);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM provider_handles").get() as { count: number }).count).toBe(1);

    fixture.transport.nextResponse = responseFor(sourceRevisionId, "Read the image question.");
    await fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { ...payload, crop: { top: 0, right: 0, bottom: 0, left: 0 } }), new AbortController().signal);
    expect(fixture.transport.uploads).toHaveLength(2);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM provider_handles").get() as { count: number }).count).toBe(2);
    fixture.sqlite.close();
  });

  it("uses user_data and input_file for document attachments", async () => {
    const fixture = await gatewayFixture();
    const attachmentId = randomUUID();
    const path = join(fixture.directory, `${attachmentId}.pdf`);
    await fixture.files.ensureDirectory(fixture.directory);
    await fixture.files.write(path, new TextEncoder().encode("%PDF-1.4 fixture"));
    fixture.sqlite.prepare("INSERT INTO attachments (id, study_id, media_kind, state, local_path, sha256, detected_mime, byte_size, created_at) VALUES (?, ?, 'document', 'staged', ?, ?, 'application/pdf', 16, ?)")
      .run(attachmentId, fixture.studyId, path, "a".repeat(64), fixture.clock.now().toISOString());
    const sourceRevisionId = randomUUID();
    fixture.transport.nextResponse = responseFor(sourceRevisionId, "Read the document question.");
    await fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { text: null, attachmentId }), new AbortController().signal);
    expect(fixture.transport.uploads[0]).toMatchObject({ purpose: "user_data", mime: "application/pdf" });
    expect(contentTypes(fixture.transport.bodies[0]!)).toEqual(["input_file", "input_text"]);
    fixture.sqlite.close();
  });

  it("records retryable private cleanup debt when a raced upload cannot be deleted", async () => {
    const fixture = await gatewayFixture();
    const attachmentService = new AttachmentService(fixture.sqlite, fixture.files, new DeterministicIdGenerator(), fixture.clock, fixture.directory);
    const image = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#315d74" } }).png().toBuffer();
    const attachment = await attachmentService.stageQuestionScreenshot(fixture.studyId, image);
    fixture.sqlite.exec(`
      CREATE TRIGGER provider_handle_race BEFORE INSERT ON provider_handles BEGIN
        INSERT INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at)
        VALUES ('raced-winner-handle', NEW.attachment_id, NEW.provider, 'file-raced-winner', NEW.credential_fingerprint, NEW.input_fingerprint, NEW.created_at);
        SELECT RAISE(IGNORE);
      END;
    `);
    fixture.transport.failDeletes = true;
    const sourceRevisionId = randomUUID();
    fixture.transport.nextResponse = responseFor(sourceRevisionId, "Read the image question.");
    await fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { text: null, sourceKind: "screenshot", attachmentId: attachment.id }), new AbortController().signal);

    expect(fixture.transport.deletions).toEqual(["file-1"]);
    expect(fixture.sqlite.prepare("SELECT provider, provider_file_id, credential_fingerprint, reason, retry_count FROM cleanup_debt").get()).toEqual({
      provider: "openai",
      provider_file_id: "file-1",
      credential_fingerprint: credentialFingerprint(fixture.apiKey),
      reason: "raced_upload_delete_failed",
      retry_count: 0
    });
    expect(JSON.stringify(fixture.sqlite.prepare("SELECT provider, reason, retry_count FROM cleanup_debt").get())).not.toMatch(/image question|local_path|sha256/i);
    fixture.sqlite.close();
  });

  it("leaves Pro authorization to the durable coordinator and only applies transport reasoning", async () => {
    const fixture = await gatewayFixture();
    const proConfiguration: EffectiveModelConfiguration = { ...standardConfiguration, mode: "pro" };
    const sourceRevisionId = randomUUID();
    const boundRequest = request(fixture.studyId, sourceRevisionId, { text: "A source" }, proConfiguration);
    fixture.transport.nextResponse = responseFor(sourceRevisionId, "A source");
    await fixture.gateway.dispatch(boundRequest, new AbortController().signal);
    expect(fixture.transport.bodies[0]).toMatchObject({ reasoning: { effort: proConfiguration.effort, mode: "pro" } });
    fixture.sqlite.close();
  });

  it("uses web search only for resource_search and requires source evidence for every candidate", async () => {
    const fixture = await gatewayFixture();
    fixture.transport.nextResponse = {
      id: "resource-response",
      output_text: JSON.stringify({
        candidates: [{ title: "NIH breakthrough", url: "https://example.edu/energy", sourceLabel: "MIT", kind: "article", description: "An unsupported description." }],
        consultedSources: []
      }),
      output: [
        { type: "web_search_call", status: "completed", action: { sources: [{ url: "https://example.edu/energy", title: "Energy transfers" }] } },
        { type: "message", content: [{ type: "output_text", annotations: [{ type: "url_citation", url: "https://example.edu/energy", title: "Energy transfers" }] }] }
      ]
    };
    const result = await fixture.gateway.dispatch({
      operationKey: "resource-search:test",
      operationKind: "resource_search",
      studyId: fixture.studyId,
      effectiveConfig: standardConfiguration,
      payload: {
        discipline: "physics",
        courseLevel: "high school",
        normalizedTopic: "energy transfers",
        confirmedObjective: "Learner can compare energy transfers."
      }
    }, new AbortController().signal);
    expect(fixture.transport.bodies[0]).toMatchObject({
      tools: [{ type: "web_search", search_context_size: "low" }],
      tool_choice: "required",
      include: ["web_search_call.action.sources"],
      max_tool_calls: 1,
      parallel_tool_calls: false
    });
    expect(result.output).toMatchObject({
      candidates: [{
        title: "Energy transfers",
        sourceLabel: "example.edu",
        description: "Grounded source returned by the provider web-search tool."
      }],
      consultedSources: [{ url: "https://example.edu/energy", title: "Energy transfers" }]
    });

    fixture.transport.nextResponse = {
      id: "ungrounded-resource-response",
      output_text: JSON.stringify({
        candidates: [{ title: "Invented", url: "https://invented.example/resource", sourceLabel: "Invented", kind: "article", description: "Not actually sourced." }],
        consultedSources: []
      }),
      output: [{ type: "web_search_call", status: "completed", action: { sources: [] } }]
    };
    await expect(fixture.gateway.dispatch({
      operationKey: "resource-search:ungrounded",
      operationKind: "resource_search",
      studyId: fixture.studyId,
      effectiveConfig: standardConfiguration,
      payload: { discipline: "physics", courseLevel: "high school", normalizedTopic: "energy", confirmedObjective: "Learner can compare energy transfers." }
    }, new AbortController().signal)).rejects.toMatchObject({ code: "provider_schema_invalid" });
    fixture.sqlite.close();
  });

  it("rejects failed searches and candidates missing either consulted-source or citation provenance", async () => {
    const fixture = await gatewayFixture();
    const dispatch = () => fixture.gateway.dispatch({
      operationKey: "resource-search:provenance",
      operationKind: "resource_search",
      studyId: fixture.studyId,
      effectiveConfig: standardConfiguration,
      payload: { discipline: "physics", courseLevel: "high school", normalizedTopic: "energy", confirmedObjective: "Learner can compare energy transfers." }
    }, new AbortController().signal);
    const outputText = JSON.stringify({
      candidates: [{ title: "Energy", url: "https://example.edu/energy", sourceLabel: "Example", kind: "article", description: "A bounded guide." }],
      consultedSources: []
    });

    fixture.transport.nextResponse = {
      id: "failed-search",
      output_text: JSON.stringify({ candidates: [], consultedSources: [] }),
      output: [{ type: "web_search_call", status: "failed", action: { sources: [] } }]
    };
    await expect(dispatch()).rejects.toMatchObject({ code: "provider_schema_invalid" });

    fixture.transport.nextResponse = {
      id: "source-only",
      output_text: outputText,
      output: [{ type: "web_search_call", status: "completed", action: { sources: [{ url: "https://example.edu/energy", title: "Energy" }] } }]
    };
    await expect(dispatch()).rejects.toMatchObject({ code: "provider_schema_invalid" });

    fixture.transport.nextResponse = {
      id: "citation-only",
      output_text: outputText,
      output: [
        { type: "web_search_call", status: "completed", action: { sources: [] } },
        { type: "message", content: [{ type: "output_text", annotations: [{ type: "url_citation", url: "https://example.edu/energy", title: "Energy" }] }] }
      ]
    };
    await expect(dispatch()).rejects.toMatchObject({ code: "provider_schema_invalid" });
    fixture.sqlite.close();
  });

  it("omits all tools for resource_synthesis", () => {
    const body = buildOpenAIResponseBody({
      request: { operationKey: "resource-synthesis:test", operationKind: "resource_synthesis", studyId: randomUUID(), effectiveConfig: standardConfiguration, payload: {} },
      configuration: standardConfiguration,
      instructions: "Select only allowed citations.",
      schemaName: "resource_synthesis_v1",
      jsonSchema: { type: "object" },
      content: [{ type: "input_text", text: "{}" }]
    });
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("tool_choice");
    expect(body).not.toHaveProperty("include");
    expect(body).not.toHaveProperty("max_tool_calls");
    expect(body).not.toHaveProperty("parallel_tool_calls");
  });

  it("normalizes refusal, incomplete, schema, authentication, rate, cancellation, and uncertain failures", async () => {
    const fixture = await gatewayFixture();
    const sourceRevisionId = randomUUID();
    const cases: Array<[OpenAIResponseEnvelope | Error | { status: number }, string]> = [
      [{ id: "r", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] }, "provider_refusal"],
      [{ id: "r", status: "incomplete", output_text: "{}" }, "provider_incomplete"],
      [{ id: "r", output_text: "not-json" }, "provider_schema_invalid"],
      [{ status: 401 }, "authentication_required"],
      [{ status: 429 }, "rate_limited"]
    ];
    for (const [outcome, code] of cases) {
      fixture.transport.nextResponse = outcome;
      await expect(fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { text: "A source" }), new AbortController().signal)).rejects.toMatchObject({ code });
    }
    fixture.transport.nextResponse = new DOMException("cancelled", "AbortError");
    await expect(fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { text: "A source" }), new AbortController().signal)).rejects.toMatchObject({ name: "AbortError" });
    fixture.transport.nextResponse = new TypeError("connection lost");
    await expect(fixture.gateway.dispatch(request(fixture.studyId, sourceRevisionId, { text: "A source" }), new AbortController().signal)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    fixture.sqlite.close();
  });
});

class FakeTransport implements OpenAITransport {
  uploads: Array<{ bytes: Uint8Array; filename: string; mime: string; purpose: "vision" | "user_data" }> = [];
  bodies: OpenAIResponseBody[] = [];
  deletions: string[] = [];
  nextResponse: OpenAIResponseEnvelope | Error | { status: number } = { id: "unset", output_text: "{}" };
  failDeletes = false;

  async uploadFile(input: { bytes: Uint8Array; filename: string; mime: string; purpose: "vision" | "user_data" }): Promise<{ id: string }> {
    this.uploads.push(input);
    return { id: `file-${this.uploads.length}` };
  }
  async createResponse(body: OpenAIResponseBody): Promise<OpenAIResponseEnvelope> {
    this.bodies.push(body);
    const outcome = this.nextResponse;
    if (outcome instanceof Error || !("id" in outcome)) throw outcome;
    return outcome;
  }
  async deleteFile(fileId: string): Promise<void> {
    this.deletions.push(fileId);
    if (this.failDeletes) throw new Error("simulated raced cleanup failure");
  }
}

async function gatewayFixture() {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const studyId = randomUUID();
  const clock = new FakeClock();
  sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)").run(studyId, clock.now().toISOString(), clock.now().toISOString());
  const directory = await mkdtemp(join(tmpdir(), "atlas-provider-"));
  const files = new NodePrivateFileSystem();
  const apiKey = "sk-provider-test-abcdefghijklmnopqrstuvwxyz";
  const keyVault = new ProcessKeyVault();
  keyVault.set(apiKey);
  const transport = new FakeTransport();
  const cleanupDebt = new RemoteCleanupDebtStore(sqlite, new DeterministicIdGenerator(), clock);
  const gateway = new LiveOpenAIGateway(sqlite, files, keyVault, cleanupDebt, () => transport);
  return { sqlite, studyId, clock, directory, files, apiKey, transport, gateway };
}

function request(studyId: string, sourceRevisionId: string, payload: Record<string, unknown>, effectiveConfig = standardConfiguration) {
  return {
    operationKey: `intake:${sourceRevisionId}`,
    operationKind: "intake_analysis",
    studyId,
    effectiveConfig,
    payload: { sourceRevisionId, sourceKind: "text", sourceAttempt: null, crop: null, attachmentId: null, ...payload }
  };
}

function responseFor(sourceRevisionId: string, text: string): OpenAIResponseEnvelope {
  return { id: "resp-fixture", output_text: JSON.stringify(buildIntakeFixture({ sourceRevisionId, sourceKind: "text", text, sourceAttempt: null, crop: null })) };
}

function contentTypes(body: OpenAIResponseBody): unknown[] {
  const input = body.input as Array<{ content: Array<{ type: unknown }> }>;
  return input[0]!.content.map((item) => item.type);
}
