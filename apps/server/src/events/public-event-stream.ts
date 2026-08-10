import type Database from "better-sqlite3";
import {
  publicProviderJobSchema,
  publicStreamEventSchema,
  publicSyncSnapshotSchema,
  publicStudyEventSchema,
  type PublicStreamEvent,
  type PublicSyncSnapshot
} from "@atlas/contracts";

export type PublicReplayResult =
  | { kind: "events"; events: PublicStreamEvent[]; latestEventId: number }
  | { kind: "snapshot"; snapshot: PublicSyncSnapshot; latestEventId: number };

export class PublicEventStreamStore {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly snapshotProvider: (studyId: string) => PublicSyncSnapshot,
    private readonly replayWindow = 200
  ) {}

  latestEventId(studyId: string): number {
    return Number((this.sqlite.prepare("SELECT COALESCE(MAX(event_id), 0) AS event_id FROM public_stream_events WHERE study_id = ?").get(studyId) as { event_id: number }).event_id);
  }

  replay(studyId: string, afterEventId: number): PublicReplayResult {
    const latestEventId = this.latestEventId(studyId);
    if (latestEventId === 0 || afterEventId >= latestEventId) return { kind: "events", events: [], latestEventId };
    const firstRetained = (this.sqlite.prepare("SELECT event_id FROM public_stream_events WHERE study_id = ? ORDER BY event_id DESC LIMIT 1 OFFSET ?")
      .get(studyId, this.replayWindow - 1) as { event_id: number } | undefined)?.event_id ?? 1;
    if (afterEventId < firstRetained - 1) return { kind: "snapshot", snapshot: this.snapshotProvider(studyId), latestEventId };
    const rows = this.sqlite.prepare("SELECT * FROM public_stream_events WHERE study_id = ? AND event_id > ? ORDER BY event_id LIMIT ?")
      .all(studyId, afterEventId, this.replayWindow) as PublicStreamRow[];
    return { kind: "events", events: rows.map(rowToPublicEvent), latestEventId };
  }

  toSse(result: PublicReplayResult): string {
    if (result.kind === "snapshot") return `id: ${result.latestEventId}\nevent: snapshot\ndata: ${JSON.stringify(result.snapshot)}\n\n`;
    return result.events.map((event) => `id: ${event.id}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  }
}

type PublicStreamRow = {
  event_id: number;
  study_id: string;
  study_version: number;
  kind: "domain" | "provider_job";
  public_payload_json: string;
  occurred_at: string;
};

function rowToPublicEvent(row: PublicStreamRow): PublicStreamEvent {
  const payload = JSON.parse(row.public_payload_json) as unknown;
  return row.kind === "domain"
    ? publicStreamEventSchema.parse({ id: row.event_id, kind: "domain", studyId: row.study_id, studyVersion: row.study_version, occurredAt: row.occurred_at, event: publicStudyEventSchema.parse(payload) })
    : publicStreamEventSchema.parse({ id: row.event_id, kind: "provider_job", studyId: row.study_id, studyVersion: row.study_version, occurredAt: row.occurred_at, job: publicProviderJobSchema.parse(payload) });
}

export function parsePublicSyncSnapshot(input: unknown): PublicSyncSnapshot {
  return publicSyncSnapshotSchema.parse(input);
}
