import { createHash } from "node:crypto";
import OpenAI, { APIConnectionError, APIError, toFile } from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import sharp from "sharp";
import type Database from "better-sqlite3";
import type { CropRegion, EffectiveModelConfiguration } from "@atlas/contracts";
import { supportsConfiguration, supportsOperationConfiguration } from "@atlas/model-catalog";
import type { OpenAIGateway, PrivateFileSystem, ProviderDispatchHooks, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { RemoteCleanupDebtStore } from "../attachments/cleanup-debt-store.js";
import { ProcessKeyVault } from "../security/key-vault.js";
import { getOperationDefinition } from "./operation-registry.js";
import { ProviderGatewayError, UnknownProviderOutcomeError } from "./provider-errors.js";
import { resourceSearchProviderOutputSchema } from "../resources/private-contracts.js";

export type OpenAIResponseEnvelope = {
  id: string;
  status?: string;
  output_text?: string;
  incomplete_details?: unknown;
  output?: Array<{
    type?: string;
    status?: string;
    action?: { sources?: Array<{ url?: string; title?: string }> };
    content?: Array<{
      type?: string;
      refusal?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
};

export type OpenAIResponseBody = Record<string, unknown>;

export interface OpenAITransport {
  uploadFile(input: { bytes: Uint8Array; filename: string; mime: string; purpose: "vision" | "user_data" }): Promise<{ id: string }>;
  createResponse(body: OpenAIResponseBody, signal: AbortSignal): Promise<OpenAIResponseEnvelope>;
  deleteFile(fileId: string): Promise<void>;
}

type AttachmentRow = {
  id: string;
  study_id: string;
  local_path: string;
  sha256: string;
  detected_mime: string;
  width: number | null;
  height: number | null;
};

type ProviderPayload = {
  sourceRevisionId?: string;
  sourceKind?: "text" | "screenshot";
  text?: string | null;
  sourceAttempt?: string | null;
  crop?: CropRegion | null;
  attachmentId?: string | null;
} & Record<string, unknown>;

export class LiveOpenAIGateway implements OpenAIGateway {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly files: PrivateFileSystem,
    private readonly keyVault: ProcessKeyVault,
    private readonly cleanupDebt: RemoteCleanupDebtStore,
    private readonly transportFactory: (apiKey: string) => OpenAITransport = createSdkTransport
  ) {}

  async dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const configuration = requireConfiguration(request.effectiveConfig);
    const studyId = request.studyId;
    if (!studyId) throw new ProviderGatewayError("provider_failed");
    const apiKey = this.keyVault.get();
    if (!apiKey) throw new ProviderGatewayError("authentication_required");
    const transport = this.transportFactory(apiKey);
    const definition = getOperationDefinition(request.operationKind);
    if (!supportsOperationConfiguration(definition.kind, configuration.model)) {
      throw new ProviderGatewayError(definition.kind === "resource_search" ? "web_search_unsupported" : "model_unavailable");
    }
    const payload = request.payload as ProviderPayload;
    try {
      const content: Array<Record<string, unknown>> = [];
      if (payload.attachmentId) {
        const attachment = this.requireAttachment(studyId, payload.attachmentId);
        const handle = await this.uploadOrReuse(attachment, payload.crop ?? null, apiKey, transport, hooks);
        content.push(attachment.detected_mime.startsWith("image/")
          ? { type: "input_image", file_id: handle, detail: "high" }
          : { type: "input_file", file_id: handle });
      }
      content.push({ type: "input_text", text: providerInputText(payload) });
      const body = buildOpenAIResponseBody({ request, configuration, instructions: definition.prompt, schemaName: definition.schemaName, jsonSchema: definition.jsonSchema, content });
      hooks?.onInferenceBoundary?.();
      const response = await transport.createResponse(body, signal);
      const refusal = response.output?.flatMap((item) => item.content ?? []).find((item) => item.type === "refusal")?.refusal;
      if (refusal) throw new ProviderGatewayError("provider_refusal");
      if (response.status === "incomplete" || response.incomplete_details) throw new ProviderGatewayError("provider_incomplete");
      if (!response.output_text) throw new ProviderGatewayError("provider_schema_invalid");
      let parsed: unknown;
      try { parsed = JSON.parse(response.output_text); }
      catch (error) { throw new ProviderGatewayError("provider_schema_invalid", { cause: error }); }
      const unwrappedOutput = definition.outputEnvelopeKey ? unwrapProviderOutput(parsed, definition.outputEnvelopeKey) : parsed;
      let providerOutput: unknown;
      try { providerOutput = definition.decodeProviderOutput(unwrappedOutput); }
      catch (error) { throw new ProviderGatewayError("provider_schema_invalid", { cause: error }); }
      const candidateOutput = request.operationKind === "resource_search" ? groundResourceSearchOutput(providerOutput, response) : providerOutput;
      const validated = definition.outputSchema.safeParse(candidateOutput);
      if (!validated.success) throw new ProviderGatewayError("provider_schema_invalid", { cause: validated.error });
      return { receiptId: response.id, output: validated.data };
    } catch (error) {
      throw normalizeProviderError(error, signal);
    }
  }

  async deleteFile(providerFileId: string): Promise<"deleted" | "already_deleted"> {
    const apiKey = this.keyVault.get();
    if (!apiKey) throw new ProviderGatewayError("authentication_required");
    try {
      await this.transportFactory(apiKey).deleteFile(providerFileId);
      return "deleted";
    } catch (error) {
      if (providerStatus(error) === 404) return "already_deleted";
      throw normalizeProviderError(error);
    }
  }

  private requireAttachment(studyId: string, attachmentId: string): AttachmentRow {
    const attachment = this.sqlite.prepare(
      "SELECT id, study_id, local_path, sha256, detected_mime, width, height FROM attachments WHERE id = ? AND study_id = ? AND deleted_at IS NULL"
    ).get(attachmentId, studyId) as AttachmentRow | undefined;
    if (!attachment) throw new ProviderGatewayError("provider_failed");
    return attachment;
  }

  private async uploadOrReuse(attachment: AttachmentRow, crop: CropRegion | null, apiKey: string, transport: OpenAITransport, hooks?: ProviderDispatchHooks): Promise<string> {
    const credential = credentialFingerprint(apiKey);
    const inputFingerprint = createHash("sha256").update(attachment.sha256).update(JSON.stringify(crop ?? {})).digest("hex");
    const existing = this.sqlite.prepare(
      "SELECT provider_file_id FROM provider_handles WHERE attachment_id = ? AND provider = 'openai' AND credential_fingerprint = ? AND input_fingerprint = ? AND deleted_at IS NULL"
    ).get(attachment.id, credential, inputFingerprint) as { provider_file_id: string } | undefined;
    if (existing) return existing.provider_file_id;

    const original = await this.files.read(attachment.local_path);
    const prepared = await prepareAttachment(original, attachment, crop);
    const purpose = attachment.detected_mime.startsWith("image/") ? "vision" : "user_data";
    hooks?.onUploadBoundary?.();
    const uploaded = await transport.uploadFile({ bytes: prepared.bytes, filename: prepared.filename, mime: prepared.mime, purpose });
    const id = createHash("sha256").update(`${attachment.id}:${credential}:${inputFingerprint}`).digest("hex").slice(0, 32);
    const inserted = this.sqlite.prepare(
      "INSERT OR IGNORE INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at) VALUES (?, ?, 'openai', ?, ?, ?, ?)"
    ).run(id, attachment.id, uploaded.id, credential, inputFingerprint, new Date().toISOString());
    if (inserted.changes === 1) return uploaded.id;
    const raced = this.sqlite.prepare(
      "SELECT provider_file_id FROM provider_handles WHERE attachment_id = ? AND provider = 'openai' AND credential_fingerprint = ? AND input_fingerprint = ? AND deleted_at IS NULL"
    ).get(attachment.id, credential, inputFingerprint) as { provider_file_id: string } | undefined;
    if (!raced) {
      try { await transport.deleteFile(uploaded.id); }
      catch { this.recordRacedUploadDebt(attachment.study_id, uploaded.id, credential); }
      throw new ProviderGatewayError("provider_failed");
    }
    try { await transport.deleteFile(uploaded.id); }
    catch { this.recordRacedUploadDebt(attachment.study_id, uploaded.id, credential); }
    return raced.provider_file_id;
  }

  private recordRacedUploadDebt(studyId: string, providerFileId: string, fingerprint: string): void {
    this.cleanupDebt.record({
      studyId,
      provider: "openai",
      providerFileId,
      credentialFingerprint: fingerprint,
      reason: "raced_upload_delete_failed"
    });
  }
}

function unwrapProviderOutput(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.prototype.hasOwnProperty.call(value, key)) {
    throw new ProviderGatewayError("provider_schema_invalid");
  }
  return (value as Record<string, unknown>)[key];
}

export function buildOpenAIResponseBody(input: {
  request: ProviderOperationRequest;
  configuration: EffectiveModelConfiguration;
  instructions: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  content: Array<Record<string, unknown>>;
}): OpenAIResponseBody {
  const allowedTools = getOperationDefinition(input.request.operationKind).allowedTools;
  return {
    model: input.configuration.model,
    store: false,
    instructions: input.instructions,
    reasoning: { effort: input.configuration.effort, ...(input.configuration.mode === "pro" ? { mode: "pro" } : {}) },
    safety_identifier: safetyIdentifier(input.request.studyId ?? "local-study"),
    input: [{ role: "user", content: input.content }],
    text: { format: { type: "json_schema", name: input.schemaName, strict: true, schema: input.jsonSchema } },
    ...(allowedTools.includes("web_search") ? {
      tools: [{ type: "web_search", search_context_size: "low" }],
      tool_choice: "required",
      include: ["web_search_call.action.sources"],
      max_tool_calls: 1,
      parallel_tool_calls: false
    } : {})
  };
}

function groundResourceSearchOutput(raw: unknown, response: OpenAIResponseEnvelope): unknown {
  const parsed = resourceSearchProviderOutputSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderGatewayError("provider_schema_invalid", { cause: parsed.error });
  const evidence = extractWebSearchEvidence(response);
  if (evidence.callCount !== 1 || !evidence.completed) throw new ProviderGatewayError("provider_schema_invalid");
  const citationUrls = new Set(evidence.citations.map((source) => comparableCitationUrl(source.url)));
  const groundedSources = evidence.sources.filter((source) => citationUrls.has(comparableCitationUrl(source.url)));
  const sourceByUrl = new Map(groundedSources.map((source) => [comparableCitationUrl(source.url), source]));
  if (parsed.data.candidates.some((candidate) => !sourceByUrl.has(comparableCitationUrl(candidate.url)))) {
    throw new ProviderGatewayError("provider_schema_invalid");
  }
  return {
    candidates: parsed.data.candidates.map((candidate) => {
      const source = sourceByUrl.get(comparableCitationUrl(candidate.url));
      if (!source) throw new ProviderGatewayError("provider_schema_invalid");
      const hostname = new URL(source.url).hostname.toLowerCase().replace(/^www\./u, "");
      return {
        ...candidate,
        title: source.title ?? `Resource from ${hostname}`,
        sourceLabel: hostname,
        description: "Grounded source returned by the provider web-search tool."
      };
    }),
    consultedSources: [...sourceByUrl.values()].slice(0, 24)
  };
}

function extractWebSearchEvidence(response: OpenAIResponseEnvelope): {
  callCount: number;
  completed: boolean;
  sources: Array<{ url: string; title: string | null }>;
  citations: Array<{ url: string; title: string | null }>;
} {
  let callCount = 0;
  let completed = false;
  const sources = new Map<string, { url: string; title: string | null }>();
  const citations = new Map<string, { url: string; title: string | null }>();
  for (const item of response.output ?? []) {
    if (item.type === "web_search_call") {
      callCount += 1;
      completed = completed || item.status === "completed";
      for (const source of item.action?.sources ?? []) addSource(sources, source.url, source.title);
    }
    if (item.type === "message") {
      for (const content of item.content ?? []) {
        for (const annotation of content.annotations ?? []) {
          if (annotation.type === "url_citation") addSource(citations, annotation.url, annotation.title);
        }
      }
    }
  }
  return { callCount, completed, sources: [...sources.values()], citations: [...citations.values()] };

  function addSource(target: Map<string, { url: string; title: string | null }>, url: string | undefined, title: string | undefined): void {
    if (!url) return;
    try {
      const key = comparableCitationUrl(url);
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return;
      target.set(key, { url: parsed.toString(), title: title?.trim().slice(0, 300) || null });
    } catch { /* Invalid evidence cannot ground a candidate. */ }
  }
}

function comparableCitationUrl(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:") throw new ProviderGatewayError("provider_schema_invalid");
  parsed.hash = "";
  parsed.hostname = parsed.hostname.toLowerCase();
  if (parsed.port === "443") parsed.port = "";
  return parsed.toString();
}

export function safetyIdentifier(studyId: string): string {
  return createHash("sha256").update("adaptive-learning-atlas:safety:v1:").update(studyId).digest("hex");
}

function requireConfiguration(configuration: EffectiveModelConfiguration | undefined): EffectiveModelConfiguration {
  if (!configuration || configuration.provider !== "openai" || !supportsConfiguration(configuration.model, configuration.effort, configuration.mode)) {
    throw new ProviderGatewayError("model_unavailable");
  }
  return configuration;
}

function providerInputText(payload: ProviderPayload): string {
  const providerPayload = Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "attachmentId" && key !== "crop"));
  return JSON.stringify({
    ...providerPayload,
    instruction: "Return only the requested strict JSON object. Do not include chain-of-thought or hidden reasoning."
  });
}

async function prepareAttachment(bytes: Uint8Array, attachment: AttachmentRow, crop: CropRegion | null): Promise<{ bytes: Uint8Array; filename: string; mime: string }> {
  const cropped = crop && Object.values(crop).some((value) => value > 0);
  if (!cropped || !attachment.width || !attachment.height || !attachment.detected_mime.startsWith("image/")) {
    return { bytes, filename: `${attachment.id}.${extensionFor(attachment.detected_mime)}`, mime: attachment.detected_mime };
  }
  const left = Math.floor(attachment.width * crop.left / 100);
  const top = Math.floor(attachment.height * crop.top / 100);
  const width = Math.max(1, attachment.width - left - Math.floor(attachment.width * crop.right / 100));
  const height = Math.max(1, attachment.height - top - Math.floor(attachment.height * crop.bottom / 100));
  const output = await sharp(bytes).extract({ left, top, width, height }).png().toBuffer();
  return { bytes: output, filename: `${attachment.id}-crop.png`, mime: "image/png" };
}

function extensionFor(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "application/pdf") return "pdf";
  return "png";
}

function createSdkTransport(apiKey: string): OpenAITransport {
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  return {
    async uploadFile(input) {
      const file = await toFile(input.bytes, input.filename, { type: input.mime });
      return client.files.create({ file, purpose: input.purpose });
    },
    async createResponse(body, signal) {
      return client.responses.create(body as ResponseCreateParamsNonStreaming, { signal }) as Promise<OpenAIResponseEnvelope>;
    },
    async deleteFile(fileId) { await client.files.delete(fileId); }
  };
}

function normalizeProviderError(error: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return new DOMException("Cancelled", "AbortError");
  if (error instanceof ProviderGatewayError || error instanceof UnknownProviderOutcomeError) return error;
  const status = providerStatus(error);
  if (status === 401 || status === 403) return new ProviderGatewayError("authentication_required", { cause: error });
  if (status === 429) return new ProviderGatewayError("rate_limited", { cause: error });
  if (status === 404) return new ProviderGatewayError("model_unavailable", { cause: error });
  if (error instanceof APIConnectionError || (status === null && error instanceof TypeError)) return new UnknownProviderOutcomeError({ cause: error });
  return new ProviderGatewayError("provider_failed", { cause: error });
}

function providerStatus(error: unknown): number | null {
  if (error instanceof APIError) return error.status;
  if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") return error.status;
  return null;
}
