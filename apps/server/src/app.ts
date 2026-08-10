import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import multipart from "@fastify/multipart";
import Fastify from "fastify";
import { z } from "zod";
import { catalogRevision, toPublicModelCatalog } from "@atlas/model-catalog";
import { challengeAssessmentEvaluationSchema, chooseRemediationPathSchema, confirmSourceRequestSchema, contextualCoachingRequestSchema, createDefaultAtlasOverviewLayoutPreference, createDefaultPresentationPreference, diagnosticResponseRequestSchema, generateDiagnosticProbeRequestSchema, instructionActionRequestSchema, providerJobCancellationRequestSchema, providerJobRetryRequestSchema, requestAssessmentHintSchema, simulationGenerationRequestSchema, startAssessmentRequestSchema, submitAssessmentResponseRequestSchema, submitConfidenceJudgmentRequestSchema, submitRemediationResponseSchema, assessmentLifecycleRequestSchema, submitSourceRequestSchema, updateModelConfigurationSchema, type HealthResponse, type PublicSyncSnapshot, type ReadinessResponse } from "@atlas/contracts";
import { deriveFlowProjection } from "@atlas/pedagogy";
import { SystemClock, SystemIdGenerator } from "./infrastructure/system.js";
import type { Clock, IdGenerator, OpenAIGateway, PrivateFileSystem } from "./infrastructure/ports.js";
import { NodePrivateFileSystem } from "./infrastructure/node-file-system.js";
import { ProcessKeyVault } from "./security/key-vault.js";
import { registerSessionSecurity, SessionStore } from "./security/session-security.js";
import type Database from "better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createDatabase } from "./db.js";
import { PublicEventStreamStore } from "./events/public-event-stream.js";
import { PublicSyncSnapshotBuilder } from "./events/public-sync-snapshot.js";
import { AttachmentService, AttachmentValidationError } from "./attachments/attachment-service.js";
import { AttachmentCleanupService, credentialFingerprint } from "./attachments/cleanup-service.js";
import { RemoteCleanupDebtStore } from "./attachments/cleanup-debt-store.js";
import { FixtureBackedOpenAIGateway } from "./intake/fixture-provider.js";
import { ConfiguredIntakeAnalyzer } from "./intake/configured-intake-analyzer.js";
import { IntakeConflictError, IntakeNotFoundError, IntakeService, IntakeValidationError } from "./intake/intake-service.js";
import { StaleStudyVersionError, StudyNotFoundError } from "./domain/repository.js";
import { InstructionService } from "./instruction/instruction-service.js";
import { ProcessModelConfigurationStore, ModelConfigurationError } from "./provider/model-configuration-store.js";
import { LiveOpenAIGateway } from "./provider/openai-gateway.js";
import { ProConfirmationService } from "./security/pro-confirmation.js";
import { ProviderGatewayError, UnknownProviderOutcomeError } from "./provider/provider-errors.js";
import { StudyLifecycleService } from "./lifecycle/study-lifecycle-service.js";
import { AssessmentService } from "./assessment/assessment-service.js";
import { ConfiguredRemediationGenerator } from "./assessment/remediation-generator.js";
import { ConfiguredCriterionEvaluator } from "./assessment/criterion-evaluator.js";
import { ConfiguredAssessmentItemGenerator } from "./assessment/item-generator.js";
import { ProviderAuthorizationRequiredError, ProviderOperationBusyError, ProviderOperationCoordinator, ProviderOperationUnavailableError, ProviderStaleResultError } from "./provider/operation-coordinator.js";
import { PresentationCommandConflictError, PresentationRevisionConflictError, PresentationService } from "./presentation/presentation-service.js";
import {
  FlowLayoutCommandConflictError,
  FlowLayoutRevisionConflictError,
  FlowLayoutService
} from "./presentation/flow-layout-service.js";
import {
  SourceRenditionNotFoundError,
  SourceRenditionService,
  SourceRenditionWithheldError,
  type SourceRenditionDescriptor
} from "./presentation/source-rendition-service.js";
import { checkpointAndTruncateWal } from "./db.js";
import { resolveDataPaths, type ResolvedDataPaths } from "./runtime/data-paths.js";
import { RuntimeReadinessState } from "./runtime/readiness.js";
import { RegisteredPrivateDataFileStore } from "./lifecycle/private-data-file-store.js";
import { isUnsafeStaticRequestTarget } from "./security/static-path-guard.js";
import { CoachService } from "./coach/coach-service.js";
import { ResourceService } from "./resources/resource-service.js";
import { resolveReviewedFlowHook } from "./presentation/flow-hook-authority.js";
import { SimulationService } from "./interactive/simulation-service.js";
import { AtlasOverviewService } from "./presentation/atlas-overview-service.js";
import {
  AtlasOverviewLayoutCommandConflictError,
  AtlasOverviewLayoutRevisionConflictError,
  AtlasOverviewLayoutService
} from "./presentation/atlas-overview-layout-service.js";

export type ServerDependencies = {
  keyVault: ProcessKeyVault;
  sessions: SessionStore;
  sqlite: Database.Database;
  gateway: OpenAIGateway;
  files: PrivateFileSystem;
  attachmentDirectory: string;
  configuration: ProcessModelConfigurationStore;
  clock: Clock;
  ids: IdGenerator;
};

export type BuildServerOptions = {
  serveWeb?: boolean;
  webRoot?: string;
  databaseFilename?: string;
  dataPaths?: ResolvedDataPaths;
  readiness?: RuntimeReadinessState;
  blockWhenNotReady?: boolean;
  dependencies?: Partial<ServerDependencies>;
};

export async function buildServer(options: BuildServerOptions = {}) {
  const clock = options.dependencies?.clock ?? new SystemClock();
  const ids = options.dependencies?.ids ?? new SystemIdGenerator();
  const keyVault = options.dependencies?.keyVault ?? new ProcessKeyVault();
  const configuration = options.dependencies?.configuration ?? new ProcessModelConfigurationStore();
  const sessions = options.dependencies?.sessions ?? new SessionStore(ids, clock);
  const dataPaths = options.dataPaths ?? resolveDataPaths(options.databaseFilename ? { dataDirectory: dirname(options.databaseFilename) } : {});
  const readiness = options.readiness ?? new RuntimeReadinessState();
  const ownedDatabase = options.dependencies?.sqlite ? null : createDatabase(options.dataPaths?.databaseFile ?? options.databaseFilename);
  const sqlite = options.dependencies?.sqlite ?? ownedDatabase?.sqlite;
  if (!sqlite) throw new Error("SQLite initialization failed");
  if (ownedDatabase) {
    try { migrate(ownedDatabase.db, { migrationsFolder: resolve(dirname(fileURLToPath(import.meta.url)), "../drizzle") }); }
    catch (error) { ownedDatabase.sqlite.close(); throw error; }
  }
  const app = Fastify({
    bodyLimit: 1_048_576,
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      redact: {
        paths: ["req.headers.authorization", "req.headers.cookie", "req.headers['x-csrf-token']", "res.headers['set-cookie']", "err.validationContext"],
        censor: "[REDACTED]"
      },
      serializers: {
        req(request) { return { method: request.method, url: request.url, hostname: request.hostname, remoteAddress: request.ip }; }
      }
    }
  });

  await registerSessionSecurity(app, sessions);
  const webRoot = options.webRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  app.addHook("onRequest", async (request, reply) => {
    const current = readiness.response();
    if ((options.blockWhenNotReady ?? true) && current.status === "not_ready" && request.url !== "/api/health" && request.url !== "/api/readiness") {
      return reply.code(503).send({
        code: "not_ready",
        message: "Local study data is not ready. Run pnpm data:doctor in this project terminal, then follow the reported recovery step.",
        ...current
      });
    }
    if (request.method === "GET" && !request.url.startsWith("/api/") && isUnsafeStaticRequestTarget(request.raw.url ?? request.url, webRoot)) {
      return reply.code(400).send({ error: "invalid_path" });
    }
  });
  app.addHook("onSend", async (request, reply, payload) => {
    if (/^\/api\/studies\/[^/]+\/sources\/[^/]+\/rendition(?:\?|$)/.test(request.url)) reply.header("Cache-Control", "private, no-store");
    return payload;
  });
  await app.register(multipart, { limits: { files: 1, fileSize: 10 * 1024 * 1024, fields: 0 } });
  const files = options.dependencies?.files ?? new NodePrivateFileSystem();
  const confirmations = new ProConfirmationService(clock, ids);
  const fixtureGateway = options.dependencies?.gateway ?? new FixtureBackedOpenAIGateway();
  const cleanupDebt = new RemoteCleanupDebtStore(sqlite, ids, clock);
  const liveGateway = options.dependencies?.gateway ?? new LiveOpenAIGateway(sqlite, files, keyVault, cleanupDebt);
  const providerOperations = new ProviderOperationCoordinator(sqlite, ids, clock, fixtureGateway, liveGateway, confirmations, () => keyVault.get());
  const attachmentDirectory = options.dependencies?.attachmentDirectory ?? dataPaths.attachmentsDirectory;
  const attachments = new AttachmentService(sqlite, files, ids, clock, attachmentDirectory);
  const cleanup = new AttachmentCleanupService(sqlite, files, liveGateway, ids, clock, () => keyVault.get(), cleanupDebt);
  const intake = new IntakeService(sqlite, new ConfiguredIntakeAnalyzer(configuration, providerOperations, keyVault), ids, clock, providerOperations);
  const instruction = new InstructionService(sqlite, ids, clock, configuration, providerOperations, keyVault);
  const assessment = new AssessmentService(sqlite, ids, clock, new ConfiguredCriterionEvaluator(configuration, providerOperations, keyVault), new ConfiguredAssessmentItemGenerator(configuration, providerOperations, keyVault), providerOperations, new ConfiguredRemediationGenerator(configuration, providerOperations, keyVault));
  const coaching = new CoachService(sqlite, ids, clock, configuration, providerOperations, keyVault);
  const resources = new ResourceService(sqlite, ids, clock, configuration, providerOperations, keyVault);
  const simulations = new SimulationService(sqlite, ids, clock, configuration, providerOperations, keyVault);
  const presentation = new PresentationService(sqlite, clock);
  const flowLayouts = new FlowLayoutService(sqlite, clock);
  const atlasOverview = new AtlasOverviewService(sqlite);
  const atlasOverviewLayouts = new AtlasOverviewLayoutService(sqlite, clock);
  const sourceRenditions = new SourceRenditionService(sqlite, files);
  const privateDataFiles = new RegisteredPrivateDataFileStore(sqlite, files, dataPaths);
  const lifecycle = new StudyLifecycleService(sqlite, clock, cleanup, () => keyVault.get(), intake, instruction, assessment, privateDataFiles, presentation, coaching, resources, providerOperations);
  try {
    await lifecycle.resumeInterruptedCleanup();
    providerOperations.recoverAfterRestart();
  } catch {
    readiness.markNotReady("interrupted_cleanup");
  }
  const liveStreams = new Set<{ poll: NodeJS.Timeout; heartbeat: NodeJS.Timeout }>();
  app.addHook("onClose", async () => {
    for (const stream of liveStreams) {
      clearInterval(stream.poll);
      clearInterval(stream.heartbeat);
    }
    liveStreams.clear();
  });
  if (ownedDatabase) {
    let databaseClosed = false;
    app.addHook("onClose", async () => {
      if (databaseClosed) return;
      try {
        await lifecycle.resumeInterruptedCleanup();
        checkpointAndTruncateWal(ownedDatabase.sqlite);
      } finally {
        databaseClosed = true;
        ownedDatabase.sqlite.close();
      }
    });
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ code: "validation_failed", message: "Check the highlighted fields.", issues: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) });
    if (error instanceof IntakeValidationError) return reply.code(400).send({ code: error.code, message: error.message, field: error.field });
    if (error instanceof AttachmentValidationError) return reply.code(400).send({ code: error.code, message: attachmentMessage(error.code) });
    if (error instanceof ModelConfigurationError) return reply.code(400).send({ code: error.code, message: error.message });
    if (error instanceof ProviderAuthorizationRequiredError) return reply.code(428).send({ code: error.code, message: error.message, challenge: error.challenge });
    if (error instanceof ProviderOperationBusyError) return reply.code(409).send({ code: error.code, message: error.message, jobId: error.jobId });
    if (error instanceof ProviderOperationUnavailableError) return reply.code(409).send({ code: error.code, message: error.message, status: error.status });
    if (error instanceof ProviderStaleResultError) return reply.code(409).send({ code: error.code, message: error.message, expectedVersion: error.expectedVersion, actualVersion: error.actualVersion });
    if (error instanceof UnknownProviderOutcomeError) return reply.code(409).send({ code: "unknown_outcome", message: "The provider outcome could not be confirmed. Review the job before approving a possible duplicate-cost retry." });
    if (error instanceof ProviderGatewayError) return reply.code(error.code === "authentication_required" ? 401 : error.code === "rate_limited" ? 429 : 502).send({ code: error.code, message: error.publicMessage });
    if (error instanceof StaleStudyVersionError) return reply.code(409).send({ code: error.code, message: "This study changed in another action. Refresh the current step and try again.", expectedVersion: error.expectedVersion, actualVersion: error.actualVersion });
    if (error instanceof FlowLayoutRevisionConflictError) return reply.code(409).send({ code: error.code, message: error.message, current: error.current });
    if (error instanceof FlowLayoutCommandConflictError) return reply.code(409).send({ code: error.code, message: error.message });
    if (error instanceof AtlasOverviewLayoutRevisionConflictError) return reply.code(409).send({ code: error.code, message: error.message, current: error.current });
    if (error instanceof AtlasOverviewLayoutCommandConflictError) return reply.code(409).send({ code: error.code, message: error.message });
    if (error instanceof PresentationRevisionConflictError) return reply.code(409).send({ code: error.code, message: error.message, current: error.current });
    if (error instanceof PresentationCommandConflictError) return reply.code(409).send({ code: error.code, message: error.message });
    if (error instanceof SourceRenditionWithheldError) return reply.code(403).send({ code: error.code, message: error.message });
    if (error instanceof SourceRenditionNotFoundError) return reply.code(404).send({ code: error.code, message: error.message });
    if (error instanceof IntakeConflictError) return reply.code(409).send({ code: error.code, message: error.message });
    if (error instanceof IntakeNotFoundError || error instanceof StudyNotFoundError) return reply.code(404).send({ code: "not_found", message: "The requested study item was not found." });
    if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") return reply.code(413).send({ code: "attachment_size_invalid", message: "Use an image smaller than 10 MB." });
    app.log.error({ code: "unexpected_request_failure" }, "request failed");
    return reply.code(500).send({ code: "unexpected_error", message: "The local server could not complete that action." });
  });

  app.get("/api/health", async (): Promise<HealthResponse> => ({
    status: "ok",
    service: "adaptive-learning-atlas",
    catalogRevision
  }));

  app.get("/api/readiness", async (): Promise<ReadinessResponse> => readiness.response());

  app.get("/api/settings/catalog", async () => toPublicModelCatalog());

  app.get("/api/settings/model-configuration", async () => configuration.get());

  app.put("/api/settings/model-configuration", async (request) => configuration.set(updateModelConfigurationSchema.parse(request.body)));

  app.get("/api/settings/key-status", async () => keyVault.status());

  app.post("/api/settings/key", async (request, reply) => {
    const parsed = z.object({ apiKey: z.string().min(20).max(512) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "validation_failed", message: "Enter a valid provider key." });
    keyVault.set(parsed.data.apiKey);
    configuration.setProvider("openai");
    await cleanup.retryMatchingDebt(parsed.data.apiKey);
    providerOperations.resumeBlockedAuth(credentialFingerprint(parsed.data.apiKey));
    return reply.code(204).send();
  });

  app.delete("/api/settings/key", async (_request, reply) => {
    keyVault.forget();
    if (!keyVault.status().configured) configuration.setProvider("fixture");
    return reply.code(204).send();
  });

  app.post("/api/studies", async (_request, reply) => reply.code(201).send(intake.createStudy()));

  app.get("/api/studies", async () => lifecycle.history());

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/recovery", async (request) => lifecycle.recovery(request.params.studyId));

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/jobs", async (request) => {
    lifecycle.recovery(request.params.studyId);
    return providerOperations.listPublicJobs(request.params.studyId);
  });

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/coaching", async (request) => {
    return lifecycle.recovery(request.params.studyId).coachExchanges;
  });

  app.get<{ Params: { studyId: string }; Querystring: { objectiveId?: string } }>("/api/studies/:studyId/resources", async (request) => {
    lifecycle.recovery(request.params.studyId);
    return resources.getLatest(request.params.studyId, request.query.objectiveId);
  });

  app.post<{ Params: { studyId: string } }>("/api/studies/:studyId/resources", async (request, reply) => {
    const controller = new AbortController();
    const abortRequest = (): void => controller.abort();
    const abortDisconnectedResponse = (): void => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    request.raw.once("aborted", abortRequest);
    reply.raw.once("close", abortDisconnectedResponse);
    if (request.raw.aborted || reply.raw.destroyed) controller.abort();
    try {
      return await resources.request(request.params.studyId, request.body, controller.signal);
    } catch (error) {
      if (controller.signal.aborted && (request.raw.aborted || reply.raw.destroyed)) return reply;
      throw error;
    } finally {
      request.raw.off("aborted", abortRequest);
      reply.raw.off("close", abortDisconnectedResponse);
    }
  });

  app.post<{ Params: { studyId: string } }>("/api/studies/:studyId/coaching", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return coaching.request(request.params.studyId, contextualCoachingRequestSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; jobId: string } }>("/api/studies/:studyId/jobs/:jobId/cancel", async (request) => {
    providerJobCancellationRequestSchema.parse(request.body);
    const job = providerOperations.publicJob(request.params.jobId);
    if (job.studyId !== request.params.studyId) throw new IntakeNotFoundError("provider_job");
    return providerOperations.cancel(job.id);
  });

  app.post<{ Params: { studyId: string; jobId: string } }>("/api/studies/:studyId/jobs/:jobId/retry", async (request, reply) => {
    const retry = providerJobRetryRequestSchema.parse(request.body);
    const job = providerOperations.publicJob(request.params.jobId);
    if (job.studyId !== request.params.studyId) throw new IntakeNotFoundError("provider_job");
    return reply.code(201).send(providerOperations.retryUnknown(job.id, retry.commandId));
  });

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/presentation", async (request) => presentation.get(request.params.studyId) ?? ({
    presentationRevision: 0,
    preference: createDefaultPresentationPreference("classic")
  }));

  app.put<{ Params: { studyId: string } }>("/api/studies/:studyId/presentation", async (request) => presentation.update(request.params.studyId, request.body));

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/flow-layout", async (request) => flowLayouts.get(request.params.studyId));

  app.patch<{ Params: { studyId: string } }>("/api/studies/:studyId/flow-layout", async (request) => flowLayouts.patch(request.params.studyId, request.body));

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/atlas-overview", async (request) => atlasOverview.get(request.params.studyId));

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/atlas-overview-layout", async (request) => {
    if (atlasOverview.isRetrievalWithheld(request.params.studyId)) {
      return { layoutRevision: 0, preference: createDefaultAtlasOverviewLayoutPreference() };
    }
    return atlasOverviewLayouts.get(request.params.studyId);
  });

  app.patch<{ Params: { studyId: string } }>("/api/studies/:studyId/atlas-overview-layout", async (request, reply) => {
    if (atlasOverview.isRetrievalWithheld(request.params.studyId)) {
      return reply.code(409).send({
        code: "atlas_overview_unavailable_during_retrieval",
        message: "Atlas history returns after the uncued retrieval response is submitted."
      });
    }
    return atlasOverviewLayouts.patch(request.params.studyId, request.body);
  });

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/flow", async (request) => {
    const recovery = lifecycle.recoveryForProjection(request.params.studyId);
    const preference = presentation.get(request.params.studyId)?.preference ?? createDefaultPresentationPreference("classic");
    let rendition: SourceRenditionDescriptor | null = null;
    if (recovery.sourceRevision?.sourceKind === "screenshot") {
      try {
        rendition = await sourceRenditions.describe(request.params.studyId, recovery.sourceRevision.id);
      } catch (error) {
        if (!(error instanceof SourceRenditionNotFoundError) && !(error instanceof SourceRenditionWithheldError)) throw error;
      }
    }
    const reviewedHook = recovery.diagnostic?.contentOrigin === "openai" ? null : resolveReviewedFlowHook(recovery);
    return deriveFlowProjection(recovery, preference, rendition, reviewedHook);
  });

  app.get<{ Params: { studyId: string; sourceRevisionId: string } }>("/api/studies/:studyId/sources/:sourceRevisionId/rendition", async (request, reply) => {
    const rendition = await sourceRenditions.render(request.params.studyId, request.params.sourceRevisionId);
    return reply
      .header("Content-Type", rendition.mimeType)
      .header("Content-Disposition", 'inline; filename="confirmed-question.png"')
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store")
      .send(Buffer.from(rendition.bytes));
  });

  app.post<{ Params: { studyId: string } }>("/api/studies/:studyId/attachment", async (request, reply) => {
    const part = await request.file();
    if (!part) return reply.code(400).send({ code: "attachment_required", message: "Choose one PNG, JPEG, or WebP question screenshot." });
    const attachment = await attachments.stageQuestionScreenshot(request.params.studyId, await part.toBuffer());
    return reply.code(201).send(attachment);
  });

  app.delete<{ Params: { studyId: string; attachmentId: string } }>("/api/studies/:studyId/attachments/:attachmentId", async (request, reply) => {
    const owned = sqlite.prepare("SELECT id FROM attachments WHERE id = ? AND study_id = ?").get(request.params.attachmentId, request.params.studyId);
    if (!owned) throw new IntakeNotFoundError("attachment");
    await cleanup.remove(request.params.attachmentId);
    return reply.code(204).send();
  });

  app.delete<{ Params: { studyId: string; sourceRevisionId: string } }>("/api/studies/:studyId/sources/:sourceRevisionId", async (request) => lifecycle.removeSource(request.params.studyId, request.params.sourceRevisionId, request.body));

  app.post<{ Params: { studyId: string } }>("/api/studies/:studyId/source", async (request, reply) => {
    const input = submitSourceRequestSchema.parse(request.body);
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return reply.code(201).send(await intake.submitSource(request.params.studyId, input, controller.signal));
  });

  app.post<{ Params: { studyId: string; sourceRevisionId: string } }>("/api/studies/:studyId/sources/:sourceRevisionId/cancel", async (request) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative() }).strict().parse(request.body);
    return intake.cancelAnalysis(request.params.studyId, request.params.sourceRevisionId, input.commandId, input.expectedStudyVersion);
  });

  app.get<{ Params: { studyId: string; sourceRevisionId: string } }>("/api/studies/:studyId/sources/:sourceRevisionId", async (request) => {
    const owned = sqlite.prepare("SELECT id FROM source_revisions WHERE id = ? AND study_id = ?").get(request.params.sourceRevisionId, request.params.studyId);
    if (!owned) throw new IntakeNotFoundError("source_revision");
    return intake.requireSourceRevision(request.params.sourceRevisionId);
  });

  app.post<{ Params: { studyId: string } }>("/api/studies/:studyId/confirm", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return intake.confirmSource(request.params.studyId, confirmSourceRequestSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; diagnosticId: string } }>("/api/studies/:studyId/diagnostics/:diagnosticId/respond", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return intake.answerDiagnostic(request.params.studyId, request.params.diagnosticId, diagnosticResponseRequestSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; diagnosticId: string } }>("/api/studies/:studyId/diagnostics/:diagnosticId/probe", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return intake.generateDiagnosticProbe(request.params.studyId, request.params.diagnosticId, generateDiagnosticProbeRequestSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; diagnosticId: string } }>("/api/studies/:studyId/diagnostics/:diagnosticId/instruction", async (request, reply) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), proConfirmationNonce: z.string().uuid().optional() }).strict().parse(request.body);
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return reply.code(201).send(await instruction.start(request.params.studyId, request.params.diagnosticId, input.commandId, input.expectedStudyVersion, input.proConfirmationNonce, controller.signal));
  });

  app.get<{ Params: { studyId: string; planId: string } }>("/api/studies/:studyId/instruction/:planId", async (request) => {
    const plan = instruction.getPlan(request.params.planId);
    if (plan.studyId !== request.params.studyId) throw new IntakeNotFoundError("instruction_plan");
    return plan;
  });

  app.post<{ Params: { studyId: string; planId: string; stepId: string } }>("/api/studies/:studyId/instruction/:planId/steps/:stepId/action", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return instruction.act(request.params.studyId, request.params.planId, request.params.stepId, instructionActionRequestSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; planId: string; stepId: string } }>("/api/studies/:studyId/instruction/:planId/steps/:stepId/simulation", async (request, reply) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return reply.code(201).send(await simulations.request(request.params.studyId, request.params.planId, request.params.stepId, simulationGenerationRequestSchema.parse(request.body), controller.signal));
  });

  app.post<{ Params: { studyId: string; planId: string; stepId: string } }>("/api/studies/:studyId/instruction/:planId/steps/:stepId/support", async (request) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), direction: z.enum(["more", "less"]) }).strict().parse(request.body);
    return instruction.adjustSupport(request.params.studyId, request.params.planId, request.params.stepId, input.commandId, input.expectedStudyVersion, input.direction);
  });

  app.post<{ Params: { studyId: string; planId: string } }>("/api/studies/:studyId/instruction/:planId/different-example", async (request) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), stepId: z.string().uuid(), proConfirmationNonce: z.string().uuid().optional() }).strict().parse(request.body);
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return instruction.differentExample(request.params.studyId, request.params.planId, input.commandId, input.expectedStudyVersion, input.stepId, input.proConfirmationNonce, controller.signal);
  });

  app.post<{ Params: { studyId: string; planId: string } }>("/api/studies/:studyId/instruction/:planId/challenge", async (request) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative() }).strict().parse(request.body);
    return instruction.challenge(request.params.studyId, request.params.planId, input.commandId, input.expectedStudyVersion);
  });

  app.post<{ Params: { studyId: string; planId: string; stepId: string } }>("/api/studies/:studyId/instruction/:planId/steps/:stepId/reveal-source-solution", async (request) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), explicitlyRequested: z.literal(true), proConfirmationNonce: z.string().uuid().optional() }).strict().parse(request.body);
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return instruction.revealSourceSolution(request.params.studyId, request.params.planId, request.params.stepId, input.commandId, input.expectedStudyVersion, input.proConfirmationNonce, controller.signal);
  });

  app.post<{ Params: { studyId: string; planId: string } }>("/api/studies/:studyId/instruction/:planId/lifecycle", async (request) => {
    const input = z.object({ commandId: z.string().uuid(), expectedStudyVersion: z.number().int().nonnegative(), action: z.enum(["pause", "resume", "enough_for_now"]) }).strict().parse(request.body);
    return input.action === "resume"
      ? instruction.resume(request.params.studyId, request.params.planId, input.commandId, input.expectedStudyVersion)
      : instruction.pause(request.params.studyId, request.params.planId, input.commandId, input.expectedStudyVersion, input.action);
  });

  app.post<{ Params: { studyId: string; planId: string } }>("/api/studies/:studyId/instruction/:planId/assessment", async (request, reply) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return reply.code(201).send(await assessment.start(request.params.studyId, request.params.planId, startAssessmentRequestSchema.parse(request.body), controller.signal));
  });

  app.get<{ Params: { studyId: string; assessmentId: string } }>("/api/studies/:studyId/assessments/:assessmentId", async (request) => {
    const session = assessment.getSession(request.params.assessmentId);
    if (session.studyId !== request.params.studyId) throw new IntakeNotFoundError("assessment");
    return session;
  });

  app.post<{ Params: { studyId: string; assessmentId: string; itemId: string } }>("/api/studies/:studyId/assessments/:assessmentId/items/:itemId/respond", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return assessment.submitResponse(request.params.studyId, request.params.assessmentId, request.params.itemId, submitAssessmentResponseRequestSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; assessmentId: string; itemId: string } }>("/api/studies/:studyId/assessments/:assessmentId/items/:itemId/hint", async (request) => {
    return assessment.requestHint(request.params.studyId, request.params.assessmentId, request.params.itemId, requestAssessmentHintSchema.parse(request.body));
  });

  app.post<{ Params: { studyId: string; assessmentId: string; itemId: string } }>("/api/studies/:studyId/assessments/:assessmentId/items/:itemId/challenge", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return assessment.challengeEvaluation(request.params.studyId, request.params.assessmentId, request.params.itemId, challengeAssessmentEvaluationSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; assessmentId: string; remediationId: string } }>("/api/studies/:studyId/assessments/:assessmentId/remediation/:remediationId/respond", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return assessment.submitRemediation(request.params.studyId, request.params.assessmentId, request.params.remediationId, submitRemediationResponseSchema.parse(request.body), controller.signal);
  });

  app.post<{ Params: { studyId: string; assessmentId: string } }>("/api/studies/:studyId/assessments/:assessmentId/remediation-choice", async (request) => {
    return assessment.chooseRemediationPath(request.params.studyId, request.params.assessmentId, chooseRemediationPathSchema.parse(request.body));
  });

  app.post<{ Params: { studyId: string; assessmentId: string } }>("/api/studies/:studyId/assessments/:assessmentId/lifecycle", async (request) => {
    return assessment.lifecycle(request.params.studyId, request.params.assessmentId, assessmentLifecycleRequestSchema.parse(request.body));
  });

  app.post<{ Params: { studyId: string; assessmentId: string } }>("/api/studies/:studyId/assessments/:assessmentId/delayed-review", async (request) => {
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    return assessment.startDelayedReview(request.params.studyId, request.params.assessmentId, request.body, controller.signal);
  });

  app.post<{ Params: { studyId: string; assessmentId: string } }>("/api/studies/:studyId/assessments/:assessmentId/confidence", async (request) => {
    return assessment.recordConfidenceJudgment(
      request.params.studyId,
      request.params.assessmentId,
      submitConfidenceJudgmentRequestSchema.parse(request.body)
    );
  });

  app.post<{ Params: { studyId: string } }>("/api/studies/:studyId/reset", async (request) => lifecycle.resetStudy(request.params.studyId, request.body));

  app.delete<{ Params: { studyId: string } }>("/api/studies/:studyId", async (request) => lifecycle.deleteStudy(request.params.studyId, request.body));

  const eventStream: PublicEventStreamStore = new PublicEventStreamStore(sqlite, (studyId): PublicSyncSnapshot => new PublicSyncSnapshotBuilder(
    (id) => lifecycle.recovery(id),
    (id) => presentation.get(id),
    providerOperations,
    (id) => eventStream.latestEventId(id)
  ).build(studyId));
  const syncSnapshot = new PublicSyncSnapshotBuilder((studyId) => lifecycle.recovery(studyId), (studyId) => presentation.get(studyId), providerOperations, (studyId) => eventStream.latestEventId(studyId));

  app.get<{ Params: { studyId: string } }>("/api/studies/:studyId/snapshot", async (request) => syncSnapshot.build(request.params.studyId));

  app.get<{ Params: { studyId: string }; Querystring: { after?: string } }>("/api/studies/:studyId/events", async (request, reply) => {
    const cursor = request.headers["last-event-id"] ?? request.query.after ?? "0";
    const after = Number(cursor);
    if (!Number.isInteger(after) || after < 0) return reply.code(400).send({ code: "validation_failed" });
    try {
      lifecycle.recovery(request.params.studyId);
      let lastSent = after;
      const writeReplay = () => {
        const result = eventStream.replay(request.params.studyId, lastSent);
        const frame = eventStream.toSse(result);
        if (frame) reply.raw.write(frame);
        lastSent = result.latestEventId;
      };
      eventStream.latestEventId(request.params.studyId);
      reply.hijack();
      reply.raw.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      writeReplay();
      reply.raw.write(": connected\n\n");
      const stream = {
        poll: setInterval(() => { if (!reply.raw.destroyed) writeReplay(); }, 1_000),
        heartbeat: setInterval(() => { if (!reply.raw.destroyed) reply.raw.write(`: heartbeat ${Date.now()}\n\n`); }, 15_000)
      };
      liveStreams.add(stream);
      const cleanupStream = () => {
        clearInterval(stream.poll);
        clearInterval(stream.heartbeat);
        liveStreams.delete(stream);
      };
      request.raw.once("aborted", cleanupStream);
      reply.raw.once("close", cleanupStream);
      return reply;
    } catch {
      return reply.code(404).send({ code: "not_found" });
    }
  });

  if (options.serveWeb !== false && existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === "GET" && !request.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "not_found" });
    });
  }

  return app;
}

function attachmentMessage(code: string): string {
  if (code === "one_attachment_limit") return "Remove or replace the current screenshot before adding another.";
  if (code === "attachment_size_invalid") return "Use an image smaller than 10 MB.";
  if (code === "attachment_dimensions_invalid") return "Use an image no larger than 8192 pixels on either side and 25 megapixels total.";
  return "Use a readable PNG, JPEG, or WebP screenshot.";
}
