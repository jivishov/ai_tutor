import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  flowLayoutEnvelopeSchema,
  type FlowLayoutEnvelope,
  type FlowLayoutOperation,
  type FlowLayoutPreference
} from "@atlas/contracts";
import { FlowLayoutContext, type FlowLayoutManager } from "./flow-layout-context.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

type SaveState = FlowLayoutManager["saveState"];

type PendingBatch = { operations: FlowLayoutOperation[]; replayedAfterConflict: boolean };

export function FlowLayoutProvider({ studyId, csrfToken, children }: {
  studyId: string | null;
  csrfToken: string | null;
  children: ReactNode;
}) {
  const [envelope, setEnvelope] = useState<FlowLayoutEnvelope | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const envelopeRef = useRef<FlowLayoutEnvelope | null>(null);
  const pendingRef = useRef<PendingBatch[]>([]);
  const inFlightRef = useRef(false);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const flushRef = useRef<() => Promise<void>>(async () => undefined);

  const acceptEnvelope = useCallback((next: FlowLayoutEnvelope) => {
    envelopeRef.current = next;
    setEnvelope(next);
  }, []);

  const reload = useCallback(async () => {
    const generation = generationRef.current;
    if (!studyId) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setSaveState("loading");
    setError(null);
    try {
      const response = await fetch(`/api/studies/${studyId}/flow-layout`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("The saved Flow layout is temporarily unavailable.");
      const parsed = flowLayoutEnvelopeSchema.parse(await response.json());
      if (!controller.signal.aborted && generation === generationRef.current) {
        acceptEnvelope(withOptimisticBatches(parsed, pendingRef.current));
        setSaveState("idle");
      }
    } catch (reason) {
      if (controller.signal.aborted || generation !== generationRef.current) return;
      setSaveState("error");
      setError(reason instanceof Error ? reason.message : "The saved Flow layout is temporarily unavailable.");
    }
  }, [acceptEnvelope, studyId]);

  useEffect(() => {
    const generation = ++generationRef.current;
    mountedRef.current = true;
    pendingRef.current = [];
    inFlightRef.current = false;
    envelopeRef.current = null;
    setEnvelope(null);
    setError(null);
    setSaveState(studyId ? "loading" : "idle");
    if (studyId) void reload();
    return () => {
      mountedRef.current = false;
      if (generationRef.current === generation) generationRef.current += 1;
      loadAbortRef.current?.abort();
    };
  }, [reload, studyId]);

  const flush = useCallback(async () => {
    if (!studyId || !csrfToken || inFlightRef.current || !envelopeRef.current || !pendingRef.current.length) return;
    const generation = generationRef.current;
    const batch = pendingRef.current.shift()!;
    inFlightRef.current = true;
    let failed = false;
    setSaveState("pending");
    try {
      const response = await fetchWithCsrfRecovery(`/api/studies/${studyId}/flow-layout`, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          expectedLayoutRevision: envelopeRef.current.layoutRevision,
          operations: batch.operations
        })
      }, csrfToken);
      if (generation !== generationRef.current) return;
      if (response.status === 409) {
        const failure = await response.json() as { current?: unknown };
        if (generation !== generationRef.current) return;
        const current = flowLayoutEnvelopeSchema.safeParse(failure.current);
        if (!current.success) throw new Error("The Flow layout changed elsewhere and could not be reconciled safely.");
        if (!batch.replayedAfterConflict) pendingRef.current.unshift({ operations: batch.operations, replayedAfterConflict: true });
        acceptEnvelope(withOptimisticBatches(current.data, pendingRef.current));
        if (batch.replayedAfterConflict) throw new Error("The Flow layout changed twice. Your learning work is safe; retry the layout gesture.");
      } else if (!response.ok) {
        throw new Error("The layout could not be saved. Learning actions remain available.");
      } else {
        const saved = flowLayoutEnvelopeSchema.parse(await response.json());
        if (generation !== generationRef.current) return;
        acceptEnvelope(withOptimisticBatches(saved, pendingRef.current));
        setError(null);
      }
    } catch (reason) {
      if (generation !== generationRef.current) return;
      failed = true;
      if (!navigator.onLine) {
        pendingRef.current = prependFailedBatch(batch, pendingRef.current);
      }
      if (mountedRef.current) {
        setSaveState("error");
        setError(reason instanceof Error ? reason.message : "The layout could not be saved. Learning actions remain available.");
      }
    } finally {
      if (generation === generationRef.current) {
        inFlightRef.current = false;
        if (mountedRef.current && pendingRef.current.length) {
          queueMicrotask(() => void flushRef.current());
        } else if (mountedRef.current && !failed) {
          setSaveState("saved");
        }
      }
    }
  }, [acceptEnvelope, csrfToken, studyId]);
  flushRef.current = flush;

  useEffect(() => {
    const resume = () => void flushRef.current();
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);

  const commit = useCallback((operations: FlowLayoutOperation[]) => {
    if (!operations.length || !envelopeRef.current) return;
    const optimistic = {
      ...envelopeRef.current,
      preference: applyOperations(envelopeRef.current.preference, operations)
    };
    acceptEnvelope(optimistic);
    pendingRef.current = enqueuePending(pendingRef.current, { operations, replayedAfterConflict: false });
    setSaveState("pending");
    setError(null);
    queueMicrotask(() => void flushRef.current());
  }, [acceptEnvelope]);

  const value = useMemo<FlowLayoutManager>(() => ({ envelope, saveState, error, commit, reload }), [commit, envelope, error, reload, saveState]);
  return <FlowLayoutContext.Provider value={value}>{children}</FlowLayoutContext.Provider>;
}

function applyOperations(preference: FlowLayoutPreference, operations: FlowLayoutOperation[]): FlowLayoutPreference {
  let next = structuredClone(preference);
  for (const operation of operations) {
    if (operation.kind === "reset_layout") {
      next = defaultPreference();
    } else if (operation.kind === "set_node_rect") {
      next.nodeRects[operation.nodeId] = operation.rect;
    } else if (operation.kind === "set_node_sizing") {
      next.manualSizedNodeIds = operation.mode === "manual"
        ? [...new Set([...next.manualSizedNodeIds, operation.nodeId])]
        : next.manualSizedNodeIds.filter((nodeId) => nodeId !== operation.nodeId);
    } else if (operation.kind === "set_viewport") {
      next.viewport = operation.viewport;
    } else if (operation.kind === "set_collapsed_regions") {
      next.collapsedRegionIds = [...operation.collapsedRegionIds];
    } else {
      next.focusedNodeId = operation.focusedNodeId;
    }
  }
  return next;
}

function mergePending(current: PendingBatch, incoming: PendingBatch): PendingBatch {
  const operations = [...current.operations, ...incoming.operations];
  const nodeRects = new Map<string, FlowLayoutOperation>();
  const nodeSizing = new Map<string, FlowLayoutOperation>();
  let viewport: FlowLayoutOperation | null = null;
  let collapsed: FlowLayoutOperation | null = null;
  let focused: FlowLayoutOperation | null = null;
  for (const operation of operations) {
    if (operation.kind === "set_node_rect") nodeRects.set(operation.nodeId, operation);
    else if (operation.kind === "set_node_sizing") nodeSizing.set(operation.nodeId, operation);
    else if (operation.kind === "set_viewport") viewport = operation;
    else if (operation.kind === "set_collapsed_regions") collapsed = operation;
    else focused = operation;
  }
  return {
    operations: [...nodeRects.values(), ...nodeSizing.values(), viewport, collapsed, focused].filter((operation): operation is FlowLayoutOperation => operation !== null),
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

function withOptimisticBatches(envelope: FlowLayoutEnvelope, batches: PendingBatch[]): FlowLayoutEnvelope {
  const operations = batches.flatMap((batch) => batch.operations);
  return operations.length ? { ...envelope, preference: applyOperations(envelope.preference, operations) } : envelope;
}

function defaultPreference(): FlowLayoutPreference {
  return {
    schemaVersion: "flow-layout.v1",
    nodeRects: {},
    manualSizedNodeIds: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    collapsedRegionIds: ["earlier-completed"],
    focusedNodeId: null
  };
}
