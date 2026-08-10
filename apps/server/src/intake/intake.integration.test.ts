import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import type { OpenAIGateway, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";
import { createDatabase } from "../db.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { buildIntakeFixture, FixtureBackedOpenAIGateway, FixtureIntakeAnalyzer, type IntakeFixtureInput } from "./fixture-provider.js";
import { IntakeService, IntakeValidationError } from "./intake-service.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("fixture intake and diagnostic", () => {
  it("requires explicit selection, preserves learner corrections, and bounds objectives", async () => {
    const fixture = serviceFixture();
    const study = fixture.service.createStudy();
    const submitted = await fixture.service.submitSource(study.studyId, sourceRequest(0, "[fixture:multiple] Question 1: motion. Question 2: force."));
    expect(submitted.sourceRevision.analysis?.questionCandidates).toHaveLength(2);
    const base = {
      commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: submitted.sourceRevision.id,
      confirmedTranscription: "Learner-corrected transcription.", confirmedQuestion: "Explain how net force changes motion.", learnerGoal: "I want to explain the relationship, not just substitute values.", courseContext: null
    };
    await expect(fixture.service.confirmSource(study.studyId, { ...base, selectedCandidateId: null })).rejects.toThrow(IntakeValidationError);
    const selectedCandidateId = submitted.sourceRevision.analysis?.questionCandidates[1]?.id ?? null;
    const confirmed = await fixture.service.confirmSource(study.studyId, { ...base, selectedCandidateId });
    expect(confirmed.sourceRevision.analysis?.transcription).toBe("Learner-corrected transcription.");
    expect(confirmed.sourceRevision.selectedQuestion).toBe(base.confirmedQuestion);
    expect(confirmed.objectives).toHaveLength(4);
    expect(confirmed.objectives.filter((objective) => objective.role === "target")).toHaveLength(1);
    expect(confirmed.objectives[0]?.studentFriendlyGoal).toBe(submitted.sourceRevision.analysis?.questionCandidates[1]?.targetCapability);
    expect(confirmed.objectives.every((objective) => objective.studentFriendlyGoal.startsWith("Learner can "))).toBe(true);
    expect(JSON.stringify(confirmed)).not.toMatch(/answer key|mastered|failure/i);
    fixture.sqlite.close();
  });

  it("rejects missing ambiguity context and routes a scorable advanced attempt directly", async () => {
    const fixture = serviceFixture();
    const study = fixture.service.createStudy();
    const submitted = await fixture.service.submitSource(study.studyId, { ...sourceRequest(0, "[fixture:ambiguous] What is the rate?"), sourceAttempt: "[advanced] I checked units and boundary cases before reaching a conclusion." });
    const confirmation = {
      commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: submitted.sourceRevision.id,
      confirmedTranscription: submitted.sourceRevision.analysis!.transcription,
      confirmedQuestion: submitted.sourceRevision.analysis!.questionCandidates[0]!.question,
      learnerGoal: "I want to connect the representation to the rate.", selectedCandidateId: submitted.sourceRevision.analysis!.questionCandidates[0]!.id,
      courseContext: null
    };
    await expect(fixture.service.confirmSource(study.studyId, confirmation)).rejects.toThrow(IntakeValidationError);
    const confirmed = await fixture.service.confirmSource(study.studyId, { ...confirmation, courseContext: "Physics / motion" });
    expect(confirmed.diagnostic).toMatchObject({ status: "routed", route: "transfer_challenge", probesUsed: 0, learnerStatusClaim: null });
    fixture.sqlite.close();
  });

  it("treats Skip and Not sure as low-certainty routing information rather than failure", async () => {
    const skipFixture = await confirmedFixture();
    const skipped = await skipFixture.service.answerDiagnostic(skipFixture.studyId, skipFixture.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "skip", response: null });
    expect(skipped.diagnostic).toMatchObject({ status: "skipped", route: "uncertain", certainty: "low", learnerStatusClaim: null });
    expect(skipped.diagnostic.whyThisPath).toMatch(/no failure is recorded/i);
    skipFixture.sqlite.close();

    const unsureFixture = await confirmedFixture();
    const unsure = await unsureFixture.service.answerDiagnostic(unsureFixture.studyId, unsureFixture.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "not_sure", response: null });
    expect(unsure.diagnostic).toMatchObject({ status: "routed", route: "target_instruction", certainty: "low", learnerStatusClaim: null });
    unsureFixture.sqlite.close();
  });

  it("stops after at most three probes and stops early on an informative response", async () => {
    const capped = await confirmedFixture();
    let version = 2;
    for (const response of ["x", "y", "z"]) {
      const result = await capped.service.answerDiagnostic(capped.studyId, capped.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: version, kind: "response", response });
      version = result.studyVersion;
      if (response !== "z") expect(result.diagnostic.status).toBe("awaiting_response");
      else expect(result.diagnostic.status).toBe("routed");
    }
    expect(capped.service.getDiagnostic(capped.diagnostic.id).probesUsed).toBe(3);
    capped.sqlite.close();

    const early = await confirmedFixture();
    const result = await early.service.answerDiagnostic(early.studyId, early.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "response", response: "I would begin with the governing relationship because it connects the known quantity to the unknown." });
    expect(result.diagnostic).toMatchObject({ status: "routed", probesUsed: 1 });
    early.sqlite.close();
  });

  it("supersedes a late analysis result instead of overwriting the newest correction", async () => {
    const gateway = new ControlledGateway();
    const fixture = serviceFixture(gateway);
    const study = fixture.service.createStudy();
    const firstPromise = fixture.service.submitSource(study.studyId, sourceRequest(0, "First source revision"));
    await gateway.waitForDispatches(1);
    const secondPromise = fixture.service.submitSource(study.studyId, sourceRequest(1, "Corrected source revision"));
    await gateway.waitForDispatches(2);
    gateway.resolve(1);
    const second = await secondPromise;
    gateway.resolve(0);
    const first = await firstPromise;
    expect(second.sourceRevision.analysisStatus).toBe("ready");
    expect(second.sourceRevision.analysis?.transcription).toBe("Corrected source revision");
    expect(first.sourceRevision.analysisStatus).toBe("superseded");
    expect(first.sourceRevision.analysis).toBeNull();
    fixture.sqlite.close();
  });

  it("supersedes the prior objective route when a learner submits a post-confirmation revision", async () => {
    const fixture = await confirmedFixture();
    const revised = await fixture.service.submitSource(fixture.studyId, sourceRequest(2, "A corrected question after the first route was proposed."));
    expect(revised.studyVersion).toBe(3);
    expect(revised.sourceRevision.analysisStatus).toBe("ready");
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM objectives WHERE study_id = ? AND superseded_at IS NULL").get(fixture.studyId) as { count: number }).count).toBe(0);
    expect((fixture.sqlite.prepare("SELECT status FROM diagnostic_sessions WHERE study_id = ?").get(fixture.studyId) as { status: string }).status).toBe("superseded");
    fixture.sqlite.close();
  });
});

function serviceFixture(gateway: OpenAIGateway = new FixtureBackedOpenAIGateway()) {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const ids = new DeterministicIdGenerator();
  const clock = new FakeClock();
  const coordinator = createTestProviderCoordinator(sqlite, gateway, { ids, clock });
  const service = new IntakeService(sqlite, new FixtureIntakeAnalyzer(gateway), ids, clock, coordinator);
  return { sqlite, service };
}

function sourceRequest(expectedStudyVersion: number, text: string) {
  return { commandId: randomUUID(), expectedStudyVersion, sourceKind: "text" as const, text, attachmentRef: null, sourceAttempt: null, crop: null };
}

async function confirmedFixture() {
  const fixture = serviceFixture();
  const study = fixture.service.createStudy();
  const submitted = await fixture.service.submitSource(study.studyId, sourceRequest(0, "Solve a relationship and explain why each operation is valid."));
  const analysis = submitted.sourceRevision.analysis!;
  const confirmed = await fixture.service.confirmSource(study.studyId, {
    commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: submitted.sourceRevision.id,
    confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question,
    learnerGoal: "I want to justify the method.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null
  });
  return { ...fixture, studyId: study.studyId, diagnostic: confirmed.diagnostic };
}

class ControlledGateway implements OpenAIGateway {
  private readonly pending: Array<{ request: ProviderOperationRequest; resolve: (result: ProviderOperationResult) => void }> = [];

  dispatch(request: ProviderOperationRequest): Promise<ProviderOperationResult> {
    return new Promise((resolvePromise) => { this.pending.push({ request, resolve: resolvePromise }); });
  }
  async deleteFile(): Promise<"deleted"> { return "deleted"; }
  async waitForDispatches(count: number): Promise<void> {
    for (let attempt = 0; attempt < 30 && this.pending.length < count; attempt += 1) await Promise.resolve();
    if (this.pending.length < count) throw new Error(`Expected ${count} dispatches`);
  }
  resolve(index: number): void {
    const item = this.pending[index];
    if (!item) throw new Error("Missing pending dispatch");
    item.resolve({ receiptId: `controlled-${index}`, output: buildIntakeFixture(item.request.payload as IntakeFixtureInput) });
  }
}
