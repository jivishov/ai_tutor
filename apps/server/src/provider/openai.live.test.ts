import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { diagnosticProbeSchema, intakeAnalysisSchema, objectiveContractSchema, simulationSpecSchema } from "@atlas/contracts";
import { validateSimulationSpec } from "@atlas/interactive-runtime";
import { catalogRevision, defaultModelConfiguration } from "@atlas/model-catalog";
import { AttachmentCleanupService } from "../attachments/cleanup-service.js";
import { RemoteCleanupDebtStore } from "../attachments/cleanup-debt-store.js";
import { AttachmentService } from "../attachments/attachment-service.js";
import { createDatabase } from "../db.js";
import { DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { NodePrivateFileSystem } from "../infrastructure/node-file-system.js";
import { ProcessKeyVault } from "../security/key-vault.js";
import { preflightInstructionEpisode } from "../instruction/instruction-preflight.js";
import { differentExampleProposalSchema, instructionEpisodeProposalSchema, remediationProposalSchema, sourceSolutionProposalSchema } from "../instruction/private-contracts.js";
import { criterionEvaluationProposalSchema, privateAssessmentItemBatchSchema, type PrivateAssessmentCriterion } from "../assessment/private-contracts.js";
import { resourceSearchProviderOutputSchema, resourceSynthesisProviderOutputSchema } from "../resources/private-contracts.js";
import { LiveOpenAIGateway } from "./openai-gateway.js";

const enabled = process.env.ATLAS_LIVE_OPENAI === "1" && Boolean(process.env.OPENAI_API_KEY);
const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe.runIf(enabled)("opt-in live OpenAI smoke", () => {
  it("runs text and screenshot journeys through every registered live learning operation without recording learner content", async () => {
    const { sqlite, db } = createDatabase();
    migrate(db, { migrationsFolder });
    const clock = new FakeClock();
    const studyId = randomUUID();
    sqlite.prepare("INSERT INTO studies (id, version, lifecycle, episode_phase, created_at, updated_at) VALUES (?, 0, 'active', 'drafting', ?, ?)").run(studyId, clock.now().toISOString(), clock.now().toISOString());
    const files = new NodePrivateFileSystem();
    const ids = new DeterministicIdGenerator();
    const vault = new ProcessKeyVault();
    const gateway = new LiveOpenAIGateway(sqlite, files, vault, new RemoteCleanupDebtStore(sqlite, ids, clock));
    const configuration = { provider: "openai" as const, ...defaultModelConfiguration, catalogRevision };

    const textRevisionId = randomUUID();
    const textResult = await gateway.dispatch({
      operationKey: `live-text:${textRevisionId}`,
      operationKind: "intake_analysis",
      studyId,
      effectiveConfig: configuration,
      payload: { sourceRevisionId: textRevisionId, sourceKind: "text", text: "A cart changes speed from 2 m/s to 8 m/s in 3 s. Find its acceleration.", sourceAttempt: null, crop: null, attachmentId: null }
    }, new AbortController().signal);
    expect(textResult.output).toMatchObject({ sourceRevisionId: textRevisionId, supported: true });
    await runLiveLearningOperations(gateway, studyId, configuration, textResult.output, "text");

    const directory = await mkdtemp(join(tmpdir(), "atlas-live-"));
    const attachments = new AttachmentService(sqlite, files, ids, clock, directory);
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"><rect width="100%" height="100%" fill="white"/><text x="40" y="150" font-size="34" fill="black">If 3x + 5 = 20, find x and justify each step.</text></svg>`);
    const screenshot = await attachments.stageQuestionScreenshot(studyId, await sharp(svg).png().toBuffer());
    const imageRevisionId = randomUUID();
    const imageResult = await gateway.dispatch({
      operationKey: `live-image:${imageRevisionId}`,
      operationKind: "intake_analysis",
      studyId,
      effectiveConfig: configuration,
      payload: { sourceRevisionId: imageRevisionId, sourceKind: "screenshot", text: null, sourceAttempt: null, crop: { top: 0, right: 0, bottom: 0, left: 0 }, attachmentId: screenshot.id }
    }, new AbortController().signal);
    expect(imageResult.output).toMatchObject({ sourceRevisionId: imageRevisionId, supported: true });
    await runLiveLearningOperations(gateway, studyId, configuration, imageResult.output, "screenshot");

    await new AttachmentCleanupService(sqlite, files, gateway, ids, clock).remove(screenshot.id);
    sqlite.close();
  });
});

async function runLiveLearningOperations(
  gateway: LiveOpenAIGateway,
  studyId: string,
  configuration: { provider: "openai"; model: string; effort: typeof defaultModelConfiguration.effort; mode: typeof defaultModelConfiguration.mode; catalogRevision: string },
  rawAnalysis: unknown,
  origin: "text" | "screenshot"
): Promise<void> {
  const analysis = intakeAnalysisSchema.parse(rawAnalysis);
  const question = analysis.questionCandidates[0]!.question;
  const objectiveId = randomUUID();
  const draft = objectiveContractSchema.parse({
    id: objectiveId,
    studentFriendlyGoal: analysis.targetCapability,
    discipline: analysis.discipline,
    courseLevel: analysis.estimatedCourseLevel,
    knowledgeType: "quantitative_procedural",
    sourceQuestionAlignment: question,
    role: "target",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "relationship", claim: "Apply the governing relationship", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"],
    constructRelevantScoringCriteria: [{ id: "relationship-use", learnerFacingDescription: "Apply the governing relationship and justify the result.", facetIds: ["relationship"] }],
    boundaryCases: ["Check units, signs, and limiting conditions."],
    commonErrorHypotheses: [],
    confidenceBasis: `Learner confirmed the ${origin} question for this opt-in live test.`,
    learnerConfirmedAt: "2026-07-15T00:00:00.000Z"
  });
  const objective = objectiveContractSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:objective`, operationKind: "objective_proposal", studyId, effectiveConfig: configuration, payload: { studyId, sourceRevisionId: analysis.sourceRevisionId, confirmedQuestion: question, learnerGoal: "I want to understand and justify the governing relationship.", draftObjective: draft } }, new AbortController().signal)).output);

  const probeId = randomUUID();
  const probe = diagnosticProbeSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:diagnostic`, operationKind: "diagnostic_probe", studyId, effectiveConfig: configuration, payload: { studyId, objective, priorResponses: [], proposedProbeId: probeId, sequence: 1 } }, new AbortController().signal)).output);
  expect(probe).toMatchObject({ id: probeId, sequence: 1, learnerStatusClaim: undefined });

  const episode = instructionEpisodeProposalSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:instruction`, operationKind: "instruction_episode", studyId, effectiveConfig: configuration, payload: { studyId, objective, route: "quantitative_procedural", sourceQuestion: question, diagnosticSummary: "The diagnostic calls for target instruction with bounded fading." } }, new AbortController().signal)).output);
  expect(preflightInstructionEpisode({ proposal: episode, objective, sourceQuestion: question, expectedRoute: "quantitative_procedural" })).toEqual({ valid: true, issues: [] });
  const practice = episode.steps.find((step) => step.task && !step.task.sourceQuestion)!;
  const simulation = simulationSpecSchema.parse((await gateway.dispatch({
    operationKey: `live:${origin}:simulation`,
    operationKind: "simulation_spec_generation",
    studyId,
    effectiveConfig: configuration,
    payload: {
      studyId,
      planId: randomUUID(),
      ownerStepId: randomUUID(),
      objective,
      route: "quantitative_procedural",
      stepKind: practice.kind,
      visibleStepTitle: practice.title,
      visibleStepPurpose: practice.purpose,
      visibleTaskPrompt: practice.task!.prompt
    }
  }, new AbortController().signal)).output);
  expect(validateSimulationSpec(simulation)).toMatchObject({ valid: true });
  const feedback = (await gateway.dispatch({ operationKey: `live:${origin}:practice`, operationKind: "guided_practice", studyId, effectiveConfig: configuration, payload: { studyId, objectiveId: objective.id, taskId: randomUUID(), prompt: practice.task!.prompt, response: "I would identify the governing relationship, substitute the known quantities, preserve units, and check the result.", assistanceLevel: "independent", attemptCount: 0, solutionExposed: false } }, new AbortController().signal)).output as { learnerStatusClaim?: unknown };
  expect(feedback.learnerStatusClaim).toBeNull();

  const worked = episode.steps.find((step) => step.kind === "worked_example")!;
  expect(differentExampleProposalSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:different`, operationKind: "different_example", studyId, effectiveConfig: configuration, payload: { studyId, planId: randomUUID(), objective, parentStepId: randomUUID(), parentTitle: worked.title, parentContent: worked.content, priorExampleTitles: [], sourceQuestion: question } }, new AbortController().signal)).output).privateSecret.expectedTerms.length).toBeGreaterThan(0);
  expect(sourceSolutionProposalSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:source-help`, operationKind: "source_solution", studyId, effectiveConfig: configuration, payload: { studyId, planId: randomUUID(), objective, taskId: randomUUID(), sourceQuestion: question, explicitlyRequested: true } }, new AbortController().signal)).output).boundaryChecks.length).toBeGreaterThan(0);

  const batch = privateAssessmentItemBatchSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:assessment`, operationKind: "assessment_item_generation", studyId, effectiveConfig: configuration, payload: { studyId, objective, sourceQuestion: question, unresolvedFacetIds: ["relationship"], itemFacetSchedule: ["relationship", "relationship", "relationship"], roundNumber: 1, requiredItemCount: 3, priorItems: [] } }, new AbortController().signal)).output);
  const item = batch.items[0]!;
  const criteria: PrivateAssessmentCriterion[] = item.answerKey.kind === "constructed" ? item.answerKey.criteria : [{ id: "live-observable", description: "The response states and applies the governing relationship.", facetIds: item.facetIds, expectedTerms: ["relationship"], minimumLength: 8 }];
  const evaluation = criterionEvaluationProposalSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:evaluation`, operationKind: "criterion_evaluation", studyId, effectiveConfig: configuration, payload: { studyId, itemId: randomUUID(), revisionNumber: 1, prompt: item.prompt, response: "I apply the governing relationship, preserve the units, and check the result against the stated conditions.", criteria } }, new AbortController().signal)).output);
  expect(evaluation.judgments).toHaveLength(criteria.length);
  expect(remediationProposalSchema.parse((await gateway.dispatch({ operationKey: `live:${origin}:remediation`, operationKind: "remediation_generation", studyId, effectiveConfig: configuration, payload: { studyId, assessmentId: randomUUID(), objective, unresolvedFacetIds: ["relationship"], priorContextFamilies: batch.items.map((candidate) => candidate.contextFamily), sourceQuestion: question } }, new AbortController().signal)).output).task.sourceQuestion).toBe(false);

  if (origin === "text") {
    const search = resourceSearchProviderOutputSchema.parse((await gateway.dispatch({
      operationKey: "live:text:resource-search",
      operationKind: "resource_search",
      studyId,
      effectiveConfig: configuration,
      payload: {
        discipline: objective.discipline,
        courseLevel: objective.courseLevel,
        normalizedTopic: "acceleration from a change in velocity over time",
        confirmedObjective: objective.studentFriendlyGoal
      }
    }, new AbortController().signal)).output);
    expect(search.candidates.length).toBeGreaterThan(0);
    const candidates = search.candidates.slice(0, 3).map((candidate, index) => ({
      citationId: `cite_${String(index + 1).padStart(32, "0")}`,
      title: candidate.title,
      sourceLabel: candidate.sourceLabel,
      kind: candidate.kind,
      description: candidate.description
    }));
    const synthesis = resourceSynthesisProviderOutputSchema.parse((await gateway.dispatch({
      operationKey: "live:text:resource-synthesis",
      operationKind: "resource_synthesis",
      studyId,
      effectiveConfig: configuration,
      payload: { objective: objective.studentFriendlyGoal, candidates }
    }, new AbortController().signal)).output);
    const allowedCitationIds = new Set(candidates.map((candidate) => candidate.citationId));
    expect([synthesis.recommendationCitationId, ...synthesis.alternativeCitationIds].filter(Boolean).every((citationId) => allowedCitationIds.has(citationId!))).toBe(true);
  }
}
