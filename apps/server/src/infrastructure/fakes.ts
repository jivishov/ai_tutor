import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";
import { ProConfirmationService } from "../security/pro-confirmation.js";
import type {
  Clock,
  EventStream,
  IdGenerator,
  OpenAIGateway,
  ProviderOperationRequest,
  ProviderOperationResult,
  Scheduler,
  StreamEvent
} from "./ports.js";

export class FakeClock implements Clock {
  constructor(private current: Date = new Date("2026-07-14T00:00:00.000Z")) {}
  now(): Date { return new Date(this.current); }
  advance(milliseconds: number): void { this.current = new Date(this.current.getTime() + milliseconds); }
  set(date: Date): void { this.current = new Date(date); }
}

export class DeterministicIdGenerator implements IdGenerator {
  private sequence = 0;
  next(): string {
    this.sequence += 1;
    const suffix = this.sequence.toString(16).padStart(12, "0");
    return `00000000-0000-4000-8000-${suffix}`;
  }
}

export class RandomIdGenerator implements IdGenerator {
  next(): string { return randomUUID(); }
}

export class FakeScheduler implements Scheduler {
  readonly tasks = new Map<string, { at: Date; task: () => Promise<void> }>();
  schedule(key: string, at: Date, task: () => Promise<void>): void { this.tasks.set(key, { at, task }); }
  cancel(key: string): void { this.tasks.delete(key); }
  async runDue(at: Date): Promise<void> {
    for (const [key, scheduled] of [...this.tasks]) {
      if (scheduled.at <= at) {
        this.tasks.delete(key);
        await scheduled.task();
      }
    }
  }
}

export class FakeEventStream implements EventStream {
  private readonly listeners = new Map<string, Set<(event: StreamEvent) => void>>();
  publish(studyId: string, event: StreamEvent): void {
    for (const listener of this.listeners.get(studyId) ?? []) listener(event);
  }
  subscribe(studyId: string, listener: (event: StreamEvent) => void): () => void {
    const listeners = this.listeners.get(studyId) ?? new Set();
    listeners.add(listener);
    this.listeners.set(studyId, listeners);
    return () => listeners.delete(listener);
  }
}

export class FakeOpenAIGateway implements OpenAIGateway {
  readonly dispatches: ProviderOperationRequest[] = [];
  readonly deletions: string[] = [];
  nextDispatchError: Error | null = null;
  nextDeleteError: Error | null = null;

  async dispatch(request: ProviderOperationRequest, signal: AbortSignal): Promise<ProviderOperationResult> {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    this.dispatches.push(request);
    if (this.nextDispatchError) {
      const error = this.nextDispatchError;
      this.nextDispatchError = null;
      throw error;
    }
    return { receiptId: `fake-receipt-${this.dispatches.length}`, output: { fixture: true, operationKind: request.operationKind } };
  }

  async deleteFile(providerFileId: string): Promise<"deleted" | "already_deleted"> {
    this.deletions.push(providerFileId);
    if (this.nextDeleteError) {
      const error = this.nextDeleteError;
      this.nextDeleteError = null;
      throw error;
    }
    return "deleted";
  }
}

export function createTestProviderCoordinator(
  sqlite: Database.Database,
  gateway: OpenAIGateway,
  options: { ids?: IdGenerator; clock?: Clock; apiKey?: string | null } = {}
): ProviderOperationCoordinator {
  const ids = options.ids ?? new DeterministicIdGenerator();
  const clock = options.clock ?? new FakeClock();
  return new ProviderOperationCoordinator(sqlite, ids, clock, gateway, gateway, new ProConfirmationService(clock, ids), () => options.apiKey ?? null);
}
