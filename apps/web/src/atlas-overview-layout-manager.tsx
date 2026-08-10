import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  atlasOverviewLayoutEnvelopeSchema,
  createDefaultAtlasOverviewLayoutPreference,
  type AtlasOverviewLayoutEnvelope,
  type AtlasOverviewLayoutOperation,
  type AtlasOverviewLayoutPreference
} from "@atlas/contracts";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

type SaveState = "idle" | "loading" | "pending" | "saved" | "error";
type PendingBatch = { operations: AtlasOverviewLayoutOperation[]; replayedAfterConflict: boolean };
type AtlasOverviewLayoutManager = {
  envelope: AtlasOverviewLayoutEnvelope | null;
  saveState: SaveState;
  error: string | null;
  commit: (operations: AtlasOverviewLayoutOperation[]) => void;
  reload: () => Promise<void>;
};

const AtlasOverviewLayoutContext = createContext<AtlasOverviewLayoutManager | null>(null);

export function AtlasOverviewLayoutProvider({ studyId, csrfToken, enabled, children }: {
  studyId: string;
  csrfToken: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const [envelope, setEnvelope] = useState<AtlasOverviewLayoutEnvelope | null>(null);
  const [saveState, setSaveState] = useState<SaveState>(enabled ? "loading" : "idle");
  const [error, setError] = useState<string | null>(null);
  const envelopeRef = useRef<AtlasOverviewLayoutEnvelope | null>(null);
  const pendingRef = useRef<PendingBatch[]>([]);
  const inFlightRef = useRef(false);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const flushRef = useRef<() => Promise<void>>(async () => undefined);

  const acceptEnvelope = useCallback((next: AtlasOverviewLayoutEnvelope) => {
    envelopeRef.current = next;
    setEnvelope(next);
  }, []);

  const reload = useCallback(async () => {
    const generation = generationRef.current;
    if (!enabled) {
      acceptEnvelope({ layoutRevision: 0, preference: createDefaultAtlasOverviewLayoutPreference() });
      return;
    }
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setSaveState("loading");
    setError(null);
    try {
      const response = await fetch(`/api/studies/${studyId}/atlas-overview-layout`, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("The saved Atlas Overview layout is temporarily unavailable.");
      const parsed = atlasOverviewLayoutEnvelopeSchema.parse(await response.json());
      if (!controller.signal.aborted && generation === generationRef.current) {
        acceptEnvelope(parsed);
        setSaveState("idle");
      }
    } catch (reason) {
      if (controller.signal.aborted || generation !== generationRef.current) return;
      setSaveState("error");
      setError(reason instanceof Error ? reason.message : "The saved Atlas Overview layout is temporarily unavailable.");
    }
  }, [acceptEnvelope, enabled, studyId]);

  useEffect(() => {
    const generation = ++generationRef.current;
    mountedRef.current = true;
    pendingRef.current = [];
    inFlightRef.current = false;
    envelopeRef.current = null;
    setEnvelope(null);
    setError(null);
    setSaveState(enabled ? "loading" : "idle");
    void reload();
    return () => {
      mountedRef.current = false;
      if (generationRef.current === generation) generationRef.current += 1;
      loadAbortRef.current?.abort();
    };
  }, [enabled, reload]);

  const flush = useCallback(async () => {
    if (!enabled || inFlightRef.current || !envelopeRef.current || !pendingRef.current.length) return;
    const generation = generationRef.current;
    const batch = pendingRef.current.shift()!;
    inFlightRef.current = true;
    let failed = false;
    setSaveState("pending");
    try {
      const response = await fetchWithCsrfRecovery(`/api/studies/${studyId}/atlas-overview-layout`, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ commandId: crypto.randomUUID(), expectedLayoutRevision: envelopeRef.current.layoutRevision, operations: batch.operations })
      }, csrfToken);
      if (generation !== generationRef.current) return;
      if (response.status === 409) {
        const failure = await response.json() as { current?: unknown };
        if (generation !== generationRef.current) return;
        const current = atlasOverviewLayoutEnvelopeSchema.safeParse(failure.current);
        if (!current.success) throw new Error("The Atlas Overview layout changed elsewhere and could not be reconciled safely.");
        if (!batch.replayedAfterConflict) pendingRef.current.unshift({ operations: batch.operations, replayedAfterConflict: true });
        acceptEnvelope(withOptimisticBatches(current.data, pendingRef.current));
        if (batch.replayedAfterConflict) throw new Error("The Atlas Overview layout changed twice. Learning work is safe; retry the layout gesture.");
      } else if (!response.ok) {
        throw new Error("The Atlas Overview layout could not be saved. Canonical learning actions remain available.");
      } else {
        const saved = atlasOverviewLayoutEnvelopeSchema.parse(await response.json());
        if (generation !== generationRef.current) return;
        acceptEnvelope(withOptimisticBatches(saved, pendingRef.current));
        setError(null);
      }
    } catch (reason) {
      if (generation !== generationRef.current) return;
      failed = true;
      if (!navigator.onLine) pendingRef.current = prependFailedBatch(batch, pendingRef.current);
      if (mountedRef.current) {
        setSaveState("error");
        setError(reason instanceof Error ? reason.message : "The Atlas Overview layout could not be saved.");
      }
    } finally {
      if (generation === generationRef.current) {
        inFlightRef.current = false;
        if (mountedRef.current && pendingRef.current.length) queueMicrotask(() => void flushRef.current());
        else if (mountedRef.current && !failed) setSaveState("saved");
      }
    }
  }, [acceptEnvelope, csrfToken, enabled, studyId]);
  flushRef.current = flush;

  useEffect(() => {
    const resume = () => void flushRef.current();
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);

  const commit = useCallback((operations: AtlasOverviewLayoutOperation[]) => {
    if (!enabled || !operations.length || !envelopeRef.current) return;
    acceptEnvelope({ ...envelopeRef.current, preference: applyOperations(envelopeRef.current.preference, operations) });
    pendingRef.current = enqueuePending(pendingRef.current, { operations, replayedAfterConflict: false });
    setSaveState("pending");
    setError(null);
    queueMicrotask(() => void flushRef.current());
  }, [acceptEnvelope, enabled]);

  const value = useMemo<AtlasOverviewLayoutManager>(() => ({ envelope, saveState, error, commit, reload }), [commit, envelope, error, reload, saveState]);
  return <AtlasOverviewLayoutContext.Provider value={value}>{children}</AtlasOverviewLayoutContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAtlasOverviewLayoutManager(): AtlasOverviewLayoutManager {
  const manager = useContext(AtlasOverviewLayoutContext);
  if (!manager) throw new Error("Atlas Overview layout controls require their independent provider.");
  return manager;
}

function applyOperations(preference: AtlasOverviewLayoutPreference, operations: AtlasOverviewLayoutOperation[]): AtlasOverviewLayoutPreference {
  let next = structuredClone(preference);
  for (const operation of operations) {
    if (operation.kind === "reset_layout") next = createDefaultAtlasOverviewLayoutPreference();
    else if (operation.kind === "set_node_rect") next.nodeRects[operation.nodeId] = operation.rect;
    else if (operation.kind === "set_viewport") next.viewport = operation.viewport;
    else if (operation.kind === "set_collapsed_regions") next.collapsedRegionIds = [...operation.collapsedRegionIds];
    else next.focusedNodeId = operation.focusedNodeId;
  }
  return next;
}

function mergePending(current: PendingBatch, incoming: PendingBatch): PendingBatch {
  const operations = [...current.operations, ...incoming.operations];
  const rects = new Map<string, AtlasOverviewLayoutOperation>();
  let viewport: AtlasOverviewLayoutOperation | null = null;
  let collapsed: AtlasOverviewLayoutOperation | null = null;
  let focused: AtlasOverviewLayoutOperation | null = null;
  for (const operation of operations) {
    if (operation.kind === "set_node_rect") rects.set(operation.nodeId, operation);
    else if (operation.kind === "set_viewport") viewport = operation;
    else if (operation.kind === "set_collapsed_regions") collapsed = operation;
    else if (operation.kind === "set_focused_node") focused = operation;
  }
  return {
    operations: [...rects.values(), viewport, collapsed, focused].filter((operation): operation is AtlasOverviewLayoutOperation => operation !== null),
    replayedAfterConflict: current.replayedAfterConflict || incoming.replayedAfterConflict
  };
}

function enqueuePending(queue: PendingBatch[], incoming: PendingBatch): PendingBatch[] {
  if (incoming.operations.some((operation) => operation.kind === "reset_layout")) return [incoming];
  const prior = queue.at(-1);
  if (!prior || prior.operations.some((operation) => operation.kind === "reset_layout")) return [...queue, incoming];
  return [...queue.slice(0, -1), mergePending(prior, incoming)];
}

function prependFailedBatch(failed: PendingBatch, queue: PendingBatch[]): PendingBatch[] {
  const first = queue[0];
  if (!first) return [failed];
  if (first.operations.some((operation) => operation.kind === "reset_layout")) return queue;
  if (failed.operations.some((operation) => operation.kind === "reset_layout")) return [failed, ...queue];
  return [mergePending(failed, first), ...queue.slice(1)];
}

function withOptimisticBatches(envelope: AtlasOverviewLayoutEnvelope, batches: PendingBatch[]): AtlasOverviewLayoutEnvelope {
  const operations = batches.flatMap((batch) => batch.operations);
  return operations.length ? { ...envelope, preference: applyOperations(envelope.preference, operations) } : envelope;
}
