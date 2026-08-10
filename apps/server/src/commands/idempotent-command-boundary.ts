import type Database from "better-sqlite3";
import { publicStudyEventSchema, type PublicStudyEvent, type StudyCommand } from "@atlas/contracts";
import type { StudyTransactionContext } from "../domain/repository.js";
import { SqliteStudyTransactionBoundary } from "../persistence/sqlite-study-repository.js";

export type CommandMutation = {
  event: PublicStudyEvent;
  outbox?: {
    id: string;
    operationKey: string;
    jobKind: string;
    payload: unknown;
    createdAt: string;
  };
};

export class IdempotentCommandBoundary {
  private readonly versions: SqliteStudyTransactionBoundary;
  constructor(private readonly sqlite: Database.Database) { this.versions = new SqliteStudyTransactionBoundary(sqlite); }

  execute(command: StudyCommand, mutate: (context: StudyTransactionContext) => CommandMutation): { event: PublicStudyEvent; duplicate: boolean } {
    const existing = this.sqlite.prepare("SELECT * FROM domain_events WHERE command_id = ?").get(command.commandId) as EventRow | undefined;
    if (existing) return { event: rowToEvent(existing), duplicate: true };

    const applied = this.versions.applyAtVersion(command.studyId, command.expectedStudyVersion, command.commandId, (context) => {
      const mutation = mutate(context);
      const event = publicStudyEventSchema.parse({
        ...mutation.event,
        eventId: Math.max(1, mutation.event.eventId),
        studyId: command.studyId,
        studyVersion: context.nextVersion
      });
      const inserted = this.sqlite.prepare(
        "INSERT INTO domain_events (study_id, study_version, command_id, kind, private_payload_json, public_payload_json, occurred_at) VALUES (?, ?, ?, ?, '{}', ?, ?)"
      ).run(command.studyId, context.nextVersion, command.commandId, event.kind, JSON.stringify(event.payload), event.occurredAt);
      const persistedEvent = publicStudyEventSchema.parse({ ...event, eventId: Number(inserted.lastInsertRowid) });
      this.sqlite.prepare(
        "INSERT OR IGNORE INTO public_stream_events (study_id, study_version, kind, public_payload_json, domain_event_id, occurred_at) VALUES (?, ?, 'domain', ?, ?, ?)"
      ).run(command.studyId, context.nextVersion, JSON.stringify(persistedEvent), Number(inserted.lastInsertRowid), event.occurredAt);
      if (mutation.outbox) {
        this.sqlite.prepare("INSERT INTO outbox (id, study_id, study_version, operation_key, job_kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(mutation.outbox.id, command.studyId, context.nextVersion, mutation.outbox.operationKey, mutation.outbox.jobKind, JSON.stringify(mutation.outbox.payload), mutation.outbox.createdAt);
      }
      return persistedEvent;
    });
    return { event: applied.value, duplicate: false };
  }
}

type EventRow = { event_id: number; study_id: string; study_version: number; kind: PublicStudyEvent["kind"]; public_payload_json: string; occurred_at: string };

function rowToEvent(row: EventRow): PublicStudyEvent {
  return publicStudyEventSchema.parse({
    eventId: row.event_id,
    studyId: row.study_id,
    studyVersion: row.study_version,
    kind: row.kind,
    payload: JSON.parse(row.public_payload_json),
    occurredAt: row.occurred_at
  });
}
