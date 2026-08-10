import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import type { PublicStudyRecovery, PublicSyncSnapshot, StudyCommand } from "@atlas/contracts";
import { IdempotentCommandBoundary } from "../commands/idempotent-command-boundary.js";
import { createDatabase } from "../db.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { FixtureBackedOpenAIGateway } from "../intake/fixture-provider.js";
import { SqliteStudyTransactionBoundary } from "../persistence/sqlite-study-repository.js";
import { PublicEventStreamStore } from "./public-event-stream.js";
import { PublicSyncSnapshotBuilder } from "./public-sync-snapshot.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("public event replay and canonical sync", () => {
  it("deduplicates commands, streams monotonic sanitized events, and falls back to an equivalent complete snapshot", () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const studyId = randomUUID();
    new SqliteStudyTransactionBoundary(sqlite).createStudy(studyId, "2026-07-14T00:00:00.000Z");
    const boundary = new IdempotentCommandBoundary(sqlite);
    const firstCommand = pauseCommand(studyId, 0);
    const first = boundary.execute(firstCommand, ({ nextVersion }) => eventDraft(studyId, nextVersion));
    expect(boundary.execute(firstCommand, () => { throw new Error("Duplicate command must not mutate"); })).toEqual({ event: first.event, duplicate: true });
    const second = boundary.execute(pauseCommand(studyId, 1), ({ nextVersion }) => eventDraft(studyId, nextVersion));

    const clock = new FakeClock();
    const gateway = new FixtureBackedOpenAIGateway();
    const coordinator = createTestProviderCoordinator(sqlite, gateway, { ids: new DeterministicIdGenerator(), clock });
    const job = coordinator.enqueue({
      studyId,
      sourceVersion: 2,
      operationKey: randomUUID(),
      operationKind: "intake_analysis",
      effectiveConfig: { provider: "fixture", model: "fixture-v1", effort: "none", mode: "standard", catalogRevision: "fixture-v1" },
      input: { studyId, sourceRevisionId: randomUUID(), sourceKind: "text", text: "A bounded source", sourceAttempt: null, crop: null, attachmentId: null }
    });
    const canonical = recovery(studyId, 2, [job]);
    const stream: PublicEventStreamStore = new PublicEventStreamStore(sqlite, (id): PublicSyncSnapshot => new PublicSyncSnapshotBuilder(() => canonical, () => null, coordinator, (studyId) => stream.latestEventId(studyId)).build(id), 1);

    const afterFirst = stream.replay(studyId, first.event.eventId);
    expect(afterFirst.kind).toBe("snapshot");
    const latestOnly = stream.replay(studyId, stream.latestEventId(studyId) - 1);
    expect(latestOnly.kind).toBe("events");
    if (latestOnly.kind === "events") expect(latestOnly.events[0]).toMatchObject({ kind: "provider_job", job: { id: job.id, status: "queued" } });
    const fallback = stream.replay(studyId, 0);
    expect(fallback.kind).toBe("snapshot");
    if (fallback.kind === "snapshot") {
      expect(fallback.snapshot.recovery).toEqual(canonical);
      expect(fallback.snapshot.jobs).toEqual([job]);
      expect(fallback.snapshot.latestEventId).toBe(stream.latestEventId(studyId));
      expect(JSON.stringify(fallback.snapshot)).not.toMatch(/input_json|output_json|nonce|api.?key|local_path|sha256|provider_file_id|criterion|rubric|answer/i);
      expect(stream.toSse(fallback)).toContain("event: snapshot");
    }
    expect(second.event.eventId).toBeGreaterThan(first.event.eventId);
    sqlite.close();
  });
});

function pauseCommand(studyId: string, expectedStudyVersion: number): StudyCommand {
  return { commandId: randomUUID(), studyId, expectedStudyVersion, kind: "pause_study", payload: {} };
}

function eventDraft(studyId: string, studyVersion: number) {
  return { event: { eventId: 1, studyId, studyVersion, kind: "episode_phase_changed" as const, payload: { phase: "paused" as const }, occurredAt: "2026-07-14T00:00:00.000Z" } };
}

function recovery(studyId: string, studyVersion: number, jobs: PublicStudyRecovery["recovery"]["jobs"]): PublicStudyRecovery {
  return {
    studyId,
    studyVersion,
    phase: "intake",
    presentationPreference: null,
    presentationRevision: 0,
    sourceRevision: null,
    diagnostic: null,
    instructionPlan: null,
    assessment: null,
    objectives: [],
    dueReview: null,
    coachExchanges: [],
    recovery: {
      sourceRevisionCount: 0,
      episodeCount: 0,
      attemptCount: 0,
      evidenceCount: 0,
      jobStatuses: jobs.map((job) => job.status),
      jobs,
      generatedArtifactCount: 0,
      layoutPreferences: null,
      unknownProviderOutcomeRequiresAction: false
    }
  };
}
