import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import type { ObjectiveContract } from "@atlas/contracts";
import { buildServer } from "../app.js";
import { createDatabase } from "../db.js";
import type {
  OpenAIGateway,
  ProviderDispatchHooks,
  ProviderOperationRequest,
  ProviderOperationResult
} from "../infrastructure/ports.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("resource HTTP cancellation", () => {
  it("cancels coordinator work when the client disconnects after its request body was consumed", async () => {
    const database = createDatabase();
    migrate(database.db, { migrationsFolder });
    const gateway = new DisconnectWaitingGateway();
    const studyId = randomUUID();
    const sourceId = randomUUID();
    const objectiveId = randomUUID();
    const now = "2026-07-16T12:00:00.000Z";
    seedConfirmedObjective(database.sqlite, { studyId, sourceId, objectiveId, now });
    const app = await buildServer({
      serveWeb: false,
      blockWhenNotReady: false,
      dependencies: { sqlite: database.sqlite, gateway }
    });

    try {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const sessionResponse = await fetch(`${address}/api/session`);
      const session = await sessionResponse.json() as { csrfToken: string };
      const cookie = sessionResponse.headers.get("set-cookie")?.split(";", 1)[0];
      if (!cookie) throw new Error("Test session did not issue a cookie");

      const controller = new AbortController();
      const request = fetch(`${address}/api/studies/${studyId}/resources`, {
        method: "POST",
        headers: {
          cookie,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken
        },
        body: JSON.stringify({ commandId: randomUUID(), expectedStudyVersion: 0, objectiveId }),
        signal: controller.signal
      });
      await gateway.started;
      controller.abort();
      await expect(request).rejects.toMatchObject({ name: "AbortError" });

      await expect.poll(() => (
        database.sqlite.prepare("SELECT status FROM jobs WHERE study_id = ? AND operation_kind = 'resource_search'").get(studyId) as { status: string } | undefined
      )?.status, { timeout: 2_000 }).toBe("canceled");
      await expect.poll(() => (
        database.sqlite.prepare("SELECT status FROM resource_explorations WHERE study_id = ?").get(studyId) as { status: string } | undefined
      )?.status, { timeout: 2_000 }).toBe("canceled");
      expect(gateway.dispatchCount).toBe(1);
    } finally {
      await app.close();
      database.sqlite.close();
    }
  });
});

class DisconnectWaitingGateway implements OpenAIGateway {
  private start!: () => void;
  readonly started = new Promise<void>((resolveStarted) => { this.start = resolveStarted; });
  dispatchCount = 0;

  async dispatch(
    request: ProviderOperationRequest,
    signal: AbortSignal,
    hooks?: ProviderDispatchHooks
  ): Promise<ProviderOperationResult> {
    if (request.operationKind !== "resource_search") throw new Error(`Unexpected operation ${request.operationKind}`);
    this.dispatchCount += 1;
    hooks?.onInferenceBoundary?.();
    this.start();
    return new Promise<ProviderOperationResult>((_resolve, reject) => {
      const cancel = (): void => reject(new DOMException("Cancelled", "AbortError"));
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }

  async deleteFile(): Promise<"deleted"> { return "deleted"; }
}

function seedConfirmedObjective(
  sqlite: ReturnType<typeof createDatabase>["sqlite"],
  input: { studyId: string; sourceId: string; objectiveId: string; now: string }
): void {
  const objective: ObjectiveContract = {
    id: input.objectiveId,
    studentFriendlyGoal: "Learner can compare energy transfers in a bounded system.",
    discipline: "physics",
    courseLevel: "high school",
    knowledgeType: "conceptual_causal",
    sourceQuestionAlignment: "Confirmed local objective.",
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{
      id: "energy-accounting",
      claim: "Compare transfers within a named boundary.",
      minimumIndependentTasks: 2,
      requiresTransfer: true,
      requiresReasoning: true
    }],
    acceptableTaskModels: ["constructed_response"],
    constructRelevantScoringCriteria: [{
      id: "boundary",
      learnerFacingDescription: "Names the system boundary and transfer direction.",
      facetIds: ["energy-accounting"]
    }],
    boundaryCases: [],
    commonErrorHypotheses: [],
    confidenceBasis: "Learner-confirmed target.",
    learnerConfirmedAt: input.now
  };
  sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, learner_goal, confirmed_question, created_at, updated_at) VALUES (?, 0, 'active', 'teaching', ?, ?, ?, ?)")
    .run(input.studyId, objective.studentFriendlyGoal, "Compare energy transfers.", input.now, input.now);
  sqlite.prepare("INSERT INTO source_revisions (id, study_id, revision_number, source_kind, source_text, question_candidates_json, selected_question, learner_goal, analysis_status, confirmed_at, created_at) VALUES (?, ?, 1, 'text', ?, '[]', ?, ?, 'ready', ?, ?)")
    .run(input.sourceId, input.studyId, "Compare energy transfers.", "Compare energy transfers.", objective.studentFriendlyGoal, input.now, input.now);
  sqlite.prepare("INSERT INTO objectives (id, study_id, source_revision_id, contract_json, role, required_status, evidence_state, retention_stage, created_at, updated_at) VALUES (?, ?, ?, ?, 'target', 'required', 'learning', 'not_scheduled', ?, ?)")
    .run(input.objectiveId, input.studyId, input.sourceId, JSON.stringify(objective), input.now, input.now);
}
