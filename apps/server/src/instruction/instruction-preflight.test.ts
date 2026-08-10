import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { InstructionRoute, ObjectiveContract } from "@atlas/contracts";
import { buildInstructionFixture } from "./instruction-fixtures.js";
import { canonicalizeInstructionEpisode, requiredInstructionStepOrder } from "./instruction-policy.js";
import { preflightDifferentExample, preflightInstructionEpisode, preflightSourceSolution } from "./instruction-preflight.js";
import { differentExampleProposalSchema, instructionEpisodeProposalSchema, sourceSolutionProposalSchema, type InstructionEpisodeProposal } from "./private-contracts.js";

describe("instruction generation preflight", () => {
  it.each(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural", "advanced_transfer"] as const)("accepts the canonical %s construct order", (route) => {
    const objective = objectiveFor(route);
    const sourceQuestion = "Explain the confirmed source relationship without changing its quantities.";
    const proposal = instructionEpisodeProposalSchema.parse({ schemaVersion: "instruction-episode.v2", title: "Construct route", routeBasis: "Confirmed objective and diagnostic route.", steps: buildInstructionFixture({ route, objective, confirmedQuestion: sourceQuestion }) });
    expect(preflightInstructionEpisode({ proposal, objective, sourceQuestion, expectedRoute: route })).toEqual({ valid: true, issues: [] });
  });

  it("rejects a reordered live episode before canonical state can be committed", () => {
    const route = "conceptual_causal" as const;
    const objective = objectiveFor(route);
    const sourceQuestion = "Explain the source mechanism.";
    const steps = buildInstructionFixture({ route, objective, confirmedQuestion: sourceQuestion });
    [steps[1], steps[3]] = [steps[3]!, steps[1]!];
    const proposal = instructionEpisodeProposalSchema.parse({ schemaVersion: "instruction-episode.v2", title: "Reordered route", routeBasis: "Invalid test route.", steps });
    expect(preflightInstructionEpisode({ proposal, objective, sourceQuestion, expectedRoute: route }).issues).toContain("construct_order_invalid:conceptual_causal");
  });

  it("binds the final transfer task to the canonical source question without mutating the provider receipt", () => {
    const objective = objectiveFor("quantitative_procedural");
    const sourceQuestion = "Calculate the requested value and justify the relationship used.";
    const raw = instructionEpisodeProposalSchema.parse({ schemaVersion: "instruction-episode.v2", title: "Provider route", routeBasis: "Confirmed route.", steps: buildInstructionFixture({ route: "quantitative_procedural", objective, confirmedQuestion: sourceQuestion }) });
    const finalTask = raw.steps.at(-1)!.task!;
    finalTask.prompt = `${sourceQuestion} Show every step.`;
    finalTask.taskModel = "constructed_response";
    finalTask.sourceQuestion = false;
    finalTask.solutionAvailable = false;

    const canonical = canonicalizeInstructionEpisode({ proposal: raw, sourceQuestion });

    expect(raw.steps.at(-1)!.task).toMatchObject({ prompt: `${sourceQuestion} Show every step.`, taskModel: "constructed_response", sourceQuestion: false, solutionAvailable: false });
    expect(canonical.steps.at(-1)!.task).toEqual({ prompt: sourceQuestion, inputMode: "math_text", taskModel: "transfer", sourceQuestion: true, solutionAvailable: true, solutionRevealed: false });
    expect(preflightInstructionEpisode({ proposal: canonical, objective, sourceQuestion, expectedRoute: "quantitative_procedural" })).toEqual({ valid: true, issues: [] });
  });

  it("accepts an explicitly dimensionless quantitative chemistry route", () => {
    const objective = { ...objectiveFor("quantitative_procedural"), discipline: "chemistry" as const };
    const sourceQuestion = "Determine the relative atomic abundance.";
    const proposal = quantityContextProposal(objective, sourceQuestion, "Percentage abundance is a fractional, dimensionless proportion.");
    expect(preflightInstructionEpisode({ proposal, objective, sourceQuestion, expectedRoute: "quantitative_procedural" })).toEqual({ valid: true, issues: [] });
  });

  it("rejects quantitative science instruction that supplies neither dimensions nor a dimensionless interpretation", () => {
    const objective = { ...objectiveFor("quantitative_procedural"), discipline: "chemistry" as const };
    const sourceQuestion = "Determine the relative atomic abundance.";
    const proposal = quantityContextProposal(objective, sourceQuestion, "Apply the relationship carefully.");
    proposal.steps.find((step) => step.privateSecret)!.privateSecret!.expectedTerms = ["unit"];
    expect(preflightInstructionEpisode({ proposal, objective, sourceQuestion, expectedRoute: "quantitative_procedural" }).issues).toContain("scientific_quantity_context_missing");
  });

  it("requires the final source transfer task and forbids an earlier source-marked task", () => {
    const objective = objectiveFor("quantitative_procedural");
    const sourceQuestion = "Calculate and justify the source result.";
    const valid = instructionEpisodeProposalSchema.parse({ schemaVersion: "instruction-episode.v2", title: "Construct route", routeBasis: "Confirmed route.", steps: buildInstructionFixture({ route: "quantitative_procedural", objective, confirmedQuestion: sourceQuestion }) });
    const missing = instructionEpisodeProposalSchema.parse({ ...valid, steps: valid.steps.map((step, index) => index === valid.steps.length - 1 ? { ...step, task: null, privateSecret: null } : step) });
    expect(preflightInstructionEpisode({ proposal: missing, objective, sourceQuestion, expectedRoute: "quantitative_procedural" }).issues).toContain("source_transfer_task_required");

    const early = structuredClone(valid);
    early.steps.find((step) => step.task && step.kind !== "transfer_destination")!.task!.sourceQuestion = true;
    expect(preflightInstructionEpisode({ proposal: early, objective, sourceQuestion, expectedRoute: "quantitative_procedural" }).issues).toContain("source_transfer_must_be_final_task");
  });

  it("centrally defines each construct route's required order", () => {
    expect(requiredInstructionStepOrder("quantitative_procedural")).toEqual(["orientation", "concept_model", "worked_example", "guided_completion", "faded_practice", "independent_practice", "self_explanation", "transfer_destination"]);
    expect(requiredInstructionStepOrder("advanced_transfer")).toEqual(["orientation", "independent_practice", "self_explanation", "transfer_destination"]);
  });

  it("rejects duplicate examples and non-explicit source solutions", () => {
    const different = differentExampleProposalSchema.parse({ schemaVersion: "different-example.v1", title: "Prior example", purpose: "Use a fresh surface.", content: [{ kind: "paragraph", text: "The same prior content appears here." }], privateSecret: { expectedTerms: ["term"], minimumLength: 4, constructCriteria: ["criterion"] } });
    expect(preflightDifferentExample({ proposal: different, sourceQuestion: "A distinct source question.", priorTitles: ["Prior example"], priorContent: [] }).issues).toContain("duplicate_example_title");
    const solution = sourceSolutionProposalSchema.parse({ schemaVersion: "source-solution.v1", solution: "A bounded solution.", assumptions: ["The stated model applies."], boundaryChecks: ["Check the result in the source relationship."], unitsCheck: "Units remain consistent." });
    expect(preflightSourceSolution({ proposal: solution, explicitlyRequested: false }).issues).toContain("explicit_request_required");
  });
});

function quantityContextProposal(objective: ObjectiveContract, sourceQuestion: string, context: string): InstructionEpisodeProposal {
  const proposal = instructionEpisodeProposalSchema.parse({ schemaVersion: "instruction-episode.v2", title: "Quantitative route", routeBasis: "Confirmed route.", steps: buildInstructionFixture({ route: "quantitative_procedural", objective, confirmedQuestion: sourceQuestion }) });
  return instructionEpisodeProposalSchema.parse({
    ...proposal,
    steps: proposal.steps.map((step, index) => index === proposal.steps.length - 1 ? step : {
      ...step,
      title: "Develop the relationship",
      purpose: "Connect the stated values through the relationship.",
      whyNext: "The next activity reduces support.",
      content: [{ kind: "paragraph", text: index === 0 ? context : "Use the relationship and explain the reasoning." }],
      task: step.task ? { ...step.task, prompt: "Apply the relationship and explain the reasoning." } : null,
      privateSecret: step.privateSecret ? { expectedTerms: ["reason"], minimumLength: 12, constructCriteria: ["The response explains the relationship."] } : null
    })
  });
}

function objectiveFor(route: InstructionRoute): ObjectiveContract {
  const discipline = route === "data_inquiry" ? "biology" : route === "spatial_structural" ? "biology" : route === "quantitative_procedural" ? "physics" : "mathematics";
  const knowledgeType = route === "advanced_transfer" ? "quantitative_procedural" : route;
  return {
    id: randomUUID(), studentFriendlyGoal: "Apply and explain the confirmed construct.", discipline, courseLevel: "introductory", knowledgeType,
    sourceQuestionAlignment: "source", role: "target", requiredStatus: "required", prerequisites: [], requiredEvidenceFacets: [{ id: "facet", claim: "claim", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["constructed_response", "transfer"], constructRelevantScoringCriteria: [{ id: "criterion", learnerFacingDescription: "Apply and explain.", facetIds: ["facet"] }], boundaryCases: [], commonErrorHypotheses: [], confidenceBasis: "confirmed", learnerConfirmedAt: "2026-07-15T00:00:00.000Z"
  };
}
