import { describe, expect, it } from "vitest";
import { criterionEvaluationProposalSchema } from "./private-contracts.js";

describe("criterion evaluation boundary", () => {
  it("accepts criterion judgments but rejects any model-authored objective state", () => {
    const proposal = {
      judgments: [{ criterionId: "criterion", judgment: "supported", learnerFacingFeedback: "The relationship is explicit." }],
      preserved: "The governing relationship is present.",
      exactMismatch: null,
      smallestUsefulCue: "Connect the operation to the invariant.",
      revisionInvitation: "Revise once or continue to a fresh task."
    };
    expect(criterionEvaluationProposalSchema.parse(proposal)).toEqual(proposal);
    expect(criterionEvaluationProposalSchema.safeParse({ ...proposal, objectiveState: "demonstrated_now" }).success).toBe(false);
  });
});

