import type { ReadinessReason, ReadinessResponse } from "@atlas/contracts";

export class RuntimeReadinessState {
  private reasons = new Set<ReadinessReason>();

  constructor(initialReasons: readonly ReadinessReason[] = []) {
    for (const reason of initialReasons) this.reasons.add(reason);
  }

  markNotReady(reason: ReadinessReason): void { this.reasons.add(reason); }
  clear(reason: ReadinessReason): void { this.reasons.delete(reason); }

  response(): ReadinessResponse {
    const reasons = [...this.reasons].sort();
    return reasons.length === 0
      ? { status: "ready", reasons: [] }
      : { status: "not_ready", reasons };
  }
}
