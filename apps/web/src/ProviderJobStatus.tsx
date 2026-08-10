import { useEffect, useState } from "react";
import type { ProviderOperationKind, PublicProviderJob } from "@atlas/contracts";
import { getOperationCapability } from "@atlas/model-catalog";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

const dismissedJobsStorageKey = "atlas:dismissed-provider-job-ids";
const runningMessageIntervalMs = 3_600;
const runningMessages = {
  intake_analysis: ["Reading the clues in your question", "Spotting what matters most", "Getting your starting point ready"],
  objective_proposal: ["Pinning your destination on the map", "Finding the clearest learning target", "Choosing a useful next step"],
  diagnostic_probe: ["Choosing a quick knowledge check", "Looking for the best first clue", "Preparing a just-right challenge"],
  instruction_episode: ["Building your next learning step", "Connecting ideas to what you know", "Laying out a clear example"],
  guided_practice: ["Checking your latest move", "Finding the clue that helps most", "Getting your next hint ready"],
  different_example: ["Finding a fresh way to see it", "Switching the example, keeping the idea", "Drawing a new path to the answer"],
  source_solution: ["Tracing the solution carefully", "Checking each turn in the reasoning", "Mapping the route to the answer"],
  assessment_item_generation: ["Building your next challenge", "Balancing the question clues", "Preparing a fair knowledge check"],
  criterion_evaluation: ["Checking the evidence in your answer", "Comparing each important step", "Finding what you have demonstrated"],
  remediation_generation: ["Finding the knot to untangle", "Planning a smaller practice step", "Building a clearer route forward"],
  contextual_coaching: ["Listening for where you are stuck", "Choosing a helpful nudge", "Preparing your next move"],
  resource_search: ["Exploring trustworthy learning trails", "Checking which sources fit best", "Gathering useful field notes"],
  resource_synthesis: ["Connecting the strongest source clues", "Turning research into a clear guide", "Packing the useful discoveries together"],
  simulation_spec_generation: ["Sketching the scientific controls", "Checking how the model should behave", "Building a safe space to experiment"]
} as const satisfies Record<ProviderOperationKind, readonly [string, string, string]>;

export function ProviderJobStatus({ studyId, csrfToken, jobs, onChanged }: {
  studyId: string;
  csrfToken: string;
  jobs: PublicProviderJob[];
  onChanged: () => Promise<void>;
}) {
  const [actingOn, setActingOn] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedJobIds, setDismissedJobIds] = useState<ReadonlySet<string>>(readDismissedJobIds);
  const latestByOperation = new Map<PublicProviderJob["operationKind"], PublicProviderJob>();
  for (let index = jobs.length - 1; index >= 0; index -= 1) {
    const job = jobs[index]!;
    if (!latestByOperation.has(job.operationKind)) latestByOperation.set(job.operationKind, job);
  }
  const visible = [...latestByOperation.values()]
    .filter((job) => job.status !== "succeeded" && job.status !== "superseded" && !dismissedJobIds.has(job.id))
    .slice(0, 1);
  if (!visible.length) return null;

  async function act(job: PublicProviderJob, action: "cancel" | "retry"): Promise<void> {
    setActingOn(job.id);
    setActionError(null);
    try {
      const response = await fetchWithCsrfRecovery(`/api/studies/${studyId}/jobs/${job.id}/${action}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify(action === "retry"
          ? { commandId: crypto.randomUUID(), learnerApprovedPossibleDuplicateCost: true }
          : { commandId: crypto.randomUUID() })
      }, csrfToken);
      if (!response.ok) throw new Error("The provider job could not be updated.");
      await onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The provider job could not be updated.");
    } finally { setActingOn(null); }
  }

  return <aside className="provider-job-status" aria-label="Provider operation status" aria-live="polite">
    {visible.map((job) => <div className={`provider-job provider-job-${job.status}`} key={job.id}>
      <div><strong>{operationLabel(job.operationKind)}</strong>{job.status !== "running" ? <span>{statusLabel(job.status)}</span> : null}</div>
      {job.status === "running" ? <RunningStatus operationKind={job.operationKind} /> : null}
      {job.status === "blocked_auth" ? <small>Add the matching provider key in Settings. The operation will remain blocked without dispatch.</small> : null}
      {job.status === "unknown_outcome" ? <small>The provider may have processed this operation. It will not retry automatically.</small> : null}
      {job.possibleDuplicateCost && job.status !== "unknown_outcome" ? <small>This learner-approved successor may duplicate provider cost. Repeat the original action to run it.</small> : null}
      {job.error ? <small>{job.error.message}</small> : null}
      <div className="provider-job-actions">
        {["queued", "awaiting_confirmation", "running", "blocked_auth"].includes(job.status) ? <button className="text-button" type="button" disabled={actingOn === job.id} onClick={() => void act(job, "cancel")}>Cancel</button> : null}
        {job.status === "unknown_outcome" ? <button className="secondary-action" type="button" disabled={actingOn === job.id} onClick={() => void act(job, "retry")}>Approve retry, then repeat action</button> : null}
        {job.status === "failed" ? <button className="provider-job-dismiss" type="button" aria-label={`Dismiss ${operationLabel(job.operationKind)} failure`} title="Dismiss error" onClick={() => setDismissedJobIds((current) => persistDismissedJobIds(new Set(current).add(job.id)))}>×</button> : null}
      </div>
    </div>)}
    {actionError ? <p className="instruction-error" role="alert">{actionError}</p> : null}
  </aside>;
}

function RunningStatus({ operationKind }: { operationKind: ProviderOperationKind }) {
  const [messageIndex, setMessageIndex] = useState(0);
  const messages = runningMessages[operationKind];

  useEffect(() => {
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reducedMotion) return;
    const interval = window.setInterval(() => setMessageIndex((current) => (current + 1) % messages.length), runningMessageIntervalMs);
    return () => window.clearInterval(interval);
  }, [operationKind]);

  return <div className="provider-job-running-copy">
    <span className="sr-only">Running</span>
    <span className="provider-job-trail" aria-hidden="true"><i /><i /><i /></span>
    <span className="provider-job-running-message" aria-hidden="true" key={messageIndex}>{messages[messageIndex]}</span>
  </div>;
}

function operationLabel(kind: PublicProviderJob["operationKind"]): string {
  return getOperationCapability(kind).displayName;
}

function readDismissedJobIds(): ReadonlySet<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(dismissedJobsStorageKey) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string").slice(-100) : []);
  } catch { return new Set(); }
}

function persistDismissedJobIds(jobIds: ReadonlySet<string>): ReadonlySet<string> {
  const bounded = new Set([...jobIds].slice(-100));
  try { window.sessionStorage.setItem(dismissedJobsStorageKey, JSON.stringify([...bounded])); }
  catch { /* Dismissal still applies in memory when session storage is unavailable. */ }
  return bounded;
}

function statusLabel(status: PublicProviderJob["status"]): string {
  return ({
    queued: "Queued",
    awaiting_confirmation: "Awaiting exact Pro confirmation",
    running: "Running",
    succeeded: "Complete",
    failed: "Failed",
    canceled: "Canceled",
    blocked_auth: "Blocked: matching key required",
    unknown_outcome: "Outcome unknown",
    superseded: "Superseded"
  } satisfies Record<PublicProviderJob["status"], string>)[status];
}
