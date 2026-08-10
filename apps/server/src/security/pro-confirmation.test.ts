import { describe, expect, it } from "vitest";
import { DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { ProConfirmationError, ProConfirmationService, type ProConfirmationBinding } from "./pro-confirmation.js";

const binding: ProConfirmationBinding = {
  jobId: "job-1",
  studyId: "study-1",
  sourceVersion: 1,
  operationKind: "intake",
  model: "catalog-model",
  effort: "xhigh",
  mode: "pro",
  catalogRevision: "revision-1"
};

describe("Pro confirmation", () => {
  it("rejects mismatched, expired, and reused challenges", () => {
    const clock = new FakeClock();
    const confirmations = new ProConfirmationService(clock, new DeterministicIdGenerator(), 1_000);

    const mismatched = confirmations.issue(binding);
    expect(() => confirmations.consume(mismatched.nonce, { ...binding, operationKind: "outline" })).toThrow(ProConfirmationError);

    const expired = confirmations.issue(binding);
    clock.advance(1_001);
    expect(() => confirmations.consume(expired.nonce, binding)).toThrow(ProConfirmationError);

    const reusable = confirmations.issue(binding);
    confirmations.consume(reusable.nonce, binding);
    expect(() => confirmations.consume(reusable.nonce, binding)).toThrow(ProConfirmationError);
  });
});
