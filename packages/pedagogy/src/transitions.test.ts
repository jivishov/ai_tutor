import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DomainRuleError, transitionEpisodePhase, transitionObjectiveEvidence, transitionRetentionStage, transitionStudyLifecycle } from "./transitions.js";

describe("orthogonal state transitions", () => {
  it("rejects deleted study resurrection", () => {
    fc.assert(fc.property(fc.constantFrom("active", "resetting" as const), (next) => {
      expect(() => transitionStudyLifecycle("deleted", next)).toThrow(DomainRuleError);
    }));
  });

  it("requires learning before immediate demonstration", () => {
    expect(() => transitionObjectiveEvidence("unassessed", "demonstrated_now")).toThrow(DomainRuleError);
    expect(transitionObjectiveEvidence("unassessed", "learning")).toBe("learning");
    expect(transitionObjectiveEvidence("learning", "demonstrated_now")).toBe("demonstrated_now");
  });

  it("keeps delayed evidence separate from immediate evidence", () => {
    expect(transitionRetentionStage("not_scheduled", "review_due_1")).toBe("review_due_1");
    expect(() => transitionRetentionStage("not_scheduled", "demonstrated_after_delay")).toThrow(DomainRuleError);
  });

  it("allows pause only through the episode dimension", () => {
    expect(transitionEpisodePhase("teaching", "paused")).toBe("paused");
    expect(() => transitionStudyLifecycle("active", "deleted")).toThrow(DomainRuleError);
  });
});
