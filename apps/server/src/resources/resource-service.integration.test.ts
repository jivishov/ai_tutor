import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultModelConfiguration } from "@atlas/model-catalog";
import type { ObjectiveContract, PublicResourceCollection, PublicReviewedMedia, ResourceCollectionRequest } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { DeterministicIdGenerator, FakeClock, createTestProviderCoordinator } from "../infrastructure/fakes.js";
import type { OpenAIGateway, ProviderDispatchHooks, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ProviderGatewayError, UnknownProviderOutcomeError } from "../provider/provider-errors.js";
import {
  ProviderAuthorizationRequiredError,
  ProviderOperationBusyError,
  ProviderOperationUnavailableError,
  ProviderStaleResultError
} from "../provider/operation-coordinator.js";
import { ProcessKeyVault } from "../security/key-vault.js";
import { issueCitationId } from "./citation-policy.js";
import { buildPrivacySafeResourceSearchInput } from "./query-builder.js";
import { ExternalUrlPolicyError, type ExternalHttpsProbeResult } from "./url-policy.js";
import { ResourceService } from "./resource-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const studyId = "10000000-0000-4000-8000-000000000001";
const sourceId = "10000000-0000-4000-8000-000000000002";
const objectiveId = "10000000-0000-4000-8000-000000000003";
const rawCanaries = [
  "RAW_QUESTION_CANARY",
  "SCREENSHOT_CANARY",
  "ATTEMPT_CANARY",
  "COACH_CANARY",
  "C:\\private\\question.png",
  "a".repeat(64),
  "file_private_handle"
];
const openDatabases: Array<ReturnType<typeof createDatabase>["sqlite"]> = [];

afterEach(() => {
  vi.useRealTimers();
  while (openDatabases.length) openDatabases.pop()!.close();
});

describe("grounded resource service", () => {
  it("uses only normalized objective fields, commits grounded citations, and never changes learning evidence", async () => {
    const gateway = new ResourceGateway();
    const fixture = createFixture(gateway);
    const before = learningSnapshot(fixture.sqlite);
    const result = await fixture.service.request(studyId, request());

    expect(result.studyVersion).toBe(0);
    expect(result.collection).toMatchObject({ status: "complete", evidenceEligible: false });
    expect(result.collection.recommendation?.citationId).toMatch(/^cite_[0-9a-f]{32}$/);
    expect(result.collection.alternatives).toHaveLength(1);
    expect(result.collection.alternatives[0]).toMatchObject({ kind: "video", reviewedMedia: null, evidenceEligible: false });
    expect(fixture.service.getLatest(studyId, objectiveId)).toEqual(result.collection);
    expect(learningSnapshot(fixture.sqlite)).toEqual(before);

    const searchPayload = JSON.stringify(gateway.dispatches.find((dispatch) => dispatch.operationKind === "resource_search")?.payload);
    for (const canary of rawCanaries) expect(searchPayload).not.toContain(canary);
    expect(searchPayload).not.toContain(studyId);
    expect(searchPayload).not.toContain(objectiveId);
    expect(searchPayload).toContain("compare energy transfers in a bounded system");

    const synthesisPayload = JSON.stringify(gateway.dispatches.find((dispatch) => dispatch.operationKind === "resource_synthesis")?.payload);
    expect(synthesisPayload).not.toContain("https://");
    for (const canary of rawCanaries) expect(synthesisPayload).not.toContain(canary);
    expect(synthesisPayload).toContain("Learner can compare energy transfers in a bounded system.");
    expect(fixture.sqlite.prepare("SELECT allowed_tools_json FROM provider_operations WHERE operation_kind = 'resource_search'").get()).toEqual({ allowed_tools_json: '["web_search"]' });
    expect(fixture.sqlite.prepare("SELECT allowed_tools_json FROM provider_operations WHERE operation_kind = 'resource_synthesis'").get()).toEqual({ allowed_tools_json: "[]" });
    expect(JSON.stringify(result.collection)).not.toMatch(/reviewerIdentity|sha256|sourcePath|registryKey/i);
  });

  it("treats a zero-result search as complete and never dispatches synthesis", async () => {
    const gateway = new ResourceGateway({ zeroResults: true });
    const fixture = createFixture(gateway);
    const result = await fixture.service.request(studyId, request());
    expect(result.collection).toMatchObject({ status: "complete", recommendation: null, alternatives: [] });
    expect(gateway.dispatches.map((dispatch) => dispatch.operationKind)).toEqual(["resource_search"]);
    expect(fixture.sqlite.prepare("SELECT status, result_count, is_complete FROM resource_explorations").get()).toEqual({ status: "complete", result_count: 0, is_complete: 1 });
  });

  it("terminally rejects an invented synthesis citation without exposing partial resources", async () => {
    const gateway = new ResourceGateway({ inventedCitation: true });
    const fixture = createFixture(gateway);
    const before = learningSnapshot(fixture.sqlite);
    const result = await fixture.service.request(studyId, request());
    expect(result.collection).toMatchObject({ status: "failed", recommendation: null, alternatives: [] });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'resource_synthesis'").get()).toEqual({ status: "failed" });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resources").get()).toEqual({ count: 0 });
    expect(learningSnapshot(fixture.sqlite)).toEqual(before);
  });

  it("rejects provider-authored efficacy or engagement claims instead of publishing them", async () => {
    const fixture = createFixture(new ResourceGateway({ unsafeSynthesisClaim: true }));
    const result = await fixture.service.request(studyId, request());
    expect(result.collection).toMatchObject({ status: "failed", recommendation: null, alternatives: [] });
    expect(JSON.stringify(result.collection)).not.toMatch(/mastery|engagement|efficacy|proven to improve/i);
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resources").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'resource_synthesis'").get()).toEqual({ status: "failed" });
  });

  it("recovers an unknown provider outcome without retrying or publishing resources", async () => {
    const gateway = new ResourceGateway({ unknownSearch: true });
    const fixture = createFixture(gateway);
    const command = request();
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "unknown_outcome", recommendation: null, alternatives: [] });
    expect(gateway.dispatches).toHaveLength(1);
    const bound = fixture.sqlite.prepare("SELECT search_job_id FROM resource_explorations").get() as { search_job_id: string };
    expect(fixture.sqlite.prepare("SELECT dispatch_phase FROM provider_operations WHERE job_id = ?").get(bound.search_job_id)).toEqual({ dispatch_phase: "inference_started" });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resources").get()).toEqual({ count: 0 });
  });

  it("binds and recovers an inference-started synthesis outcome without redispatching it", async () => {
    const gateway = new ResourceGateway({ unknownSynthesis: true });
    const fixture = createFixture(gateway);
    const command = request();
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    const bound = fixture.sqlite.prepare("SELECT synthesis_job_id FROM resource_explorations").get() as { synthesis_job_id: string };
    expect(fixture.sqlite.prepare("SELECT dispatch_phase FROM provider_operations WHERE job_id = ?").get(bound.synthesis_job_id)).toEqual({ dispatch_phase: "inference_started" });
    expect(gateway.dispatches.map((dispatch) => dispatch.operationKind)).toEqual(["resource_search", "resource_synthesis"]);
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "unknown_outcome", recommendation: null, alternatives: [] });
  });

  it("requires separate catalog-owned Pro confirmations for search and synthesis and reuses search output", async () => {
    const gateway = new ResourceGateway();
    const fixture = createFixture(gateway, true);
    const command = request();
    const first = await authorizationChallenge(fixture.service.request(studyId, command));
    expect(first.challenge.operationKind).toBe("resource_search");
    expect(fixture.sqlite.prepare("SELECT search_job_id, status FROM resource_explorations").get()).toEqual({ search_job_id: first.challenge.jobId, status: "awaiting_confirmation" });
    expect(fixture.sqlite.prepare("SELECT dispatch_phase FROM provider_operations WHERE job_id = ?").get(first.challenge.jobId)).toEqual({ dispatch_phase: "pre_dispatch" });
    const recovered = fixture.service.getLatest(studyId, objectiveId)!;
    expect(recovered.resumeBinding).toEqual({ commandId: command.commandId, expectedStudyVersion: command.expectedStudyVersion });
    const resumed = resumeRequest(recovered);
    const reissued = await authorizationChallenge(fixture.service.request(studyId, resumed));
    expect(reissued.challenge.jobId).toBe(first.challenge.jobId);
    expect(gateway.dispatches).toHaveLength(0);
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resource_explorations").get()).toEqual({ count: 1 });
    const second = await authorizationChallenge(fixture.service.request(studyId, { ...resumed, proConfirmationNonce: reissued.challenge.nonce }));
    expect(second.challenge.operationKind).toBe("resource_synthesis");
    expect(fixture.sqlite.prepare("SELECT synthesis_job_id, status FROM resource_explorations").get()).toEqual({ synthesis_job_id: second.challenge.jobId, status: "awaiting_confirmation" });
    expect(fixture.sqlite.prepare("SELECT dispatch_phase FROM provider_operations WHERE job_id = ?").get(second.challenge.jobId)).toEqual({ dispatch_phase: "pre_dispatch" });
    const result = await fixture.service.request(studyId, { ...resumed, proConfirmationNonce: second.challenge.nonce });
    expect(result.collection.status).toBe("complete");
    expect(gateway.dispatches.map((dispatch) => dispatch.operationKind)).toEqual(["resource_search", "resource_synthesis"]);
  });

  it("clears a reload resume binding when its source study version is stale", async () => {
    const gateway = new ResourceGateway();
    const fixture = createFixture(gateway, true);
    const command = request();
    const challenge = await authorizationChallenge(fixture.service.request(studyId, command));
    fixture.sqlite.prepare("UPDATE studies SET version = version + 1 WHERE id = ?").run(studyId);

    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({
      collectionId: expect.any(String),
      status: "canceled",
      resumeBinding: null,
      recommendation: null,
      alternatives: []
    });
    await expect(fixture.service.request(studyId, { ...command, proConfirmationNonce: challenge.challenge.nonce }))
      .rejects.toThrow("The study changed from version 0 to 1");
    expect(gateway.dispatches).toHaveLength(0);
  });

  it("resumes the original resource command through an explicitly approved unknown-outcome successor", async () => {
    const gateway = new ResourceGateway({ unknownSearchOnce: true });
    const fixture = createFixture(gateway, true);
    const command = request();
    const originalChallenge = await authorizationChallenge(fixture.service.request(studyId, command));
    await expect(fixture.service.request(studyId, { ...command, proConfirmationNonce: originalChallenge.challenge.nonce }))
      .rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    const recovered = fixture.service.getLatest(studyId, objectiveId)!;
    expect(recovered.resumeBinding).toEqual({ commandId: command.commandId, expectedStudyVersion: command.expectedStudyVersion });
    const resumed = resumeRequest(recovered);
    const original = fixture.coordinator.listPublicJobs(studyId).find((job) => job.operationKind === "resource_search" && !job.predecessorJobId)!;
    const retry = fixture.coordinator.retryUnknown(original.id, randomUUID());
    const retryChallenge = await authorizationChallenge(fixture.service.request(studyId, resumed));
    expect(retryChallenge.challenge).toMatchObject({ jobId: retry.id, operationKind: "resource_search", possibleDuplicateCost: true });
    expect(fixture.sqlite.prepare("SELECT search_job_id FROM resource_explorations").get()).toEqual({ search_job_id: retry.id });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resource_explorations").get()).toEqual({ count: 1 });
    expect(gateway.dispatches.map((dispatch) => dispatch.operationKind)).toEqual(["resource_search"]);
    const synthesisChallenge = await authorizationChallenge(fixture.service.request(studyId, { ...resumed, proConfirmationNonce: retryChallenge.challenge.nonce }));
    expect(synthesisChallenge.challenge.operationKind).toBe("resource_synthesis");
    expect(fixture.coordinator.publicJob(retry.id).status).toBe("succeeded");
    const result = await fixture.service.request(studyId, { ...resumed, proConfirmationNonce: synthesisChallenge.challenge.nonce });
    expect(result.collection.status).toBe("complete");
    expect(gateway.dispatches.map((dispatch) => dispatch.operationKind)).toEqual(["resource_search", "resource_search", "resource_synthesis"]);
  });

  it("propagates a canceled explicit retry without overwriting the shared exploration as failed", async () => {
    const gateway = new ResourceGateway({ unknownSearchOnce: true });
    const fixture = createFixture(gateway);
    const command = request();
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    const original = fixture.coordinator.listPublicJobs(studyId).find((job) => job.operationKind === "resource_search")!;
    const retry = fixture.coordinator.retryUnknown(original.id, randomUUID());
    fixture.coordinator.cancel(retry.id);
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(ProviderOperationUnavailableError);
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "canceled", recommendation: null, alternatives: [] });
    expect(gateway.dispatches).toHaveLength(1);
  });

  it.each(["resource_search", "resource_synthesis"] as const)("propagates same-command concurrency at %s without corrupting the shared exploration", async (heldStage) => {
    const gateway = new ResourceGateway({ waitAt: heldStage });
    const fixture = createFixture(gateway);
    const command = request();
    const controller = new AbortController();
    const pending = fixture.service.request(studyId, command, controller.signal);
    await gateway.blocked;
    await expect(fixture.service.request(studyId, command)).rejects.toBeInstanceOf(ProviderOperationBusyError);
    expect(fixture.sqlite.prepare("SELECT status FROM resource_explorations").get()).toEqual({ status: heldStage === "resource_search" ? "searching" : "synthesizing" });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "canceled" });
  });

  it.each(["resource_search", "resource_synthesis"] as const)("recovers a provider-received %s result without redispatching that stage", async (receivedStage) => {
    const gateway = new ResourceGateway({ candidateCount: 1 });
    const fixture = createFixture(gateway);
    const command = request();
    const explorationId = seedExploration(fixture, command);
    const candidate = verifiedCandidate(explorationId);
    const configuration = fixture.configuration.get();
    const searchInput = buildPrivacySafeResourceSearchInput({ studyId, objective: objective() });
    if (receivedStage === "resource_synthesis") {
      const searchExecution = await fixture.coordinator.execute({
        studyId,
        sourceVersion: 0,
        operationKey: `resource-search:${explorationId}:${configuration.catalogRevision}`,
        operationKind: "resource_search",
        effectiveConfig: configuration,
        input: searchInput
      }, new AbortController().signal, (jobId) => bindExplorationJob(fixture, explorationId, "search", jobId));
      fixture.coordinator.commit(searchExecution.jobId, 0, () => {
        fixture.sqlite.prepare("UPDATE resource_explorations SET candidate_set_json = ?, status = 'synthesizing' WHERE id = ?")
          .run(JSON.stringify([candidate]), explorationId);
      });
    }
    const execution = receivedStage === "resource_search"
      ? await fixture.coordinator.execute({
          studyId,
          sourceVersion: 0,
          operationKey: `resource-search:${explorationId}:${configuration.catalogRevision}`,
          operationKind: "resource_search",
          effectiveConfig: configuration,
          input: searchInput
        }, new AbortController().signal, (jobId) => bindExplorationJob(fixture, explorationId, "search", jobId))
      : await fixture.coordinator.execute({
          studyId,
          sourceVersion: 0,
          operationKey: `resource-synthesis:${explorationId}:${configuration.catalogRevision}`,
          operationKind: "resource_synthesis",
          effectiveConfig: configuration,
          input: {
            studyId,
            objectiveId,
            objective: objective().studentFriendlyGoal,
            candidates: [{ citationId: candidate.citationId, title: candidate.title, sourceLabel: candidate.sourceLabel, kind: candidate.kind, description: candidate.description }]
          }
        }, new AbortController().signal, (jobId) => bindExplorationJob(fixture, explorationId, "synthesis", jobId));
    expect(fixture.sqlite.prepare("SELECT dispatch_phase FROM provider_operations WHERE job_id = ?").get(execution.jobId)).toEqual({ dispatch_phase: "provider_received" });
    expect(fixture.coordinator.recoverAfterRestart()).toMatchObject({ receiptReady: 1 });
    const stageDispatches = gateway.dispatches.filter((dispatch) => dispatch.operationKind === receivedStage).length;
    const recovered = fixture.service.getLatest(studyId, objectiveId)!;
    expect(recovered).toMatchObject({
      collectionId: explorationId,
      resumeBinding: { commandId: command.commandId, expectedStudyVersion: command.expectedStudyVersion }
    });
    const result = await fixture.service.request(studyId, resumeRequest(recovered));
    expect(result.collection.status).toBe("complete");
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resource_explorations").get()).toEqual({ count: 1 });
    expect(gateway.dispatches.filter((dispatch) => dispatch.operationKind === receivedStage)).toHaveLength(stageDispatches);
  });

  it("resumes a restart-requeued pre-dispatch search from the same public exploration binding", async () => {
    const gateway = new ResourceGateway({ candidateCount: 1 });
    const fixture = createFixture(gateway);
    const command = request();
    const explorationId = seedExploration(fixture, command);
    const configuration = fixture.configuration.get();
    const job = fixture.coordinator.enqueue({
      studyId,
      sourceVersion: command.expectedStudyVersion,
      operationKey: `resource-search:${explorationId}:${configuration.catalogRevision}`,
      operationKind: "resource_search",
      effectiveConfig: configuration,
      input: buildPrivacySafeResourceSearchInput({ studyId, objective: objective() })
    });
    bindExplorationJob(fixture, explorationId, "search", job.id);
    fixture.sqlite.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(job.id);

    expect(fixture.coordinator.recoverAfterRestart()).toMatchObject({ requeued: 1 });
    const recovered = fixture.service.getLatest(studyId, objectiveId)!;
    expect(recovered).toMatchObject({
      collectionId: explorationId,
      status: "searching",
      resumeBinding: { commandId: command.commandId, expectedStudyVersion: command.expectedStudyVersion }
    });
    const result = await fixture.service.request(studyId, resumeRequest(recovered));
    expect(result.collection.status).toBe("complete");
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resource_explorations").get()).toEqual({ count: 1 });
    expect(gateway.dispatches.map((dispatch) => dispatch.operationKind)).toEqual(["resource_search", "resource_synthesis"]);
  });

  it("rolls back search staging and propagates a stale version as superseded", async () => {
    const state: { sqlite?: ReturnType<typeof createDatabase>["sqlite"] } = {};
    const fixture = createFixture(new ResourceGateway({ candidateCount: 1 }), false, {
      probe: async (url) => {
        state.sqlite!.prepare("UPDATE studies SET version = 1 WHERE id = ?").run(studyId);
        return { address: { address: "93.184.216.34", family: 4 }, finalUrl: url, method: "HEAD", redirectCount: 0, requestedUrl: url, statusCode: 200 };
      }
    });
    state.sqlite = fixture.sqlite;
    await expect(fixture.service.request(studyId, request())).rejects.toBeInstanceOf(ProviderStaleResultError);
    expect(fixture.sqlite.prepare("SELECT candidate_set_json, is_complete FROM resource_explorations").get()).toEqual({ candidate_set_json: null, is_complete: 0 });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'resource_search'").get()).toEqual({ status: "superseded" });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resources").get()).toEqual({ count: 0 });
  });

  it("rolls back synthesis replacement and propagates a stale version as superseded", async () => {
    const state: { sqlite?: ReturnType<typeof createDatabase>["sqlite"] } = {};
    const gateway = new ResourceGateway({
      candidateCount: 1,
      beforeReturn: (providerRequest) => {
        if (providerRequest.operationKind === "resource_synthesis") state.sqlite!.prepare("UPDATE studies SET version = 1 WHERE id = ?").run(studyId);
      }
    });
    const fixture = createFixture(gateway);
    state.sqlite = fixture.sqlite;
    await expect(fixture.service.request(studyId, request())).rejects.toBeInstanceOf(ProviderStaleResultError);
    expect(fixture.sqlite.prepare("SELECT is_complete FROM resource_explorations").get()).toEqual({ is_complete: 0 });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'resource_synthesis'").get()).toEqual({ status: "superseded" });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resources").get()).toEqual({ count: 0 });
  });

  it("uses rowid as the deterministic latest-resource tie-breaker", () => {
    const fixture = createFixture(new ResourceGateway());
    const timestamp = "2026-07-16T12:00:00.000Z";
    const firstId = randomUUID();
    const secondId = randomUUID();
    const insert = fixture.sqlite.prepare(`INSERT INTO resource_explorations
      (id, study_id, objective_id, command_id, source_study_version, status, normalized_topic, result_count, is_complete, public_message, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, 'energy transfers', 0, 0, 'Fixture status.', ?, ?)`);
    insert.run(firstId, studyId, objectiveId, randomUUID(), "failed", timestamp, timestamp);
    insert.run(secondId, studyId, objectiveId, randomUUID(), "canceled", timestamp, timestamp);
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ collectionId: secondId, status: "canceled" });
  });

  it("cancels a running optional search without changing the lesson", async () => {
    const gateway = new ResourceGateway({ waitForAbort: true });
    const fixture = createFixture(gateway);
    const before = learningSnapshot(fixture.sqlite);
    const controller = new AbortController();
    const pending = fixture.service.request(studyId, request(), controller.signal);
    await gateway.started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "canceled" });
    expect(learningSnapshot(fixture.sqlite)).toEqual(before);
  });

  it("propagates a caller abort during candidate probing and terminally cancels the received search job", async () => {
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => { startedResolve = resolve; });
    const probe = async (_url: string, signal: AbortSignal): Promise<ExternalHttpsProbeResult> => {
      startedResolve();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new ExternalUrlPolicyError("request_aborted")), { once: true }));
    };
    const fixture = createFixture(new ResourceGateway({ candidateCount: 1 }), false, { probe });
    const controller = new AbortController();
    const pending = fixture.service.request(studyId, request(), controller.signal);
    await started;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "canceled", recommendation: null, alternatives: [] });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'resource_search'").get()).toEqual({ status: "canceled" });
  });

  it("bounds all availability probes with one deadline and keeps remaining grounded candidates as unknown", async () => {
    vi.useFakeTimers();
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => { startedResolve = resolve; });
    const fixture = createFixture(new ResourceGateway({ candidateCount: 6 }), false, {
      probe: async () => {
        startedResolve();
        return new Promise<ExternalHttpsProbeResult>(() => undefined);
      },
      probeDeadlineMs: 25
    });
    const pending = fixture.service.request(studyId, request());
    await started;
    await vi.advanceTimersByTimeAsync(25);
    const result = await pending;

    expect(result.collection.status).toBe("complete");
    const staged = JSON.parse((fixture.sqlite.prepare("SELECT candidate_set_json FROM resource_explorations").get() as { candidate_set_json: string }).candidate_set_json) as Array<{ availability: string }>;
    expect(staged).toHaveLength(6);
    expect(staged.every((candidate) => candidate.availability === "unknown")).toBe(true);
  });

  it("keeps the cited URL stable across a safe availability redirect and treats non-followed 3xx as unknown", async () => {
    const redirected = createFixture(new ResourceGateway({ candidateCount: 1 }), false, {
      probe: async (url) => ({ address: { address: "93.184.216.34", family: 4 }, finalUrl: "https://redirected.edu/final", method: "HEAD", redirectCount: 1, requestedUrl: url, statusCode: 200 })
    });
    const redirectedResult = await redirected.service.request(studyId, request());
    expect(redirectedResult.collection.recommendation?.url).toBe("https://example.edu/resource-1");
    expect(redirectedResult.collection.recommendation?.url).not.toContain("redirected.edu");

    const notModified = createFixture(new ResourceGateway({ candidateCount: 1 }), false, {
      probe: async (url) => ({ address: { address: "93.184.216.34", family: 4 }, finalUrl: url, method: "HEAD", redirectCount: 0, requestedUrl: url, statusCode: 304 })
    });
    const notModifiedResult = await notModified.service.request(studyId, request());
    expect(notModifiedResult.collection.recommendation?.availability).toBe("unknown");
  });

  it("does not enqueue or dispatch provider work for an already-aborted request", async () => {
    const gateway = new ResourceGateway();
    const fixture = createFixture(gateway);
    const controller = new AbortController();
    controller.abort();
    await expect(fixture.service.request(studyId, request(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(gateway.dispatches).toHaveLength(0);
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM provider_operations").get()).toEqual({ count: 0 });
    expect(fixture.service.getLatest(studyId, objectiveId)).toMatchObject({ status: "canceled" });
  });

  it("surfaces web-search capability failure as a typed unavailable collection", async () => {
    const fixture = createFixture(new ResourceGateway({ webSearchUnsupported: true }));
    const result = await fixture.service.request(studyId, request());
    expect(result.collection).toMatchObject({ status: "unavailable", unavailableReason: "web_search_unsupported", recommendation: null, alternatives: [] });
  });

  it("preserves truthful reviewed-but-resource-only video status without granting embed authority", async () => {
    const linkOnlyReview: PublicReviewedMedia = {
      schemaVersion: "reviewed-media.v1",
      identity: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
      reviewStatus: "reviewed",
      reviewedAt: "2026-07-16T12:00:00.000Z",
      captionStatus: "verified_present",
      semanticAlternative: "A complete semantic alternative for the reviewed resource-only clip.",
      targetExplanationClassification: "contains_target_explanation",
      hookEligible: false,
      embedEligible: false,
      evidenceEligible: false
    };
    const fixture = createFixture(new ResourceGateway({ youtubeVideo: true }), false, {
      reviewedMediaForUrl: () => linkOnlyReview
    });
    const result = await fixture.service.request(studyId, request());
    const reviewedVideo = [result.collection.recommendation, ...result.collection.alternatives]
      .find((resource) => resource?.kind === "video");
    expect(reviewedVideo).toMatchObject({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      reviewedMedia: {
        reviewStatus: "reviewed",
        embedEligible: false,
        hookEligible: false,
        evidenceEligible: false
      }
    });
  });

  it("rolls back resources and rejects the provider result when the complete public DTO is invalid", async () => {
    const reviewedMedia: PublicReviewedMedia = {
      schemaVersion: "reviewed-media.v1",
      identity: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
      reviewStatus: "reviewed",
      reviewedAt: "2026-07-16T12:00:00.000Z",
      captionStatus: "verified_present",
      semanticAlternative: "A semantic alternative remains available.",
      targetExplanationClassification: "non_explanatory",
      hookEligible: false,
      embedEligible: true,
      evidenceEligible: false
    };
    const fixture = createFixture(new ResourceGateway({ articleYouTube: true }), false, { reviewedMediaForUrl: () => reviewedMedia });
    const result = await fixture.service.request(studyId, request());
    expect(result.collection).toMatchObject({ status: "failed", recommendation: null, alternatives: [] });
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resources").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT status FROM jobs WHERE operation_kind = 'resource_synthesis'").get()).toEqual({ status: "failed" });
  });

  it("resolves the current objective from assessment, then instruction, then the target fallback during a prerequisite detour", () => {
    const fixture = createFixture(new ResourceGateway());
    expect(fixture.service.getLatest(studyId)).toMatchObject({ objectiveId, status: "not_requested" });

    const prerequisiteId = "10000000-0000-4000-8000-000000000010";
    const prerequisite = objectiveFor(prerequisiteId, "prerequisite_candidate", "Learner can identify the system boundary before comparing energy transfers.");
    fixture.sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, ?, 'prerequisite_candidate', 'required', 'learning', 'not_scheduled', ?, ?)")
      .run(prerequisiteId, studyId, sourceId, JSON.stringify(prerequisite), "2026-07-16T12:01:00.000Z", "2026-07-16T12:01:00.000Z");

    const prerequisitePlan = seedInstructionPlan(fixture, prerequisiteId, 100, "2026-07-16T12:01:00.000Z");
    expect(fixture.service.getLatest(studyId)).toMatchObject({ objectiveId: prerequisiteId, status: "not_requested" });

    const targetPlan = seedInstructionPlan(fixture, objectiveId, 101, "2026-07-16T12:02:00.000Z");
    expect(fixture.service.getLatest(studyId)).toMatchObject({ objectiveId, status: "not_requested" });

    const prerequisiteAssessmentId = randomUUID();
    fixture.sqlite.prepare("INSERT INTO assessment_sessions (id, study_id, objective_id, instruction_plan_id, episode_id, blueprint_json, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', 'active', 'guided', ?, ?)")
      .run(prerequisiteAssessmentId, studyId, prerequisiteId, prerequisitePlan.planId, prerequisitePlan.episodeId, "2026-07-16T12:03:00.000Z", "2026-07-16T12:03:00.000Z");
    const targetAssessmentId = randomUUID();
    fixture.sqlite.prepare("INSERT INTO assessment_sessions (id, study_id, objective_id, instruction_plan_id, episode_id, blueprint_json, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', 'prerequisite_reset', 'guided', ?, ?)")
      .run(targetAssessmentId, studyId, objectiveId, targetPlan.planId, targetPlan.episodeId, "2026-07-16T12:04:00.000Z", "2026-07-16T12:04:00.000Z");

    expect(fixture.service.getLatest(studyId)).toMatchObject({ objectiveId: prerequisiteId, status: "not_requested" });

    fixture.sqlite.prepare("UPDATE assessment_sessions SET status = 'prerequisite_reset', updated_at = ? WHERE id = ?")
      .run("2026-07-16T12:05:00.000Z", prerequisiteAssessmentId);
    fixture.sqlite.prepare("UPDATE assessment_sessions SET status = 'active', updated_at = ? WHERE id = ?")
      .run("2026-07-16T12:06:00.000Z", targetAssessmentId);

    expect(fixture.service.getLatest(studyId)).toMatchObject({ objectiveId, status: "not_requested" });
  });

  it.each([
    ["ordinary checkpoint", "active", null, "ready"],
    ["ordinary independent revision", "active", null, "needs_revision"],
    ["delayed review awaiting confidence", "active", "awaiting_confidence", "ready"],
    ["delayed review awaiting response", "active", "awaiting_response", "ready"],
    ["delayed review fresh transfer", "active", "fresh_transfer", "ready"],
    ["paused checkpoint", "paused", null, "ready"],
    ["enough-for-now checkpoint", "enough_for_now", null, "ready"],
    ["human-help checkpoint", "human_help", null, "ready"]
  ] as const)("keeps resources unavailable while an independent response is pending at %s", async (_label, status, delayedRetrievalStage, itemStatus) => {
    const gateway = new ResourceGateway();
    const fixture = createFixture(gateway);
    const completed = await fixture.service.request(studyId, request());
    expect(completed.collection.status).toBe("complete");
    const pending = seedPendingAssessment(fixture, { status, delayedRetrievalStage, itemStatus });

    expect(fixture.service.getLatest(studyId)).toBeNull();
    expect(fixture.service.getLatest(studyId, objectiveId)).toBeNull();
    await expect(fixture.service.request(studyId, request())).rejects.toThrow(
      "Resources stay hidden until the independent assessment response is complete."
    );
    expect(gateway.dispatches).toHaveLength(2);
    expect(fixture.sqlite.prepare("SELECT count(*) AS count FROM resource_explorations").get()).toEqual({ count: 1 });
    fixture.sqlite.prepare("UPDATE assessment_items SET status = 'complete' WHERE id = ?").run(pending.itemId);
    expect(fixture.service.getLatest(studyId, objectiveId)).toEqual(completed.collection);
  });
});

class ResourceGateway implements OpenAIGateway {
  readonly dispatches: ProviderOperationRequest[] = [];
  private startedResolve!: () => void;
  readonly started = new Promise<void>((resolveStarted) => { this.startedResolve = resolveStarted; });

  constructor(private readonly behavior: {
    zeroResults?: boolean;
    inventedCitation?: boolean;
    unknownSearch?: boolean;
    unknownSearchOnce?: boolean;
    unknownSynthesis?: boolean;
    waitForAbort?: boolean;
    waitAt?: "resource_search" | "resource_synthesis";
    candidateCount?: number;
    webSearchUnsupported?: boolean;
    articleYouTube?: boolean;
    youtubeVideo?: boolean;
    unsafeSynthesisClaim?: boolean;
    beforeReturn?: (request: ProviderOperationRequest) => void;
  } = {}) {}

  private unknownSearchConsumed = false;
  private blockedResolve!: () => void;
  readonly blocked = new Promise<void>((resolveBlocked) => { this.blockedResolve = resolveBlocked; });

  async dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    this.dispatches.push(request);
    this.startedResolve();
    hooks?.onInferenceBoundary?.();
    if (this.behavior.waitForAbort || this.behavior.waitAt === request.operationKind) {
      this.blockedResolve();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true }));
    }
    if (request.operationKind === "resource_search") {
      if (this.behavior.webSearchUnsupported) throw new ProviderGatewayError("web_search_unsupported");
      if (this.behavior.unknownSearch || (this.behavior.unknownSearchOnce && !this.unknownSearchConsumed)) {
        this.unknownSearchConsumed = true;
        throw new UnknownProviderOutcomeError();
      }
      if (this.behavior.zeroResults) {
        this.behavior.beforeReturn?.(request);
        return { receiptId: "search-zero", output: { candidates: [], consultedSources: [] } };
      }
      const candidates = this.behavior.youtubeVideo
        ? [{ title: "Reviewed resource-only video", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", sourceLabel: "YouTube", kind: "video", description: "A reviewed video that is not approved for embedding." }]
        : this.behavior.articleYouTube
        ? [{ title: "Reviewed media mislabeled as an article", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", sourceLabel: "Reviewed Media", kind: "article", description: "An intentionally invalid public mapping fixture." }]
        : this.behavior.candidateCount !== undefined
          ? Array.from({ length: this.behavior.candidateCount }, (_, index) => ({
              title: `Resource ${index + 1}`,
              url: `https://example.edu/resource-${index + 1}`,
              sourceLabel: "Example University",
              kind: "article",
              description: "A grounded resource candidate."
            }))
          : [
              { title: "Energy transfer guide", url: "https://example.edu/energy-guide", sourceLabel: "Example University", kind: "article", description: "A bounded energy accounting guide." },
              { title: "Energy transfer video", url: "https://video.example.edu/energy", sourceLabel: "Example Media", kind: "video", description: "Search-discovered metadata that remains link-only." }
            ];
      this.behavior.beforeReturn?.(request);
      return { receiptId: "search-grounded", output: { candidates, consultedSources: candidates.map((candidate) => ({ url: candidate.url, title: candidate.title })) } };
    }
    if (request.operationKind === "resource_synthesis") {
      if (this.behavior.unknownSynthesis) throw new UnknownProviderOutcomeError();
      const candidates = (request.payload as { candidates: Array<{ citationId: string }> }).candidates;
      const recommendationCitationId = this.behavior.inventedCitation ? "cite_deadbeefdeadbeefdeadbeefdeadbeef" : candidates[0]!.citationId;
      this.behavior.beforeReturn?.(request);
      return { receiptId: "synthesis-grounded", output: {
        recommendationCitationId,
        alternativeCitationIds: candidates.slice(1, 2).map((candidate) => candidate.citationId),
        ...(this.behavior.unsafeSynthesisClaim ? { recommendationBasis: "Proven to improve mastery and engagement." } : {})
      } };
    }
    throw new Error(`Unexpected operation ${request.operationKind}`);
  }

  async deleteFile(): Promise<"deleted"> { return "deleted"; }
}

interface ResourceFixtureOptions {
  probe?: (url: string, signal: AbortSignal) => Promise<ExternalHttpsProbeResult>;
  reviewedMediaForUrl?: (url: string) => PublicReviewedMedia | null;
  probeDeadlineMs?: number;
}

function createFixture(gateway: OpenAIGateway, pro = false, options: ResourceFixtureOptions = {}) {
  const database = createDatabase();
  openDatabases.push(database.sqlite);
  migrate(database.db, { migrationsFolder });
  const clock = new FakeClock(new Date("2026-07-16T12:00:00.000Z"));
  const ids = new DeterministicIdGenerator();
  const now = clock.now().toISOString();
  database.sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, confirmed_question, created_at, updated_at) VALUES (?, 0, 'active', 'teaching', ?, ?, ?, ?)")
    .run(studyId, rawCanaries[2], rawCanaries[0], now, now);
  database.sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, source_attempt, question_candidates_json, selected_question, learner_goal, analysis_status, confirmed_at, created_at) VALUES (?, ?, 1, 'text', ?, ?, '[]', ?, ?, 'ready', ?, ?)")
    .run(sourceId, studyId, rawCanaries[1], rawCanaries[2], rawCanaries[0], rawCanaries[2], now, now);
  database.sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, ?, 'target', 'required', 'learning', 'not_scheduled', ?, ?)")
    .run(objectiveId, studyId, sourceId, JSON.stringify(objective()), now, now);
  const attachmentId = randomUUID();
  database.sqlite.prepare("INSERT INTO attachments (id, study_id, media_kind, state, local_path, sha256, detected_mime, byte_size, created_at) VALUES (?, ?, 'question_screenshot', 'ready', ?, ?, 'image/png', 32, ?)")
    .run(attachmentId, studyId, rawCanaries[4], rawCanaries[5], now);
  database.sqlite.prepare("INSERT INTO provider_handles (id, attachment_id, provider, provider_file_id, credential_fingerprint, input_fingerprint, created_at) VALUES (?, ?, 'openai', ?, ?, 'original', ?)")
    .run(randomUUID(), attachmentId, rawCanaries[6], "b".repeat(64), now);
  const episodeId = randomUUID();
  database.sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'checking', 99, ?)")
    .run(episodeId, studyId, objectiveId, now);
  database.sqlite.prepare("INSERT INTO attempts (id, study_id, episode_id, objective_id, task_id, response, assistance_level, solution_previously_exposed, submitted_at) VALUES (?, ?, ?, ?, ?, ?, 'independent', 0, ?)")
    .run(randomUUID(), studyId, episodeId, objectiveId, randomUUID(), rawCanaries[2], now);
  database.sqlite.prepare(`INSERT INTO coach_exchanges
    (id, study_id, objective_id, owner_entity_id, visible_node_id, owner_kind, source_study_version, provider_job_id, schema_version, exchange_version, command_id, learner_question, focused_answer, assistance_level, strategy_exposed, worked_step_exposed, solution_exposed, suggested_next_action, private_context_json, provider_output_json, created_at)
    VALUES (?, ?, ?, ?, ?, 'decision', 0, ?, 'coach-exchange.v1', 1, ?, ?, 'Use the current objective only.', 'independent', 0, 0, 0, 'continue', ?, ?, ?)`)
    .run(randomUUID(), studyId, objectiveId, objectiveId, `objective:${objectiveId}:decision`, randomUUID(), randomUUID(), rawCanaries[3], JSON.stringify({ coachCanary: rawCanaries[3] }), JSON.stringify({ coachCanary: rawCanaries[3] }), now);
  const configuration = new ProcessModelConfigurationStore();
  const keyVault = new ProcessKeyVault();
  let apiKey: string | null = null;
  if (pro) {
    apiKey = "sk-cycle16-pro-test-abcdefghijklmnopqrstuvwxyz";
    keyVault.set(apiKey);
    configuration.set({ provider: "openai", model: defaultModelConfiguration.model, effort: defaultModelConfiguration.effort, mode: "pro" });
  }
  const coordinator = createTestProviderCoordinator(database.sqlite, gateway, { ids, clock, apiKey });
  const probe = options.probe ?? (async (url: string): Promise<ExternalHttpsProbeResult> => ({ address: { address: "93.184.216.34", family: 4 }, finalUrl: url, method: "HEAD", redirectCount: 0, requestedUrl: url, statusCode: 200 }));
  const service = new ResourceService(
    database.sqlite,
    ids,
    clock,
    configuration,
    coordinator,
    keyVault,
    probe,
    options.reviewedMediaForUrl ?? (() => null),
    options.probeDeadlineMs ?? 8_000
  );
  return { sqlite: database.sqlite, service, configuration, coordinator };
}

function seedExploration(fixture: ReturnType<typeof createFixture>, command: ReturnType<typeof request>): string {
  const id = randomUUID();
  const now = "2026-07-16T12:00:00.000Z";
  const normalized = buildPrivacySafeResourceSearchInput({ studyId, objective: objective() });
  fixture.sqlite.prepare(`INSERT INTO resource_explorations
    (id, study_id, objective_id, command_id, source_study_version, status, normalized_topic, result_count, is_complete, public_message, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, 'searching', ?, 0, 0, 'Searching grounded sources.', ?, ?)`)
    .run(id, studyId, objectiveId, command.commandId, normalized.normalizedTopic, now, now);
  return id;
}

function bindExplorationJob(fixture: ReturnType<typeof createFixture>, explorationId: string, stage: "search" | "synthesis", jobId: string): void {
  const column = stage === "search" ? "search_job_id" : "synthesis_job_id";
  fixture.sqlite.prepare(`UPDATE resource_explorations SET ${column} = ?, status = ? WHERE id = ?`)
    .run(jobId, stage === "search" ? "searching" : "synthesizing", explorationId);
}

function verifiedCandidate(explorationId: string) {
  const normalizedUrl = "https://example.edu/resource-1";
  return {
    citationId: issueCitationId(explorationId, normalizedUrl),
    title: "Resource 1",
    normalizedUrl,
    sourceLabel: "Example University",
    kind: "article" as const,
    description: "A grounded resource candidate.",
    availability: "available" as const,
    availabilityCheckedAt: "2026-07-16T12:00:00.000Z"
  };
}

function request() {
  return { commandId: randomUUID(), expectedStudyVersion: 0, objectiveId };
}

function seedInstructionPlan(
  fixture: ReturnType<typeof createFixture>,
  planObjectiveId: string,
  sequence: number,
  timestamp: string
): { episodeId: string; planId: string } {
  const episodeId = randomUUID();
  const planId = randomUUID();
  fixture.sqlite.prepare("INSERT INTO episodes (id, study_id, objective_id, phase, sequence, started_at) VALUES (?, ?, ?, 'checking', ?, ?)")
    .run(episodeId, studyId, planObjectiveId, sequence, timestamp);
  fixture.sqlite.prepare("INSERT INTO instruction_plans (id, study_id, source_revision_id, objective_id, episode_id, route, route_basis, title, status, selected_view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'target_instruction', 'fixture', 'Fixture plan', 'complete', 'guided', ?, ?)")
    .run(planId, studyId, sourceId, planObjectiveId, episodeId, timestamp, timestamp);
  return { episodeId, planId };
}

function seedPendingAssessment(
  fixture: ReturnType<typeof createFixture>,
  input: {
    status: "active" | "paused" | "enough_for_now" | "human_help";
    delayedRetrievalStage: "awaiting_confidence" | "awaiting_response" | "fresh_transfer" | null;
    itemStatus: "ready" | "needs_revision";
  }
): { itemId: string; sessionId: string } {
  const now = "2026-07-16T12:05:00.000Z";
  const { episodeId, planId } = seedInstructionPlan(fixture, objectiveId, 100, now);
  const sessionId = randomUUID();
  const itemId = randomUUID();
  fixture.sqlite.prepare(`INSERT INTO assessment_sessions
    (id, study_id, objective_id, instruction_plan_id, review_number, episode_id, blueprint_json, status, current_item_id, selected_view, delayed_retrieval_stage, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, 'guided', ?, ?, ?)`)
    .run(sessionId, studyId, objectiveId, planId, input.delayedRetrievalStage ? 1 : null, episodeId, input.status, itemId, input.delayedRetrievalStage, now, now);
  fixture.sqlite.prepare(`INSERT INTO assessment_items
    (id, session_id, sequence, round_number, objective_id, facet_ids_json, task_model, context_family, prompt, response_format, options_json, input_label, input_help, representation, accessible_alternative, status, assistance_level, hint_revealed, attempt_count, demonstrates_transfer, demands_reasoning, created_at)
    VALUES (?, ?, 1, 1, ?, '["energy-accounting"]', 'constructed_response', 'resource-guard-fixture', 'Compare the transfers in this new system.', 'plain_text', '[]', 'Your response', NULL, 'text', 'A text-only checkpoint prompt.', ?, 'independent', false, 0, true, true, ?)`)
    .run(itemId, sessionId, objectiveId, input.itemStatus, now);
  return { itemId, sessionId };
}

function objective(): ObjectiveContract {
  return {
    id: objectiveId,
    studentFriendlyGoal: "Learner can compare energy transfers in a bounded system.",
    discipline: "physics",
    courseLevel: "high school",
    knowledgeType: "conceptual_causal",
    sourceQuestionAlignment: rawCanaries[0]!,
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "energy-accounting", claim: "Compare transfers within a named boundary.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response"],
    constructRelevantScoringCriteria: [{ id: "boundary", learnerFacingDescription: "Names the system boundary and transfer direction.", facetIds: ["energy-accounting"] }],
    boundaryCases: [rawCanaries[4]!],
    commonErrorHypotheses: [rawCanaries[3]!, rawCanaries[5]!, rawCanaries[6]!],
    confidenceBasis: rawCanaries[3]!,
    learnerConfirmedAt: "2026-07-16T11:00:00.000Z"
  };
}

function objectiveFor(
  id: string,
  role: "target" | "prerequisite_candidate",
  studentFriendlyGoal: string
): ObjectiveContract {
  return { ...objective(), id, role, requiredStatus: "required", studentFriendlyGoal };
}

function learningSnapshot(sqlite: ReturnType<typeof createDatabase>["sqlite"]) {
  return {
    study: sqlite.prepare("SELECT version, episode_phase, learner_goal, confirmed_question FROM studies WHERE id = ?").get(studyId),
    objective: sqlite.prepare("SELECT evidence_state, retention_stage, contract_json FROM objectives WHERE id = ?").get(objectiveId),
    attempts: sqlite.prepare("SELECT count(*) AS count FROM attempts WHERE study_id = ?").get(studyId),
    evidence: sqlite.prepare("SELECT count(*) AS count FROM evidence_records WHERE study_id = ?").get(studyId),
    coaching: sqlite.prepare("SELECT count(*) AS count FROM coach_exchanges WHERE study_id = ?").get(studyId)
  };
}

function resumeRequest(collection: PublicResourceCollection): ResourceCollectionRequest {
  if (!collection.resumeBinding) throw new Error("Expected a resumable resource collection");
  return {
    ...collection.resumeBinding,
    objectiveId: collection.objectiveId
  };
}

async function authorizationChallenge(promise: Promise<unknown>): Promise<ProviderAuthorizationRequiredError> {
  try { await promise; }
  catch (error) {
    if (error instanceof ProviderAuthorizationRequiredError) return error;
    throw error;
  }
  throw new Error("Expected exact Pro authorization challenge");
}
