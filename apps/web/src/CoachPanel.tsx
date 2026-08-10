import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { CoachExchange, CoachOwner, ContextualCoachingResponse, PublicProviderAuthorizationChallenge } from "@atlas/contracts";
import { AccessibleDialog } from "./AccessibleDialog.js";
import { apiErrorFromResponse, AtlasApiError } from "./api-errors.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

type PendingCoachRequest = {
  commandId: string;
  expectedStudyVersion: number;
  objectiveId: string;
  owner: CoachOwner;
  learnerQuestion: string;
};

export function CoachPanel(props: {
  studyId: string;
  studyVersion: number;
  csrfToken: string;
  objectiveId: string | null;
  owner: CoachOwner;
  initialExchanges: CoachExchange[];
  disabled?: boolean;
  disabledReason?: string | null;
  responsePlacement?: "inline" | "connected_node";
  onCommitted: (studyVersion: number) => Promise<void>;
}) {
  const [question, setQuestion] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryKind, setRetryKind] = useState<"same_job" | "new_request" | null>(null);
  const [localExchanges, setLocalExchanges] = useState(props.initialExchanges);
  const [pro, setPro] = useState<{ challenge: PublicProviderAuthorizationChallenge; request: PendingCoachRequest } | null>(null);
  const requestRef = useRef<PendingCoachRequest | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => { setLocalExchanges(props.initialExchanges); }, [props.initialExchanges]);
  useEffect(() => () => abortRef.current?.abort(), []);
  const owned = useMemo(() => localExchanges.filter((exchange) => exchange.owner.canonicalEntityId === props.owner.canonicalEntityId).sort((left, right) => left.exchangeVersion - right.exchangeVersion), [localExchanges, props.owner.canonicalEntityId]);
  const newest = owned.at(-1) ?? null;
  const older = newest ? owned.slice(0, -1) : [];

  async function submit(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (!question.trim() || pending || !props.objectiveId) return;
    const request = requestRef.current ?? { commandId: crypto.randomUUID(), expectedStudyVersion: props.studyVersion, objectiveId: props.objectiveId, owner: props.owner, learnerQuestion: question.trim() };
    requestRef.current = request;
    await execute(request);
  }

  async function execute(request: PendingCoachRequest, nonce?: string): Promise<void> {
    setPending(true);
    setError(null);
    setRetryKind(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetchWithCsrfRecovery(`/api/studies/${props.studyId}/coaching`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...request, proConfirmationNonce: nonce ?? null }),
        signal: controller.signal
      }, props.csrfToken);
      if (!response.ok) throw await apiErrorFromResponse(response, "Contextual coaching could not complete this request.");
      const result = await response.json() as ContextualCoachingResponse;
      setLocalExchanges((current) => [...current.filter((exchange) => exchange.id !== result.exchange.id), result.exchange]);
      setQuestion("");
      setOpen(props.responsePlacement !== "connected_node");
      setPro(null);
      requestRef.current = null;
      try { await props.onCommitted(result.studyVersion); }
      catch { setError("Contextual support was saved, but the current study could not refresh. Reload to recover the committed exchange."); }
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") {
        requestRef.current = null;
        setRetryKind("new_request");
        setError("The coaching request was canceled. The current node and learner work were not changed.");
      }
      else if (reason instanceof AtlasApiError && reason.challenge) setPro({ challenge: reason.challenge, request });
      else if (reason instanceof AtlasApiError && reason.code === "unknown_outcome") setError("The provider outcome is unknown. It will not retry automatically; use the shared provider status before approving any possible duplicate-cost attempt.");
      else if (reason instanceof AtlasApiError && reason.code === "stale_version") {
        requestRef.current = null;
        setError("The current node changed before coaching could attach. The active node is being refreshed; ask again only on the refreshed owner.");
        try { await props.onCommitted(props.studyVersion); } catch { /* The explicit stale message remains actionable. */ }
      }
      else if (reason instanceof AtlasApiError && reason.code === "authentication_required") {
        setRetryKind("same_job");
        setError(reason.message);
      }
      else {
        requestRef.current = null;
        setRetryKind("new_request");
        setError(reason instanceof Error ? reason.message : "Contextual coaching could not complete this request.");
      }
    } finally {
      abortRef.current = null;
      setPending(false);
    }
  }

  return <section className="coach-panel" aria-label="Contextual coaching">
    <div className="coach-panel-heading"><strong>Need help?</strong><button className="text-button" type="button" disabled={props.disabled || !props.objectiveId || pending} onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label={open ? "Close question" : "Ask about this node"}>{open ? "Close" : "Ask a question"}</button></div>
    {props.disabledReason ? <p className="coach-disabled-note">{props.disabledReason}</p> : null}
    {open && !props.disabled && props.objectiveId ? <form className="coach-question-form" onSubmit={(event) => void submit(event)}><label htmlFor={`coach-question-${props.owner.canonicalEntityId}`}><span>Your question</span><textarea id={`coach-question-${props.owner.canonicalEntityId}`} aria-label="Your focused question" rows={3} maxLength={5_000} value={question} onChange={(event) => { setQuestion(event.target.value); requestRef.current = null; setRetryKind(null); }} placeholder="What do you want help with?" required /></label><div className="coach-question-actions"><button className="coach-ask-button" type="submit" aria-label="Ask about this node" disabled={pending || !question.trim()}>Ask <span aria-hidden="true">↗</span></button>{pending ? <button className="text-button" type="button" onClick={() => abortRef.current?.abort()}>Cancel</button> : null}</div></form> : null}
    {pending ? <p className="coach-status" role="status"><span className="status-pulse" aria-hidden="true" /> Preparing bounded contextual support…</p> : null}
    {error ? <p className="instruction-error" role="alert">{error} {retryKind === "same_job" && requestRef.current && !pro ? <button className="text-button" type="button" onClick={() => void execute(requestRef.current!)}>Retry blocked job</button> : retryKind === "new_request" && !pro ? <button className="text-button" type="button" onClick={() => void submit()}>Try a new request</button> : null}</p> : null}
    {props.responsePlacement !== "connected_node" && newest ? <article className="coach-exchange"><p><strong>Your question:</strong> {newest.learnerQuestion}</p><p>{newest.focusedAnswer}</p>{older.length ? <details><summary>{older.length} earlier {older.length === 1 ? "exchange" : "exchanges"}</summary>{older.map((exchange) => <article key={exchange.id}><p><strong>{exchange.learnerQuestion}</strong></p><p>{exchange.focusedAnswer}</p></article>)}</details> : null}</article> : null}
    {pro ? <AccessibleDialog className="pro-confirmation-dialog" eyebrow="One exact provider call" title="Confirm Pro contextual coaching" description={<p>Run this one bounded coaching operation with <strong>{pro.challenge.model}</strong>, <strong>{pro.challenge.effort}</strong> effort, in <strong>Pro</strong> mode. It remains bound to this study version, active node, task version, and catalog revision.</p>} pending={pending} onClose={() => setPro(null)}><p className="field-help">The single-use nonce applies only to job {pro.challenge.jobId.slice(0, 8)}. Closing this dialog leaves the persisted job awaiting confirmation.</p><div className="workspace-actions"><button className="text-button" type="button" onClick={() => setPro(null)}>Not now</button><button type="button" onClick={() => void execute(pro.request, pro.challenge.nonce)}>Confirm exact job</button></div></AccessibleDialog> : null}
  </section>;
}
