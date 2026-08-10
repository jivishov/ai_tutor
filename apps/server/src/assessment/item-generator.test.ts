import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { objectiveContractSchema, type ObjectiveContract } from "@atlas/contracts";
import { createDatabase } from "../db.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { FixtureBackedOpenAIGateway } from "../intake/fixture-provider.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { ConfiguredAssessmentItemGenerator } from "./item-generator.js";

describe("construct-specific assessment item pools", () => {
  it.each(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural"] satisfies ObjectiveContract["knowledgeType"][])("keeps four bounded rounds fresh and preflighted for %s", async (knowledgeType) => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder: resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle") });
    const ids = new DeterministicIdGenerator();
    const clock = new FakeClock();
    const studyId = randomUUID();
    sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)").run(studyId, clock.now().toISOString(), clock.now().toISOString());
    const objective = objectiveFixture(knowledgeType);
    const gateway = new FixtureBackedOpenAIGateway();
    const generator = new ConfiguredAssessmentItemGenerator(new ProcessModelConfigurationStore(), createTestProviderCoordinator(sqlite, gateway, { ids, clock }));
    const priorItems: Array<{ contextFamily: string; prompt: string }> = [];
    for (let roundNumber = 1; roundNumber <= 4; roundNumber += 1) {
      const batch = await generator.generateBatch({
        studyId,
        sourceVersion: 0,
        objective,
        sourceQuestion: objective.sourceQuestionAlignment,
        unresolvedFacetIds: [objective.requiredEvidenceFacets[0]!.id],
        roundNumber,
        count: 5,
        priorItems
      }, new AbortController().signal);
      expect(batch.items).toHaveLength(5);
      expect(batch.items.every((item) => item.preflight.valid)).toBe(true);
      priorItems.push(...batch.items.slice(0, 3).map(({ candidate }) => ({ contextFamily: candidate.contextFamily, prompt: candidate.prompt })));
    }
    expect(new Set(priorItems.map((item) => item.contextFamily)).size).toBe(priorItems.length);
    sqlite.close();
  });
});

function objectiveFixture(knowledgeType: ObjectiveContract["knowledgeType"]): ObjectiveContract {
  const id = randomUUID();
  const facetId = `${id}:facet`;
  return objectiveContractSchema.parse({
    id,
    studentFriendlyGoal: "Learner can apply and justify the target relationship in a fresh context.",
    discipline: knowledgeType === "conceptual_causal" ? "biology" : knowledgeType === "data_inquiry" ? "chemistry" : "mathematics",
    courseLevel: "high school",
    knowledgeType,
    sourceQuestionAlignment: "Explain and apply the target relationship in the supplied source question.",
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: facetId, claim: "Apply and justify the target relationship.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["closed_response", "constructed_response", "self_explanation", "transfer", "discrimination", "investigation"],
    constructRelevantScoringCriteria: [{ id: `${id}:criterion`, learnerFacingDescription: "Make the target relationship and reason observable.", facetIds: [facetId] }],
    boundaryCases: [],
    commonErrorHypotheses: [],
    confidenceBasis: "Test fixture",
    learnerConfirmedAt: "2026-07-14T00:00:00.000Z"
  });
}
