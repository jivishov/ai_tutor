import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ObjectiveContract } from "@atlas/contracts";
import { preflightInstructionEpisode } from "../instruction/instruction-preflight.js";
import { instructionEpisodeProposalSchema } from "../instruction/private-contracts.js";
import { buildIntakeFixture, FixtureBackedOpenAIGateway } from "./fixture-provider.js";

describe("fixture-backed intake analysis", () => {
  it.each([
    ["clean image", "clean_image", true],
    ["rotated image", "rotated_image", true],
    ["cropped image", "cropped_image", true],
    ["multiple questions", "multiple_questions", true],
    ["ambiguous", "ambiguous", true],
    ["flawed", "flawed", true],
    ["unsupported", "unsupported", false]
  ] as const)("produces a strict %s fixture", (_label, fixtureVariant, supported) => {
    const analysis = buildIntakeFixture({ sourceRevisionId: randomUUID(), sourceKind: "screenshot", text: null, sourceAttempt: null, crop: null, fixtureVariant });
    expect(analysis.supported).toBe(supported);
    expect(analysis.questionCandidates.length).toBeLessThanOrEqual(5);
    expect(analysis.prerequisiteCandidates.length).toBeLessThanOrEqual(2);
    expect(analysis.adjacentOptional.length).toBeLessThanOrEqual(1);
    if (fixtureVariant === "multiple_questions") expect(analysis.questionCandidates).toHaveLength(2);
    if (fixtureVariant === "ambiguous" || fixtureVariant === "flawed") expect(analysis.ambiguity.requiresClarification).toBe(true);
  });

  it("uses a scorable advanced source attempt as routing evidence without making a status claim", () => {
    const analysis = buildIntakeFixture({ sourceRevisionId: randomUUID(), sourceKind: "text", text: "Explain the force relationship.", sourceAttempt: "[advanced] I checked units and boundary cases before reaching a conclusion.", crop: null });
    expect(analysis.sourceAttemptAssessment).toMatchObject({ independentlyScorable: true, routingSignal: "advanced" });
    expect(JSON.stringify(analysis)).not.toMatch(/mastered|learning style|100%/i);
  });

  it.each([
    ["mathematics", "Solve 2x + 5 = 17 and justify each operation.", /equality|equation/i],
    ["physics", "A 4 kg cart has 12 N net force. Find acceleration.", /newton|m\/s|direction/i],
    ["chemistry", "Use a balanced equation to determine product amount.", /mol|mole|balanced/i],
    ["biology", "Compare two observed population change rates.", /cell|population|sampling/i]
  ] as const)("dispatches a deterministic, preflighted %s provider-fake golden route", async (discipline, sourceQuestion, expectedContent) => {
    const gateway = new FixtureBackedOpenAIGateway();
    const objective = quantitativeObjective(discipline, sourceQuestion);
    const result = await gateway.dispatch({
      operationKey: `golden:${discipline}`,
      operationKind: "instruction_episode",
      studyId: randomUUID(),
      effectiveConfig: { provider: "fixture", model: "fixture-v1", effort: "none", mode: "standard", catalogRevision: "fixture-v1" },
      payload: { route: "quantitative_procedural", objective, sourceQuestion, diagnosticSummary: "Construct-specific golden route." }
    }, new AbortController().signal);
    const proposal = instructionEpisodeProposalSchema.parse(result.output);
    expect(preflightInstructionEpisode({ proposal, objective, sourceQuestion, expectedRoute: "quantitative_procedural" })).toEqual({ valid: true, issues: [] });
    expect(JSON.stringify(proposal)).toMatch(expectedContent);
    expect(proposal.steps.at(-1)?.task?.prompt).toBe(sourceQuestion);
  });
});

function quantitativeObjective(discipline: ObjectiveContract["discipline"], sourceQuestion: string): ObjectiveContract {
  return {
    id: randomUUID(), studentFriendlyGoal: "Apply and explain the confirmed relationship.", discipline, courseLevel: "introductory", knowledgeType: "quantitative_procedural",
    sourceQuestionAlignment: sourceQuestion, role: "target", requiredStatus: "required", prerequisites: [], requiredEvidenceFacets: [{ id: "facet", claim: "claim", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"], constructRelevantScoringCriteria: [{ id: "criterion", learnerFacingDescription: "Apply and explain.", facetIds: ["facet"] }], boundaryCases: [], commonErrorHypotheses: [], confidenceBasis: "confirmed", learnerConfirmedAt: "2026-07-15T00:00:00.000Z"
  };
}
