import type { EffectiveModelConfiguration } from "@atlas/contracts";

export type ProviderOperationRequest = {
  operationKey: string;
  operationKind: string;
  studyId?: string;
  effectiveConfig?: EffectiveModelConfiguration;
  confirmationNonce?: string;
  payload: unknown;
};

export type ProviderOperationResult = {
  receiptId: string;
  output: unknown;
};

export type ProviderDispatchHooks = {
  onUploadBoundary?: () => void;
  onInferenceBoundary?: () => void;
};

export interface OpenAIGateway {
  dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult>;
  deleteFile(providerFileId: string): Promise<"deleted" | "already_deleted">;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(): string;
}

export interface Scheduler {
  schedule(key: string, at: Date, task: () => Promise<void>): void;
  cancel(key: string): void;
}

export interface PrivateFileSystem {
  write(path: string, bytes: Uint8Array): Promise<void>;
  read(path: string): Promise<Uint8Array>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  ensureDirectory(path: string): Promise<void>;
}

export type StreamEvent = { id: number; event: string; data: unknown };

export interface EventStream {
  publish(studyId: string, event: StreamEvent): void;
  subscribe(studyId: string, listener: (event: StreamEvent) => void): () => void;
}
