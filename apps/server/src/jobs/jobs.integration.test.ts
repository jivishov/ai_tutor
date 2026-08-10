import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import type { EffectiveModelConfiguration } from "@atlas/contracts";
import { defaultModelConfiguration } from "@atlas/model-catalog";
import { credentialFingerprint } from "../attachments/cleanup-service.js";
import { createDatabase } from "../db.js";
import { DeterministicIdGenerator, FakeClock, FakeOpenAIGateway } from "../infrastructure/fakes.js";
import type { ProviderDispatchHooks } from "../infrastructure/ports.js";
import { buildIntakeFixture, FixtureBackedOpenAIGateway } from "../intake/fixture-provider.js";
import { ProviderAuthorizationRequiredError, ProviderOperationCoordinator, ProviderStaleResultError } from "../provider/operation-coordinator.js";
import { UnknownProviderOutcomeError } from "../provider/provider-errors.js";
import { ProConfirmationService } from "../security/pro-confirmation.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const standard = { provider: "fixture", ...defaultModelConfiguration, effort: "none", mode: "standard", catalogRevision: "fixture-v1" } satisfies EffectiveModelConfiguration;

describe("durable provider operation coordinator", () => {
  it("persists exact Pro intent before challenge and consumes authorization once before dispatch", async () => {
    const fixture = coordinatorFixture();
    const input = executionInput(fixture.studyId, { ...standard, mode: "pro" as const });
    let challenge: ProviderAuthorizationRequiredError | null = null;
    try { await fixture.coordinator.execute(input); }
    catch (error) { if (error instanceof ProviderAuthorizationRequiredError) challenge = error; else throw error; }
    expect(challenge?.challenge).toMatchObject({ operationKind: "intake_analysis", mode: "pro", possibleDuplicateCost: false });
    expect(fixture.gateway.dispatches).toHaveLength(0);
    const persisted = fixture.sqlite.prepare("SELECT j.status, po.authorization_json, po.input_json FROM jobs j JOIN provider_operations po ON po.job_id = j.id").get() as { status: string; authorization_json: string | null; input_json: string };
    expect(persisted.status).toBe("awaiting_confirmation");
    expect(persisted.authorization_json).toBeNull();
    expect(persisted.input_json).not.toContain(challenge!.challenge.nonce);

    fixture.clock.advance(120_001);
    let refreshed: ProviderAuthorizationRequiredError | null = null;
    try { await fixture.coordinator.execute({ ...input, confirmationNonce: challenge!.challenge.nonce }); }
    catch (error) { if (error instanceof ProviderAuthorizationRequiredError) refreshed = error; else throw error; }
    expect(refreshed?.challenge.nonce).not.toBe(challenge!.challenge.nonce);
    expect(fixture.gateway.dispatches).toHaveLength(0);
    const result = await fixture.coordinator.execute({ ...input, confirmationNonce: refreshed!.challenge.nonce });
    fixture.coordinator.markSucceeded(result.jobId);
    expect(fixture.gateway.dispatches).toHaveLength(1);
    const authorization = JSON.parse((fixture.sqlite.prepare("SELECT authorization_json FROM provider_operations WHERE job_id = ?").get(result.jobId) as { authorization_json: string }).authorization_json) as Record<string, unknown>;
    expect(authorization).toMatchObject({ jobId: result.jobId, sourceVersion: 0, operationKind: "intake_analysis", mode: "pro" });
    expect(JSON.stringify(authorization)).not.toContain(challenge!.challenge.nonce);
    expect(fixture.coordinator.publicJob(result.jobId).status).toBe("succeeded");
    fixture.sqlite.close();
  });

  it("rejects an unsupported resource-search model before enqueue or dispatch without substitution", async () => {
    const fixture = coordinatorFixture();
    await expect(fixture.coordinator.execute({
      studyId: fixture.studyId,
      sourceVersion: 0,
      operationKey: randomUUID(),
      operationKind: "resource_search",
      input: {
        studyId: fixture.studyId,
        objectiveId: randomUUID(),
        discipline: "physics",
        courseLevel: "high school",
        normalizedTopic: "energy transfers",
        confirmedObjective: "Learner can compare energy transfers."
      },
      effectiveConfig: {
        provider: "openai",
        model: "not-in-the-catalog",
        effort: "none",
        mode: "standard",
        catalogRevision: standard.catalogRevision
      }
    })).rejects.toMatchObject({ code: "web_search_unsupported" });
    expect(fixture.gateway.dispatches).toHaveLength(0);
    expect(fixture.coordinator.listPublicJobs(fixture.studyId)).toEqual([]);
    fixture.sqlite.close();
  });

  it("recovers only pre-dispatch work, marks boundary-crossed work unknown, and reclaims a received result for commit", async () => {
    const fixture = coordinatorFixture();
    const safe = fixture.coordinator.enqueue(executionInput(fixture.studyId));
    fixture.sqlite.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(safe.id);
    const uncertain = fixture.coordinator.enqueue({ ...executionInput(fixture.studyId), operationKey: randomUUID() });
    fixture.sqlite.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(uncertain.id);
    fixture.sqlite.prepare("UPDATE provider_operations SET dispatch_phase = 'inference_started' WHERE job_id = ?").run(uncertain.id);
    const receiptInput = { ...executionInput(fixture.studyId), operationKey: randomUUID() };
    const receiptReady = fixture.coordinator.enqueue(receiptInput);
    fixture.sqlite.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(receiptReady.id);
    fixture.sqlite.prepare("UPDATE provider_operations SET output_json = ?, receipt_id = 'receipt-before-crash', dispatch_phase = 'provider_received' WHERE job_id = ?")
      .run(JSON.stringify(buildIntakeFixture(intakeInput(fixture.studyId))), receiptReady.id);

    expect(fixture.coordinator.recoverAfterRestart()).toEqual({ requeued: 1, uncertain: 1, blockedAuth: 0, receiptReady: 1 });
    expect(fixture.coordinator.publicJob(safe.id).status).toBe("queued");
    expect(fixture.coordinator.publicJob(uncertain.id).status).toBe("unknown_outcome");
    expect(fixture.coordinator.publicJob(receiptReady.id).status).toBe("queued");
    const resumed = await fixture.coordinator.execute(receiptInput);
    expect(resumed).toMatchObject({ jobId: receiptReady.id, receiptId: "receipt-before-crash", reusedReceipt: true });
    fixture.coordinator.commit(resumed.jobId, 0, () => undefined);
    expect(fixture.coordinator.publicJob(receiptReady.id).status).toBe("succeeded");
    expect(fixture.gateway.dispatches).toHaveLength(0);
    fixture.sqlite.close();
  });

  it("never auto-retries unknown outcomes and requires an explicit duplicate-cost successor", async () => {
    const fixture = coordinatorFixture(new UnknownThenGateway());
    const input = executionInput(fixture.studyId);
    await expect(fixture.coordinator.execute(input)).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    const prior = fixture.coordinator.listPublicJobs(fixture.studyId)[0]!;
    expect(prior.status).toBe("unknown_outcome");
    expect(fixture.coordinator.recoverAfterRestart()).toMatchObject({ requeued: 0, uncertain: 0 });
    const retryCommand = randomUUID();
    const retry = fixture.coordinator.retryUnknown(prior.id, retryCommand);
    expect(retry).toMatchObject({ predecessorJobId: prior.id, possibleDuplicateCost: true, status: "queued" });
    expect(fixture.coordinator.retryUnknown(prior.id, retryCommand).id).toBe(retry.id);
    const execution = await fixture.coordinator.execute(input);
    expect(execution.jobId).toBe(retry.id);
    fixture.coordinator.markSucceeded(execution.jobId);
    expect(fixture.coordinator.publicJob(retry.id).status).toBe("succeeded");
    expect(fixture.gateway.dispatches).toHaveLength(2);
    fixture.sqlite.close();
  });

  it("keeps Pro approval and selected-job callbacks bound to an explicit unknown-outcome successor", async () => {
    const fixture = coordinatorFixture(new UnknownThenGateway());
    const input = executionInput(fixture.studyId, { ...standard, mode: "pro" });
    const firstChallenge = await authorizationChallenge(fixture.coordinator.execute(input));
    await expect(fixture.coordinator.execute({ ...input, confirmationNonce: firstChallenge.challenge.nonce }))
      .rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    const prior = fixture.coordinator.listPublicJobs(fixture.studyId)[0]!;
    const retry = fixture.coordinator.retryUnknown(prior.id, randomUUID());
    const selected: string[] = [];
    const retryChallenge = await authorizationChallenge(fixture.coordinator.execute(
      input,
      new AbortController().signal,
      (jobId) => selected.push(jobId)
    ));
    expect(retryChallenge.challenge).toMatchObject({ jobId: retry.id, possibleDuplicateCost: true });
    const result = await fixture.coordinator.execute(
      { ...input, confirmationNonce: retryChallenge.challenge.nonce },
      new AbortController().signal,
      (jobId) => selected.push(jobId)
    );
    expect(result.jobId).toBe(retry.id);
    expect(selected).toEqual([retry.id, retry.id]);
    fixture.coordinator.markSucceeded(result.jobId);
    expect(fixture.gateway.dispatches).toHaveLength(2);
    fixture.sqlite.close();
  });

  it("cancels before dispatch and rejects a late provider receipt", async () => {
    const delayed = new DeferredGateway();
    const fixture = coordinatorFixture(delayed);
    const pending = fixture.coordinator.execute(executionInput(fixture.studyId));
    await delayed.started;
    const job = fixture.coordinator.listPublicJobs(fixture.studyId)[0]!;
    expect(fixture.coordinator.cancel(job.id).status).toBe("canceled");
    delayed.resolve();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect((fixture.sqlite.prepare("SELECT output_json FROM provider_operations WHERE job_id = ?").get(job.id) as { output_json: string | null }).output_json).toBeNull();
    fixture.sqlite.close();
  });

  it("rejects a stale canonical commit and supersedes the completed transport result", async () => {
    const fixture = coordinatorFixture();
    const execution = await fixture.coordinator.execute(executionInput(fixture.studyId));
    fixture.sqlite.prepare("UPDATE studies SET version = 1 WHERE id = ?").run(fixture.studyId);
    let committed = false;
    expect(() => fixture.coordinator.commit(execution.jobId, 0, () => { committed = true; })).toThrow(ProviderStaleResultError);
    expect(committed).toBe(false);
    expect(fixture.coordinator.publicJob(execution.jobId).status).toBe("superseded");
    fixture.sqlite.close();
  });

  it("rolls back a failed canonical callback before durably superseding the provider result", async () => {
    const fixture = coordinatorFixture();
    const execution = await fixture.coordinator.execute(executionInput(fixture.studyId));
    expect(() => fixture.coordinator.commit(execution.jobId, 0, () => {
      fixture.sqlite.prepare("UPDATE studies SET episode_phase = 'teaching' WHERE id = ?").run(fixture.studyId);
      throw new Error("canonical_commit_failed");
    })).toThrow("canonical_commit_failed");
    expect(fixture.sqlite.prepare("SELECT episode_phase FROM studies WHERE id = ?").get(fixture.studyId)).toEqual({ episode_phase: "drafting" });
    expect(fixture.coordinator.publicJob(execution.jobId).status).toBe("superseded");
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM public_stream_events WHERE job_id = ? AND public_payload_json LIKE '%superseded%'").get(execution.jobId) as { count: number }).count).toBe(1);
    fixture.sqlite.close();
  });

  it("supersedes every nested participant when later outer canonical work rolls back", async () => {
    const fixture = coordinatorFixture();
    const outer = await fixture.coordinator.execute(executionInput(fixture.studyId));
    const inner = await fixture.coordinator.execute({ ...executionInput(fixture.studyId), operationKey: randomUUID() });
    expect(() => fixture.coordinator.commit(outer.jobId, 0, () => {
      fixture.sqlite.prepare("UPDATE studies SET episode_phase = 'teaching' WHERE id = ?").run(fixture.studyId);
      fixture.coordinator.commit(inner.jobId, 0, () => {
        fixture.sqlite.prepare("UPDATE studies SET learner_goal = 'nested canonical write' WHERE id = ?").run(fixture.studyId);
      });
      throw new Error("outer_canonical_commit_failed");
    })).toThrow("outer_canonical_commit_failed");
    expect(fixture.sqlite.prepare("SELECT episode_phase, learner_goal FROM studies WHERE id = ?").get(fixture.studyId)).toEqual({ episode_phase: "drafting", learner_goal: null });
    expect(fixture.coordinator.publicJob(outer.jobId).status).toBe("superseded");
    expect(fixture.coordinator.publicJob(inner.jobId).status).toBe("superseded");
    fixture.sqlite.close();
  });

  it("blocks key loss and rotation, then resumes only the bound credential", async () => {
    const fixture = coordinatorFixture();
    let currentKey: string | null = "sk-cycle-twelve-original-abcdefghijklmnopqrstuvwxyz";
    const confirmations = new ProConfirmationService(fixture.clock, fixture.ids);
    const coordinator = new ProviderOperationCoordinator(fixture.sqlite, fixture.ids, fixture.clock, fixture.gateway, fixture.gateway, confirmations, () => currentKey);
    const configuration: EffectiveModelConfiguration = { provider: "openai", model: "gpt-5.1", effort: "high", mode: "standard", catalogRevision: "test-revision" };
    const originalFingerprint = credentialFingerprint(currentKey);
    const input = { ...executionInput(fixture.studyId, configuration), credentialFingerprint: originalFingerprint };
    currentKey = "sk-cycle-twelve-rotated-abcdefghijklmnopqrstuvwxyz";
    await expect(coordinator.execute(input)).rejects.toMatchObject({ code: "authentication_required" });
    const job = coordinator.listPublicJobs(fixture.studyId)[0]!;
    expect(job.status).toBe("blocked_auth");
    expect(coordinator.resumeBlockedAuth(credentialFingerprint(currentKey))).toBe(0);
    currentKey = "sk-cycle-twelve-original-abcdefghijklmnopqrstuvwxyz";
    expect(coordinator.resumeBlockedAuth(originalFingerprint)).toBe(1);
    expect(coordinator.publicJob(job.id).status).toBe("queued");
    fixture.sqlite.close();
  });

  it("records indeterminate lazy upload as unknown with private cleanup uncertainty", async () => {
    const fixture = coordinatorFixture(new UnknownUploadGateway());
    await expect(fixture.coordinator.execute(executionInput(fixture.studyId))).rejects.toBeInstanceOf(UnknownProviderOutcomeError);
    const row = fixture.sqlite.prepare("SELECT j.status, po.dispatch_phase, po.unknown_cleanup_possible FROM jobs j JOIN provider_operations po ON po.job_id = j.id").get();
    expect(row).toEqual({ status: "unknown_outcome", dispatch_phase: "upload_started", unknown_cleanup_possible: 1 });
    fixture.sqlite.close();
  });
});

function coordinatorFixture<T extends FakeOpenAIGateway | DeferredGateway = FakeOpenAIGateway>(gateway?: T) {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const ids = new DeterministicIdGenerator();
  const clock = new FakeClock();
  const studyId = randomUUID();
  sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)").run(studyId, clock.now().toISOString(), clock.now().toISOString());
  const selected = gateway ?? new FixtureBackedOpenAIGateway() as unknown as T;
  const coordinator = new ProviderOperationCoordinator(sqlite, ids, clock, selected, selected, new ProConfirmationService(clock, ids), () => null);
  return { sqlite, ids, clock, studyId, gateway: selected, coordinator };
}

function executionInput(studyId: string, effectiveConfig: EffectiveModelConfiguration = standard) {
  return { studyId, sourceVersion: 0, operationKey: randomUUID(), operationKind: "intake_analysis" as const, input: intakeInput(studyId), effectiveConfig };
}

function intakeInput(studyId: string) {
  return { studyId, sourceRevisionId: randomUUID(), sourceKind: "text" as const, text: "Solve 2x + 5 = 17 and explain each operation.", sourceAttempt: null, crop: null, attachmentId: null };
}

class DeferredGateway extends FakeOpenAIGateway {
  private release!: () => void;
  private releaseStarted!: () => void;
  readonly started = new Promise<void>((resolve) => { this.releaseStarted = resolve; });
  private readonly wait = new Promise<void>((resolve) => { this.release = resolve; });
  override async dispatch(request: Parameters<FakeOpenAIGateway["dispatch"]>[0], signal: AbortSignal) {
    this.dispatches.push(request);
    this.releaseStarted();
    await this.wait;
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    return { receiptId: "late-receipt", output: buildIntakeFixture(request.payload as Parameters<typeof buildIntakeFixture>[0]) };
  }
  resolve(): void { this.release(); }
}

class UnknownThenGateway extends FakeOpenAIGateway {
  override async dispatch(request: Parameters<FakeOpenAIGateway["dispatch"]>[0], signal: AbortSignal, hooks?: ProviderDispatchHooks) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    this.dispatches.push(request);
    if (this.dispatches.length === 1) {
      hooks?.onInferenceBoundary?.();
      throw new UnknownProviderOutcomeError();
    }
    return { receiptId: "retry-receipt", output: buildIntakeFixture(request.payload as Parameters<typeof buildIntakeFixture>[0]) };
  }
}

class UnknownUploadGateway extends FakeOpenAIGateway {
  override async dispatch(request: Parameters<FakeOpenAIGateway["dispatch"]>[0], signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<never> {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    this.dispatches.push(request);
    hooks?.onUploadBoundary?.();
    throw new UnknownProviderOutcomeError();
  }
}

async function authorizationChallenge(promise: Promise<unknown>): Promise<ProviderAuthorizationRequiredError> {
  try { await promise; }
  catch (error) {
    if (error instanceof ProviderAuthorizationRequiredError) return error;
    throw error;
  }
  throw new Error("Expected exact Pro authorization challenge");
}
