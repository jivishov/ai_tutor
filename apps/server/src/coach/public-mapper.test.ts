import { describe, expect, it } from "vitest";
import { coachExposureSchema } from "@atlas/contracts";
import { coachProviderOutputSchema, privateCoachContextSchema } from "./private-contracts.js";
import { toPublicCoachExchange, type PrivateCoachExchangeRow } from "./public-mapper.js";

describe("coach private/public boundary", () => {
  it("maps only the versioned public allowlist", () => {
    const row: PrivateCoachExchangeRow & { private_context_json: string; provider_output_json: string } = {
      id: "00000000-0000-4000-8000-000000000701",
      study_id: "00000000-0000-4000-8000-000000000702",
      objective_id: "00000000-0000-4000-8000-000000000703",
      owner_entity_id: "00000000-0000-4000-8000-000000000704",
      visible_node_id: "instruction:00000000-0000-4000-8000-000000000704",
      owner_kind: "instruction_step",
      task_id: "00000000-0000-4000-8000-000000000704",
      task_version: 2,
      source_study_version: 11,
      provider_job_id: "00000000-0000-4000-8000-000000000705",
      schema_version: "coach-exchange.v1",
      exchange_version: 1,
      learner_question: "Why is this transformation allowed?",
      focused_answer: "Apply the same reversible operation to the complete relationship.",
      assistance_level: "strategy_hint",
      strategy_exposed: 1,
      worked_step_exposed: 0,
      solution_exposed: 0,
      suggested_next_action: "fresh_task",
      created_at: "2026-07-15T12:00:00.000Z",
      private_context_json: "PRIVATE_CONTEXT_CANARY",
      provider_output_json: "PRIVATE_REASONING_CANARY"
    };
    const mapped = toPublicCoachExchange(row);
    expect(Object.keys(mapped).sort()).toEqual(["assistanceLevel", "createdAt", "evidenceEligible", "exchangeVersion", "exposure", "focusedAnswer", "id", "learnerQuestion", "objectiveId", "owner", "providerJobId", "schemaVersion", "sourceStudyVersion", "studyId", "suggestedNextAction"].sort());
    expect(JSON.stringify(mapped)).not.toMatch(/PRIVATE_CONTEXT_CANARY|PRIVATE_REASONING_CANARY|private_context|provider_output/i);
  });

  it("keeps context and output strict and requires hierarchical exposure", () => {
    expect(coachExposureSchema.safeParse({ strategyExposed: false, workedStepExposed: true, solutionExposed: false }).success).toBe(false);
    expect(coachExposureSchema.safeParse({ strategyExposed: true, workedStepExposed: true, solutionExposed: true }).success).toBe(true);
    const context = {
      objective: { id: "00000000-0000-4000-8000-000000000711", learnerFacingGoal: "Explain reversible operations.", discipline: "mathematics", courseLevel: "Algebra I", knowledgeType: "quantitative_procedural" },
      node: { owner: { visibleNodeId: "instruction:00000000-0000-4000-8000-000000000712", canonicalEntityId: "00000000-0000-4000-8000-000000000712", kind: "instruction_step", taskId: null, taskVersion: null }, title: "Equivalent transformations", purpose: "Connect one operation to equality.", alreadyVisibleContent: ["Apply one operation to both sides."], currentSubmittedResponse: null },
      learnerQuestion: "Why does this preserve equality?",
      assistanceHistory: { maximumLevel: "independent", exposure: { strategyExposed: false, workedStepExposed: false, solutionExposed: false } }
    };
    expect(privateCoachContextSchema.safeParse(context).success).toBe(true);
    expect(privateCoachContextSchema.safeParse({ ...context, futureTask: "FUTURE_CANARY" }).success).toBe(false);
    expect(coachProviderOutputSchema.safeParse({ focusedAnswer: "Use a reversible operation.", assistanceLevel: "worked_step", exposure: { strategyExposed: true, workedStepExposed: true, solutionExposed: false }, suggestedNextAction: "continue" }).success).toBe(false);
  });
});
