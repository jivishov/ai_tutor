import type { Clock, IdGenerator } from "../infrastructure/ports.js";

export type ProConfirmationBinding = {
  jobId: string;
  studyId: string;
  sourceVersion: number;
  operationKind: string;
  model: string;
  effort: string;
  mode: "pro";
  catalogRevision: string;
};

type StoredChallenge = ProConfirmationBinding & { expiresAt: number; consumed: boolean };

export class ProConfirmationService {
  private readonly challenges = new Map<string, StoredChallenge>();

  constructor(private readonly clock: Clock, private readonly ids: IdGenerator, private readonly ttlMilliseconds = 120_000) {}

  issue(binding: ProConfirmationBinding): { nonce: string; expiresAt: string } {
    const nonce = this.ids.next();
    const expiresAt = this.clock.now().getTime() + this.ttlMilliseconds;
    this.challenges.set(nonce, { ...binding, expiresAt, consumed: false });
    return { nonce, expiresAt: new Date(expiresAt).toISOString() };
  }

  consume(nonce: string, binding: ProConfirmationBinding): void {
    this.validate(nonce, binding);
    this.challenges.get(nonce)!.consumed = true;
  }

  validate(nonce: string, binding: ProConfirmationBinding): void {
    const challenge = this.challenges.get(nonce);
    if (!challenge || challenge.consumed || challenge.expiresAt <= this.clock.now().getTime() || !sameBinding(challenge, binding)) {
      throw new ProConfirmationError();
    }
  }
}

export class ProConfirmationError extends Error {
  readonly code = "pro_confirmation_required" as const;
  constructor() { super("A current confirmation for this exact Pro operation is required"); this.name = "ProConfirmationError"; }
}

function sameBinding(left: ProConfirmationBinding, right: ProConfirmationBinding): boolean {
  return left.jobId === right.jobId && left.studyId === right.studyId && left.sourceVersion === right.sourceVersion && left.operationKind === right.operationKind && left.model === right.model && left.effort === right.effort && left.mode === right.mode && left.catalogRevision === right.catalogRevision;
}
