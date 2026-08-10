import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type {
  CoachExchange,
  CoachOwner,
  ConfidenceChoice,
  DueReview,
  PublicAssessmentFeedback,
  PublicAssessmentItem,
  PublicAssessmentSession,
  PublicRemediationPlan,
  PresentationProjection,
  PresentationRoute,
  PublicProviderAuthorizationChallenge
} from "@atlas/contracts";
import { FlowJourney } from "./FlowJourney.js";
import { AccessibleDialog } from "./AccessibleDialog.js";
import { CoachPanel } from "./CoachPanel.js";
import { ViewControl, type StudyView } from "./ViewControl.js";
import { apiErrorFromResponse, AtlasApiError, isStaleVersionError } from "./api-errors.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

const AtlasOverview = lazy(async () => ({ default: (await import("./AtlasOverview.js")).AtlasOverview }));

type ProAction =
  | { kind: "submit"; commandId: string; expectedStudyVersion: number; itemId: string; response: string }
  | { kind: "challenge"; commandId: string; expectedStudyVersion: number; itemId: string; evidenceId: string; learnerReason: string; resolution: "reevaluate" | "replace" }
  | { kind: "remediation"; commandId: string; expectedStudyVersion: number; remediationId: string; response: string };

export function AssessmentWorkspace(props: {
  initialSession: PublicAssessmentSession;
  initialCoachExchanges?: CoachExchange[];
  csrfToken: string;
  selectedRoute: PresentationRoute;
  selectedProjection?: PresentationProjection;
  reducedMotion?: boolean;
  onPresentationRouteChange: (route: PresentationRoute, expectedStudyVersion: number) => Promise<number>;
  onPresentationProjectionChange?: ((projection: PresentationProjection, expectedStudyVersion: number) => Promise<number>) | undefined;
  onWorkspaceModeChange?: ((mode: "standard" | "flow" | "atlas") => void) | undefined;
  dueReview?: DueReview | null;
  onStartDelayedReview?: (() => void) | undefined;
  onVersionChange: (version: number) => void;
  onRecoverStale?: (() => Promise<PublicAssessmentSession>) | undefined;
  onReviseSource: () => void;
  providerStatus?: ReactNode;
  resourceExplorer?: ReactNode;
}) {
  const onWorkspaceModeChange = props.onWorkspaceModeChange;
  const [session, setSession] = useState(props.initialSession);
  const [view, setView] = useState<StudyView>(studyViewFromPreference(props.selectedRoute, props.selectedProjection));
  const [atlasReturnView, setAtlasReturnView] = useState<Exclude<StudyView, "atlas">>(props.selectedRoute === "flow" ? "flow" : "classic");
  const [responseDrafts, setResponseDrafts] = useState<Record<string, string>>({});
  const [remediationDrafts, setRemediationDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<{ feedback: PublicAssessmentFeedback; reason: string } | null>(null);
  const [proAction, setProAction] = useState<{ action: ProAction; challenge: PublicProviderAuthorizationChallenge } | null>(null);
  const [confidenceChoice, setConfidenceChoice] = useState<ConfidenceChoice | "">("");
  const abortRef = useRef<AbortController | null>(null);
  const retryRef = useRef<(() => Promise<void>) | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const current = session.items.find((item) => item.id === session.currentItemId) ?? null;
  const latestFeedback = session.feedback.at(-1) ?? null;
  const response = current ? responseDrafts[current.id] ?? "" : "";
  const remediationResponse = session.remediation ? remediationDrafts[session.remediation.id] ?? "" : "";

  function setResponse(value: string): void {
    if (!current) return;
    setResponseDrafts((drafts) => ({ ...drafts, [current.id]: value }));
  }

  function setRemediationResponse(value: string): void {
    const remediationId = session.remediation?.id;
    if (!remediationId) return;
    setRemediationDrafts((drafts) => ({ ...drafts, [remediationId]: value }));
  }

  useEffect(() => {
    setView(studyViewFromPreference(props.selectedRoute, props.selectedProjection));
    if (props.selectedProjection !== "atlas_overview" && props.selectedRoute === "classic") requestAnimationFrame(() => titleRef.current?.focus());
  }, [props.selectedProjection, props.selectedRoute]);
  useEffect(() => {
    onWorkspaceModeChange?.(view === "flow" ? "flow" : view === "atlas" ? "atlas" : "standard");
    return () => onWorkspaceModeChange?.("standard");
  }, [onWorkspaceModeChange, view]);
  useEffect(() => { setSession(props.initialSession); }, [props.initialSession]);

  function accept(next: PublicAssessmentSession): void {
    setSession(next);
    props.onVersionChange(next.studyVersion);
    setChallenge(null);
    requestAnimationFrame(() => {
      if (next.status === "demonstrated_now") document.getElementById("demonstrated-now-title")?.focus();
      else if (next.status === "review_failed") document.getElementById("review-failed-title")?.focus();
      else if (next.status === "remediating") document.getElementById("remediation-title")?.focus();
      else if (next.currentItemId) document.getElementById(`assessment-item-title-${next.currentItemId}`)?.focus();
      else document.getElementById("assessment-state-title")?.focus();
    });
  }

  async function run(label: string, operation: (signal: AbortSignal) => Promise<void>, retry: () => Promise<void>): Promise<void> {
    retryRef.current = retry;
    setError(null);
    setPending(label);
    const controller = new AbortController();
    abortRef.current = controller;
    try { await operation(controller.signal); }
    catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") {
        setError("That evaluation was cancelled. Your current item and response remain available.");
        requestAnimationFrame(() => document.getElementById(current ? `assessment-item-title-${current.id}` : "assessment-title")?.focus({ preventScroll: true }));
      }
      else if (isStaleVersionError(reason) && props.onRecoverStale) {
        retryRef.current = null;
        try {
          accept(await props.onRecoverStale());
          setError("The canonical study changed in another action. The active node was refreshed; review it and repeat the action if it is still useful.");
        } catch (recoveryReason) {
          setError(recoveryReason instanceof Error ? recoveryReason.message : "The canonical study changed, but the active node could not be refreshed.");
        }
      }
      else setError(reason instanceof Error ? reason.message : "The local server could not complete this checkpoint action.");
    } finally {
      abortRef.current = null;
      setPending(null);
    }
  }

  async function beginAction(action: ProAction): Promise<void> {
    await executeAction(action);
  }

  async function confirmPro(): Promise<void> {
    if (!proAction) return;
    const action = proAction.action;
    const nonce = proAction.challenge.nonce;
    setProAction(null);
    await executeAction(action, nonce);
  }

  async function acceptProviderResult(action: ProAction, result: Promise<PublicAssessmentSession>): Promise<boolean> {
    try {
      accept(await result);
      return true;
    } catch (reason) {
      if (reason instanceof AtlasApiError && reason.code === "pro_confirmation_required" && reason.challenge) {
        setProAction({ action, challenge: reason.challenge });
        return false;
      }
      throw reason;
    }
  }

  async function executeAction(action: ProAction, proConfirmationNonce?: string): Promise<void> {
    if (action.kind === "remediation") {
      await executeRemediation(action, proConfirmationNonce);
      return;
    }
    if (action.kind === "submit") {
      const execute = async () => beginAction(action);
      await run("Evaluating criterion evidence", async (signal) => {
        await acceptProviderResult(action, assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/items/${action.itemId}/respond`, {
          method: "POST",
          headers: jsonHeaders(props.csrfToken),
          body: JSON.stringify({ commandId: action.commandId, expectedStudyVersion: action.expectedStudyVersion, response: action.response, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) }),
          signal
        }));
      }, execute);
      return;
    }
    const execute = async () => beginAction(action);
    await run(action.resolution === "replace" ? "Replacing the disputed item" : "Re-evaluating against the criteria", async (signal) => {
      await acceptProviderResult(action, assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/items/${action.itemId}/challenge`, {
        method: "POST",
        headers: jsonHeaders(props.csrfToken),
        body: JSON.stringify({ commandId: action.commandId, expectedStudyVersion: action.expectedStudyVersion, evidenceId: action.evidenceId, learnerReason: action.learnerReason, resolution: action.resolution, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) }),
        signal
      }));
    }, execute);
  }

  async function submitResponse(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!current || !response.trim()) return;
    await beginAction({ kind: "submit", commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, itemId: current.id, response });
  }

  async function submitConfidence(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!confidenceChoice) return;
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, choice: confidenceChoice };
    const execute = async () => {
      await run("Recording confidence before scoring", async (signal) => {
        accept(await assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/confidence`, {
          method: "POST",
          headers: jsonHeaders(props.csrfToken),
          body: JSON.stringify(request),
          signal
        }));
      }, execute);
    };
    await execute();
  }

  async function requestHint(level: "prompt_only" | "strategy_hint"): Promise<void> {
    if (!current) return;
    await executeHint({ commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, itemId: current.id, level });
  }

  async function executeHint(request: { commandId: string; expectedStudyVersion: number; itemId: string; level: "prompt_only" | "strategy_hint" }): Promise<void> {
    const execute = async () => executeHint(request);
    await run(request.level === "prompt_only" ? "Opening a neutral cue" : "Opening a strategy cue", async (signal) => {
      accept(await assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/items/${request.itemId}/hint`, {
        method: "POST",
        headers: jsonHeaders(props.csrfToken),
        body: JSON.stringify({ commandId: request.commandId, expectedStudyVersion: request.expectedStudyVersion, requestedLevel: request.level }),
        signal
      }));
    }, execute);
  }

  async function submitChallenge(resolution: "reevaluate" | "replace"): Promise<void> {
    if (!challenge || !challenge.reason.trim()) return;
    await beginAction({ kind: "challenge", commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, itemId: challenge.feedback.itemId, evidenceId: challenge.feedback.evidenceId, learnerReason: challenge.reason, resolution });
  }

  async function submitRemediation(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!session.remediation || !remediationResponse.trim()) return;
    const remediation = session.remediation;
    await beginAction({ kind: "remediation", commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, remediationId: remediation.id, response: remediationResponse });
  }

  async function executeRemediation(request: Extract<ProAction, { kind: "remediation" }>, proConfirmationNonce?: string): Promise<void> {
    const execute = async () => beginAction(request);
    await run("Opening a fresh checkpoint surface", async (signal) => {
      const accepted = await acceptProviderResult(request, assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/remediation/${request.remediationId}/respond`, {
        method: "POST",
        headers: jsonHeaders(props.csrfToken),
        body: JSON.stringify({ commandId: request.commandId, expectedStudyVersion: request.expectedStudyVersion, response: request.response, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) }),
        signal
      }));
      if (accepted) setRemediationResponse("");
    }, execute);
  }

  async function choosePath(choice: "prerequisite_reset" | "alternate_representation" | "pause" | "enough_for_now" | "human_help"): Promise<void> {
    await executeChoice({ commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, choice });
  }

  async function executeChoice(request: { commandId: string; expectedStudyVersion: number; choice: "prerequisite_reset" | "alternate_representation" | "pause" | "enough_for_now" | "human_help" }): Promise<void> {
    const execute = async () => executeChoice(request);
    await run("Applying your selected next path", async (signal) => {
      accept(await assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/remediation-choice`, {
        method: "POST",
        headers: jsonHeaders(props.csrfToken),
        body: JSON.stringify({ commandId: request.commandId, expectedStudyVersion: request.expectedStudyVersion, choice: request.choice }),
        signal
      }));
    }, execute);
  }

  async function lifecycle(action: "pause" | "resume" | "enough_for_now"): Promise<void> {
    await executeLifecycle({ commandId: crypto.randomUUID(), expectedStudyVersion: session.studyVersion, action });
  }

  async function switchPresentation(route: PresentationRoute): Promise<void> {
    if (route === props.selectedRoute) return;
    const execute = async () => switchPresentation(route);
    await run("Switching presentation route", async () => {
      const studyVersion = await props.onPresentationRouteChange(route, session.studyVersion);
      setSession((currentSession) => ({ ...currentSession, studyVersion }));
    }, execute);
  }

  async function selectView(next: StudyView): Promise<void> {
    if (next === "atlas") {
      if (!props.onPresentationProjectionChange) return;
      if (view !== "atlas") setAtlasReturnView(view);
      await run("Opening Atlas Overview", async () => {
        const studyVersion = await props.onPresentationProjectionChange!("atlas_overview", session.studyVersion);
        setSession((currentSession) => ({ ...currentSession, studyVersion }));
        setView("atlas");
      }, async () => selectView("atlas"));
      return;
    }
    if (next === "outline") {
      if (props.onPresentationProjectionChange) {
        await run("Switching to semantic outline", async () => {
          const studyVersion = await props.onPresentationProjectionChange!("outline", session.studyVersion);
          setSession((currentSession) => ({ ...currentSession, studyVersion }));
        }, async () => selectView("outline"));
      }
      setView("outline");
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".assessment-outline summary")?.focus({ preventScroll: true }));
      return;
    }
    const route: PresentationRoute = next === "flow" ? "flow" : "classic";
    if (route === props.selectedRoute) {
      if (props.onPresentationProjectionChange) {
        await run("Returning to current work", async () => {
          const studyVersion = await props.onPresentationProjectionChange!(route === "flow" ? "flow_journey" : "guided", session.studyVersion);
          setSession((currentSession) => ({ ...currentSession, studyVersion }));
        }, async () => selectView(next));
      }
      setView(next);
      return;
    }
    await switchPresentation(route);
  }

  async function executeLifecycle(request: { commandId: string; expectedStudyVersion: number; action: "pause" | "resume" | "enough_for_now" }): Promise<void> {
    const execute = async () => executeLifecycle(request);
    await run(request.action === "resume" ? "Resuming the checkpoint" : "Saving this stopping point", async (signal) => {
      accept(await assessmentApi<PublicAssessmentSession>(`/api/studies/${session.studyId}/assessments/${session.id}/lifecycle`, {
        method: "POST",
        headers: jsonHeaders(props.csrfToken),
        body: JSON.stringify({ commandId: request.commandId, expectedStudyVersion: request.expectedStudyVersion, action: request.action }),
        signal
      }));
    }, execute);
  }

  async function recoverAfterCoaching(studyVersion: number): Promise<void> {
    props.onVersionChange(studyVersion);
    if (props.onRecoverStale) accept(await props.onRecoverStale());
  }

  const preResponseRetrieval = session.delayedRetrievalStage === "awaiting_confidence" || session.delayedRetrievalStage === "awaiting_response";
  const independentResponsePending = current?.eligibleForIndependentEvidence === true;
  const visibleResourceExplorer = preResponseRetrieval || independentResponsePending ? null : props.resourceExplorer;
  const coachOwner: CoachOwner | null = session.remediation?.status === "ready" ? {
    visibleNodeId: `remediation:${session.remediation.id}`,
    canonicalEntityId: session.remediation.id,
    kind: "remediation",
    taskId: session.remediation.id,
    taskVersion: session.remediation.cycleNumber
  } : current ? {
    visibleNodeId: `${session.reviewNumber ? "retrieval" : "checkpoint"}:${current.id}`,
    canonicalEntityId: current.id,
    kind: "assessment_item",
    taskId: current.id,
    taskVersion: current.attemptCount + 1
  } : ["demonstrated_now", "review_failed"].includes(session.status) ? {
    visibleNodeId: `assessment:${session.id}:decision`,
    canonicalEntityId: session.id,
    kind: "decision",
    taskId: null,
    taskVersion: null
  } : null;
  const coachingUnavailable = preResponseRetrieval || !["active", "remediating", "demonstrated_now", "review_failed"].includes(session.status);
  const coachPanel = coachOwner ? <CoachPanel studyId={session.studyId} studyVersion={session.studyVersion} csrfToken={props.csrfToken} objectiveId={session.objectiveId} owner={coachOwner} initialExchanges={props.initialCoachExchanges ?? []} disabled={pending !== null || coachingUnavailable} disabledReason={preResponseRetrieval ? "Contextual coaching stays unavailable until the uncued delayed-review response is submitted." : coachingUnavailable ? "Resume the current checkpoint before asking about this node." : pending ? "Finish the current operation before asking about this node." : null} responsePlacement={view === "flow" ? "connected_node" : "inline"} onCommitted={recoverAfterCoaching} /> : null;
  const controls = current ? session.delayedRetrievalStage === "awaiting_confidence" ? (
    <ConfidenceForm itemId={current.id} choice={confidenceChoice} onChoice={setConfidenceChoice} onSubmit={(event) => void submitConfidence(event)} pending={pending !== null} showPrimaryAction={view !== "flow"} />
  ) : (
    <ItemResponseForm item={current} response={response} onResponse={setResponse} onSubmit={(event) => void submitResponse(event)} onHint={(level) => void requestHint(level)} pending={pending !== null} allowHints={!session.reviewNumber} showPrimaryAction={view !== "flow"} />
  ) : null;

  const completionPanel = <><CompletionPanel session={session} dueReview={props.dueReview ?? null} onStartDelayedReview={props.onStartDelayedReview} onChallenge={(feedback) => setChallenge({ feedback, reason: "" })} showActions={view !== "flow"} />{coachPanel}</>;
  const reviewFailedPanel = <section className="paused-route review-failed" aria-labelledby="review-failed-title"><p className="plate-number">Delayed evidence decision</p><h2 id="review-failed-title" tabIndex={-1}>Needs revisit.</h2><p>This delayed check did not yet provide sufficient independent evidence. Earlier work remains in history, and only this objective has reopened. You can stop now without losing anything or return later for focused support.</p>{coachPanel}{view !== "flow" ? <button className="text-button" type="button" onClick={props.onReviseSource}>Choose a different source or focused route</button> : null}</section>;
  const remediationPanel = session.remediation ? <><RemediationPanel remediation={session.remediation} response={remediationResponse} onResponse={setRemediationResponse} onSubmit={(event) => void submitRemediation(event)} onChoose={(choice) => void choosePath(choice)} pending={pending !== null} showPrimaryAction={view !== "flow"} />{coachPanel}</> : null;
  const pausedAssessmentPanel = <section className="paused-route" aria-labelledby="assessment-state-title"><p className="plate-number">Learner-controlled stopping point</p><h2 id="assessment-state-title" tabIndex={-1}>{stateTitle(session.status)}</h2><p>{stateMessage(session.status)}</p>{view !== "flow" && ['paused', 'enough_for_now'].includes(session.status) ? <button className="secondary-action" type="button" onClick={() => void lifecycle("resume")}>Resume checkpoint</button> : null}{view !== "flow" ? <button className="text-button" type="button" onClick={props.onReviseSource}>Use a different source</button> : null}</section>;
  const currentItemPanel = current ? <div className="flow-checkpoint-panel"><ItemContent item={current} delayedStage={session.delayedRetrievalStage} />{controls}{preResponseRetrieval ? null : <>{session.feedback.filter((feedback) => feedback.itemId === current.id).map((feedback) => <FeedbackCard key={feedback.evidenceId} feedback={feedback} onChallenge={() => setChallenge({ feedback, reason: "" })} />)}<details className="flow-evidence-details"><summary>Evidence ledger and next-step rationale</summary><EvidenceLedger session={session} latestFeedback={latestFeedback} onChallenge={(feedback) => setChallenge({ feedback, reason: "" })} /></details></>}{coachPanel}</div> : null;
  const baseFlowPanel = session.status === "demonstrated_now" ? completionPanel : session.status === "review_failed" ? reviewFailedPanel : session.status === "remediating" ? remediationPanel : ['paused', 'enough_for_now', 'human_help', 'prerequisite_reset'].includes(session.status) ? pausedAssessmentPanel : currentItemPanel;
  const flowPanel = <>{baseFlowPanel}{challenge ? <ChallengePanel challenge={challenge} onReason={(reason) => setChallenge((currentChallenge) => currentChallenge ? { ...currentChallenge, reason } : null)} onCancel={() => setChallenge(null)} onSubmit={(resolution) => void submitChallenge(resolution)} pending={pending !== null} /> : null}{visibleResourceExplorer}</>;
  const flowFocusTargetId = session.status === "demonstrated_now" ? "demonstrated-now-title" : session.status === "review_failed" ? "review-failed-title" : session.status === "remediating" ? "remediation-title" : ['paused', 'enough_for_now', 'human_help', 'prerequisite_reset'].includes(session.status) ? "assessment-state-title" : current ? `assessment-item-title-${current.id}` : "assessment-title";
  const latestChallengeableFeedback = session.feedback.at(-1)?.challengeAvailable ? session.feedback.at(-1)! : null;
  const flowFooter = session.status === "active" ? (
    <div className="flow-active-actions">
      <button className="text-button" type="button" onClick={() => void lifecycle("pause")} disabled={pending !== null}>Pause</button>
      <button className="text-button" type="button" onClick={() => void lifecycle("enough_for_now")} disabled={pending !== null}>Enough for now</button>
      {current && session.delayedRetrievalStage === "awaiting_confidence" ? <button className="primary-action flow-footer-primary" type="submit" form={`assessment-confidence-form-${current.id}`} disabled={pending !== null || !confidenceChoice}>Continue <span aria-hidden="true">↗</span></button> : current ? <button className="primary-action flow-footer-primary" type="submit" form={`assessment-response-form-${current.id}`} disabled={pending !== null || !response.trim()}>{current.status === "needs_revision" ? "Use this revision" : "Use this response"} <span aria-hidden="true">↗</span></button> : null}
    </div>
  ) : session.status === "remediating" ? (
    <div className="flow-active-actions">
      <button className="text-button" type="button" onClick={() => void lifecycle("pause")} disabled={pending !== null}>Pause</button>
      <button className="text-button" type="button" onClick={() => void lifecycle("enough_for_now")} disabled={pending !== null}>Enough for now</button>
      {session.remediation?.status === "ready" ? <button className="primary-action flow-footer-primary" type="submit" form={`remediation-response-form-${session.remediation.id}`} disabled={pending !== null || !remediationResponse.trim()}>Use this response <span aria-hidden="true">↗</span></button> : null}
    </div>
  ) : session.status === "demonstrated_now" && (latestChallengeableFeedback || props.dueReview) ? (
    <div className="flow-active-actions">
      {latestChallengeableFeedback ? <button className="text-button" type="button" onClick={() => setChallenge({ feedback: latestChallengeableFeedback, reason: "" })}>Challenge evaluation</button> : null}
      {props.dueReview ? <button className="primary-action flow-footer-primary" type="button" onClick={props.onStartDelayedReview}>Start delayed review <span aria-hidden="true">↗</span></button> : null}
    </div>
  ) : session.status === "review_failed" ? (
    <div className="flow-active-actions"><button className="primary-action flow-footer-primary" type="button" onClick={props.onReviseSource}>Choose another route <span aria-hidden="true">↗</span></button></div>
  ) : ['paused', 'enough_for_now', 'human_help', 'prerequisite_reset'].includes(session.status) ? (
    <div className="flow-active-actions">
      <button className={['paused', 'enough_for_now'].includes(session.status) ? "text-button" : "primary-action flow-footer-primary"} type="button" onClick={props.onReviseSource}>Use a different source{['paused', 'enough_for_now'].includes(session.status) ? null : <span aria-hidden="true">↗</span>}</button>
      {['paused', 'enough_for_now'].includes(session.status) ? <button className="primary-action flow-footer-primary" type="button" disabled={pending !== null} onClick={() => void lifecycle("resume")}>Resume checkpoint <span aria-hidden="true">↗</span></button> : null}
    </div>
  ) : null;

  return (
    <section className="assessment-workspace" aria-labelledby={view === "atlas" ? undefined : "assessment-title"} data-presentation-route={props.selectedRoute} data-projection={view}>
      {view !== "atlas" ? props.providerStatus : null}
      {view !== "atlas" ? <header className="assessment-header">
        <div><p className="eyebrow">{session.reviewNumber ? `Delayed retrieval · window ${session.reviewNumber}` : "Sequential evidence checkpoint"}</p><h1 id="assessment-title" ref={titleRef} tabIndex={-1}>{session.reviewNumber ? "Retrieve it again without the earlier trail." : "Show what carries into a fresh context."}</h1><p>{session.reviewNumber ? "Only fresh independent items from this delayed window can support the retention check. Earlier evidence remains history, not a substitute for retrieval now." : "Items are generated from unresolved evidence facets and stop when the evidence contract is satisfied."}</p></div>
        <ViewControl selected={view === "flow" ? "flow" : view === "outline" ? "outline" : "classic"} disabled={pending !== null} onChange={(next) => void selectView(next)} />
      </header> : null}

      {view !== "atlas" ? <div className="assessment-toolbar">
        <span><strong>{session.itemsAnsweredThisRound}</strong> valid item{session.itemsAnsweredThisRound === 1 ? "" : "s"} this round · target {session.minimumItems}–{session.maximumItems}</span>
        <div>{['active', 'remediating'].includes(session.status) ? <><button className="text-button" type="button" onClick={() => void lifecycle("pause")}>Pause</button><button className="text-button" type="button" onClick={() => void lifecycle("enough_for_now")}>Enough for now</button></> : null}</div>
      </div> : null}

      {view !== "atlas" ? <div className="instruction-live" aria-live="polite" aria-atomic="true">
        {pending ? <span><i className="status-pulse" aria-hidden="true" />{pending}… <button className="text-button" type="button" onClick={() => abortRef.current?.abort()}>Cancel</button></span> : null}
        {error ? <span className="instruction-error" role="alert">{error} {retryRef.current ? <button className="text-button" type="button" onClick={() => void retryRef.current?.()}>Retry last action</button> : null}</span> : null}
      </div> : null}

      {proAction ? <ProEvaluationDialog challenge={proAction.challenge} pending={pending !== null} onCancel={() => setProAction(null)} onConfirm={() => void confirmPro()} /> : null}

      {view === "atlas" ? (
        <Suspense fallback={<div className="atlas-overview-loading" role="status">Loading Atlas Overview…</div>}>
          <AtlasOverview studyId={session.studyId} studyVersion={session.studyVersion} csrfToken={props.csrfToken} reducedMotion={props.reducedMotion ?? false} returnView={atlasReturnView} onViewChange={(next) => void selectView(next)} viewDisabled={pending !== null} />
        </Suspense>
      ) : view === "flow" ? (
        <FlowJourney studyId={session.studyId} studyVersion={session.studyVersion} reducedMotion={props.reducedMotion ?? false} activePanel={flowPanel} activePanelEntityId={current?.id ?? session.remediation?.id ?? session.id} activeFooter={flowFooter} focusTargetId={flowFocusTargetId} onViewChange={(next) => void selectView(next)} viewDisabled={pending !== null} />
      ) : session.status === "demonstrated_now" ? (
        completionPanel
      ) : session.status === "review_failed" ? (
        reviewFailedPanel
      ) : session.status === "remediating" && session.remediation ? (
        remediationPanel
      ) : ['paused', 'enough_for_now', 'human_help', 'prerequisite_reset'].includes(session.status) ? (
        <section className="paused-route" aria-labelledby="assessment-state-title"><p className="plate-number">Learner-controlled stopping point</p><h2 id="assessment-state-title" tabIndex={-1}>{stateTitle(session.status)}</h2><p>{stateMessage(session.status)}</p>{['paused', 'enough_for_now'].includes(session.status) ? <button className="secondary-action" type="button" onClick={() => void lifecycle("resume")}>Resume checkpoint</button> : null}<button className="text-button" type="button" onClick={props.onReviseSource}>Use a different source</button></section>
      ) : view === "classic" && current ? (
        <div className="assessment-layout">
          <article className="checkpoint-gate" aria-labelledby={`assessment-item-title-${current.id}`}>
            <ItemContent item={current} delayedStage={session.delayedRetrievalStage} />
            {controls}
            {preResponseRetrieval ? null : session.feedback.filter((feedback) => feedback.itemId === current.id).map((feedback) => <FeedbackCard key={feedback.evidenceId} feedback={feedback} onChallenge={() => setChallenge({ feedback, reason: "" })} />)}
            {coachPanel}
          </article>
          {preResponseRetrieval ? null : <EvidenceLedger session={session} latestFeedback={latestFeedback} onChallenge={(feedback) => setChallenge({ feedback, reason: "" })} />}
        </div>
      ) : view === "outline" ? (
        <ol className="assessment-outline" aria-label="Sequential checkpoint outline">
          {session.items.map((item) => <li key={item.id} className={`assessment-outline-item ${item.status}`}><details open={item.id === session.currentItemId || item.status === "complete"}><summary><span>{item.sequence.toString().padStart(2, "0")}</span><strong>{item.representation}</strong><em>{item.status.replaceAll("_", " ")}</em></summary><div className="assessment-outline-body"><ItemContent item={item} delayedStage={session.delayedRetrievalStage} />{item.id === session.currentItemId ? controls : null}{preResponseRetrieval ? null : session.feedback.filter((feedback) => feedback.itemId === item.id).map((feedback) => <FeedbackCard key={feedback.evidenceId} feedback={feedback} onChallenge={() => setChallenge({ feedback, reason: "" })} />)}{item.id === session.currentItemId ? coachPanel : null}</div></details></li>)}
          <li className="outline-next"><span>Next items remain ungenerated until current evidence is scored.</span></li>
        </ol>
      ) : null}

      {view !== "flow" && view !== "atlas" && challenge ? <ChallengePanel challenge={challenge} onReason={(reason) => setChallenge((currentChallenge) => currentChallenge ? { ...currentChallenge, reason } : null)} onCancel={() => setChallenge(null)} onSubmit={(resolution) => void submitChallenge(resolution)} pending={pending !== null} /> : null}
      {view !== "flow" && view !== "atlas" ? visibleResourceExplorer : null}
    </section>
  );
}

function studyViewFromPreference(route: PresentationRoute, projection?: PresentationProjection): StudyView {
  if (projection === "atlas_overview") return "atlas";
  if (projection === "outline") return "outline";
  return route === "flow" ? "flow" : "classic";
}

function ItemContent({ item, delayedStage }: { item: PublicAssessmentItem; delayedStage?: PublicAssessmentSession["delayedRetrievalStage"] }) {
  const label = delayedStage === "fresh_transfer" ? "Fresh transfer" : delayedStage === "awaiting_confidence" || delayedStage === "awaiting_response" ? "Uncued delayed retrieval" : `Checkpoint gate ${item.sequence}`;
  return <><p className="plate-number">{label} · {item.taskModel.replaceAll("_", " ")}</p><h2 id={`assessment-item-title-${item.id}`} tabIndex={-1}>{item.representation}</h2><p className="checkpoint-prompt">{item.prompt}</p><details className="accessible-alternative"><summary>Plain-text representation note</summary><p>{item.accessibleAlternative}</p></details>{item.revealedHint ? <div className="checkpoint-hint" role="note"><strong>{item.assistanceLevel === "strategy_hint" ? "Strategy cue" : "Neutral cue"}</strong><p>{item.revealedHint}</p><small>This item is now practice. A fresh independent task is required before it can support closure.</small></div> : null}</>;
}

function ConfidenceForm(props: { itemId: string; choice: ConfidenceChoice | ""; onChoice: (choice: ConfidenceChoice) => void; onSubmit: (event: FormEvent) => void; pending: boolean; showPrimaryAction: boolean }) {
  const choices: Array<{ value: ConfidenceChoice; label: string }> = [
    { value: "not_confident", label: "Not confident yet" },
    { value: "slightly_confident", label: "Slightly confident" },
    { value: "fairly_confident", label: "Fairly confident" },
    { value: "very_confident", label: "Very confident" }
  ];
  return <form id={`assessment-confidence-form-${props.itemId}`} className="confidence-judgment" onSubmit={props.onSubmit}><fieldset><legend>Before answering, how confident are you?</legend>{choices.map((choice) => <label key={choice.value}><input type="radio" name="confidence-choice" value={choice.value} checked={props.choice === choice.value} onChange={() => props.onChoice(choice.value)} /><span>{choice.label}</span></label>)}</fieldset><p className="field-help">This judgment is stored as a non-evidentiary reflection. It never changes scoring, routing, status, or the next task.</p>{props.showPrimaryAction ? <button className="primary-action" type="submit" disabled={props.pending || !props.choice}>Record confidence and enable response</button> : null}</form>;
}

function ItemResponseForm(props: { item: PublicAssessmentItem; response: string; onResponse: (value: string) => void; onSubmit: (event: FormEvent) => void; onHint: (level: "prompt_only" | "strategy_hint") => void; pending: boolean; allowHints: boolean; showPrimaryAction: boolean }) {
  return <form id={`assessment-response-form-${props.item.id}`} className="checkpoint-response" onSubmit={props.onSubmit}>
    {props.item.responseFormat === "single_select" ? <fieldset><legend>{props.item.inputLabel}</legend>{props.item.options.map((option) => <label key={option.id}><input type="radio" name={`option-${props.item.id}`} value={option.id} checked={props.response === option.id} onChange={() => props.onResponse(option.id)} /><span>{option.label}</span></label>)}</fieldset> : <label htmlFor={`assessment-response-${props.item.id}`}><span>{props.item.inputLabel}</span><textarea id={`assessment-response-${props.item.id}`} value={props.response} onChange={(event) => props.onResponse(event.target.value)} rows={5} required aria-describedby={`assessment-help-${props.item.id}`} placeholder={props.item.responseFormat === "math_text" ? "Plain text is accepted: use ^ for powers and / for fractions if helpful." : "Make the governing relationship, mechanism, or check visible."} /><small id={`assessment-help-${props.item.id}`}>{props.item.inputHelp}</small></label>}
    <div className="checkpoint-support"><span>Evidence mode: <strong>{props.item.assistanceLevel === "independent" ? "independent" : "practice with cue"}</strong></span>{props.allowHints && props.item.hintAvailable ? <><button className="text-button" type="button" disabled={props.pending || props.item.revealedHint !== null} onClick={() => props.onHint("prompt_only")}>Show neutral cue</button><button className="text-button" type="button" disabled={props.pending || props.item.assistanceLevel === "strategy_hint"} onClick={() => props.onHint("strategy_hint")}>Show strategy cue</button></> : <small>Retrieve first: cues remain hidden for this delayed check.</small>}</div>
    {props.showPrimaryAction ? <button className="primary-action" type="submit" disabled={props.pending || !props.response.trim()}>{props.item.status === "needs_revision" ? "Use this revision" : "Evaluate this response"} <span aria-hidden="true">↗</span></button> : null}
  </form>;
}

function FeedbackCard({ feedback, onChallenge }: { feedback: PublicAssessmentFeedback; onChallenge: () => void }) {
  return <div className={`assessment-feedback ${feedback.scoringStatus}`}><p className="plate-number">Criterion feedback · {feedback.decisiveEvidenceEligible ? "independent evidence candidate" : "not decisive"}</p><h3>{feedback.result.replaceAll("_", " ")}</h3><p>{feedback.preserved}</p>{feedback.exactMismatch ? <p><strong>Exact mismatch:</strong> {feedback.exactMismatch}</p> : null}<p><strong>Smallest useful cue:</strong> {feedback.smallestUsefulCue}</p><p>{feedback.revisionInvitation}</p><ul>{feedback.criterionEvidence.map((criterion) => <li key={criterion.criterionId}><strong>{criterion.description}</strong><span>{criterion.judgment.replaceAll("_", " ")} · {criterion.learnerFacingFeedback}</span></li>)}</ul><small>{feedback.eligibilityExplanation}</small>{feedback.challengeAvailable ? <button className="text-button" type="button" onClick={onChallenge}>Challenge this evaluation</button> : <span className="challenge-suspended">Evaluation challenged · item suspended</span>}</div>;
}

function EvidenceLedger({ session, latestFeedback, onChallenge }: { session: PublicAssessmentSession; latestFeedback: PublicAssessmentFeedback | null; onChallenge: (feedback: PublicAssessmentFeedback) => void }) {
  return <aside className="evidence-ledger" aria-label="Evidence ledger"><p className="plate-number">Server-owned evidence ledger</p><h2>What is supported—and what is not yet.</h2>{session.decision.supportedFacets.length ? <section><h3>Supported facets</h3><ul>{session.decision.supportedFacets.map((facet) => <li key={facet.id}><span className="evidence-mark supported" aria-hidden="true">✓</span>{facet.claim}</li>)}</ul></section> : <p>No facet is closed from one response. Corroboration is required.</p>}<section><h3>Remaining evidence</h3><ul>{session.decision.unresolvedFacets.map((facet) => <li key={facet.id}><span className="evidence-mark unresolved" aria-hidden="true">◇</span><span>{facet.claim}<small>{facet.reasons.join(" ")}</small></span></li>)}</ul></section><details open><summary>Why this next?</summary><p>{session.decision.explanation}</p></details>{latestFeedback?.challengeAvailable ? <button className="text-button" type="button" onClick={() => onChallenge(latestFeedback)}>Challenge the latest evaluation</button> : null}</aside>;
}

function RemediationPanel(props: { remediation: PublicRemediationPlan; response: string; onResponse: (value: string) => void; onSubmit: (event: FormEvent) => void; onChoose: (choice: "prerequisite_reset" | "alternate_representation" | "pause" | "enough_for_now" | "human_help") => void; pending: boolean; showPrimaryAction: boolean }) {
  const remediation = props.remediation;
  return <div className="remediation-layout"><section className="remediation-slab" aria-labelledby="remediation-title"><p className="plate-number">Focused remediation · cycle {remediation.cycleNumber} of 3</p><h2 id="remediation-title" tabIndex={-1}>{remediation.representation}</h2><p>{remediation.rationale}</p><div className="representation-change"><span>Changed from</span><strong>{remediation.changedFrom}</strong><span aria-hidden="true">→</span><strong>{remediation.representation}</strong></div><p>{remediation.instruction}</p>{remediation.status === "ready" ? <form id={`remediation-response-form-${remediation.id}`} onSubmit={props.onSubmit}><div className="fresh-remediation-task"><p className="plate-number">Fresh task · never the failed item</p><p>{remediation.freshTaskPrompt}</p></div><label htmlFor={`remediation-response-${remediation.id}`}><span>{remediation.responseLabel}</span><textarea id={`remediation-response-${remediation.id}`} rows={5} value={props.response} onChange={(event) => props.onResponse(event.target.value)} required /></label>{props.showPrimaryAction ? <button className="primary-action" type="submit" disabled={props.pending || !props.response.trim()}>Use this changed representation <span aria-hidden="true">↗</span></button> : null}</form> : <p className="remediation-stop" role="status">{remediation.feedback}</p>}</section><aside className="remediation-agency" aria-label="Learner remediation choices"><p className="plate-number">Learner control</p><h3>{remediation.alternativesRequired ? "Choose the next path." : "You are never trapped here."}</h3><p>{remediation.alternativesRequired ? "Three unsuccessful remediation cycles stop automatic reteaching. Choose what is useful now." : "Pause or stop at any meaningful boundary. Automated remediation remains bounded."}</p>{remediation.alternativesRequired ? <div className="agency-options"><button type="button" onClick={() => props.onChoose("prerequisite_reset")}>Reset to a prerequisite</button><button type="button" onClick={() => props.onChoose("alternate_representation")}>Try an alternate representation</button><button type="button" onClick={() => props.onChoose("pause")}>Pause</button><button type="button" onClick={() => props.onChoose("enough_for_now")}>Enough for now</button><button type="button" onClick={() => props.onChoose("human_help")}>Ask a teacher, peer, or human</button></div> : null}</aside></div>;
}

function CompletionPanel({ session, dueReview, onStartDelayedReview, onChallenge, showActions }: { session: PublicAssessmentSession; dueReview: DueReview | null; onStartDelayedReview?: (() => void) | undefined; onChallenge: (feedback: PublicAssessmentFeedback) => void; showActions: boolean }) {
  const delayed = session.reviewNumber !== null;
  const title = session.retentionOutcome === "demonstrated_after_delay" ? "Demonstrated after delay." : session.retentionOutcome === "review_1_demonstrated" ? "First delayed review demonstrated." : "Demonstrated now.";
  const explanation = session.retentionOutcome === "demonstrated_after_delay"
    ? "Fresh independent evidence was successful in both delayed windows. This remains an evidence-bounded retention statement, not permanent mastery."
    : session.retentionOutcome === "review_1_demonstrated"
      ? "Fresh independent evidence succeeded in the first delayed window. A second window is still required before delayed status can advance."
      : session.decision.explanation;
  return <section className="completion-evidence" aria-labelledby="demonstrated-now-title"><p className="plate-number">{delayed ? "Delayed evidence decision" : "Immediate evidence decision"}</p><h2 id="demonstrated-now-title" tabIndex={-1}>{title}</h2><p>{explanation}</p><div className="completion-columns"><section><h3>Supported facets</h3><ul>{session.decision.supportedFacets.map((facet) => <li key={facet.id}>{facet.claim}</li>)}</ul><h3>Assistance history</h3><ul>{session.decision.assistanceHistory.map((entry) => <li key={entry}>{entry}</li>)}</ul></section><section><h3>Evidence provenance</h3><ol>{session.decision.evidenceProvenance.map((record) => <li key={record.evidenceId}><strong>{record.sourceLabel}</strong><span>{record.taskModel.replaceAll("_", " ")} · {record.contextFamily}</span><small>{record.result.replaceAll("_", " ")} · {record.assistanceLevel.replaceAll("_", " ")}{record.revisionCount ? ` · ${record.revisionCount} revision` : ""}</small></li>)}</ol></section></div>{dueReview ? <div className="delayed-review-callout"><p><strong>{dueReview.statusLabel}.</strong> This check appears because the local app is open; no notification or cloud scheduler is running.</p>{showActions ? <button className="primary-action" type="button" onClick={onStartDelayedReview}>Start fresh delayed review <span aria-hidden="true">↗</span></button> : null}</div> : <p className="delayed-review-note"><strong>{session.retentionOutcome === "demonstrated_after_delay" ? "Both delayed windows complete." : session.decision.delayedReviewScheduled ? "A fresh delayed check is scheduled locally." : "Review scheduling pending."}</strong> No permanent-retention claim is made.</p>}{showActions && session.feedback.at(-1)?.challengeAvailable ? <button className="text-button" type="button" onClick={() => onChallenge(session.feedback.at(-1)!)}>Challenge the latest evaluation</button> : null}</section>;
}

function ChallengePanel(props: { challenge: { feedback: PublicAssessmentFeedback; reason: string }; onReason: (reason: string) => void; onCancel: () => void; onSubmit: (resolution: "reevaluate" | "replace") => void; pending: boolean }) {
  return <section className="challenge-panel" aria-labelledby="challenge-title"><p className="plate-number">Learner review right</p><h2 id="challenge-title">Challenge this evaluation</h2><p>The disputed item is suspended during review. Re-evaluation can restore supported criterion evidence; replacement gives a fresh task and never counts the disputed item against you.</p><label htmlFor="challenge-reason"><span>What seems mismatched or ambiguous?</span><textarea id="challenge-reason" rows={3} value={props.challenge.reason} onChange={(event) => props.onReason(event.target.value)} required /></label><div><button className="text-button" type="button" onClick={props.onCancel}>Keep current evaluation</button><button className="secondary-action" type="button" disabled={props.pending || !props.challenge.reason.trim()} onClick={() => props.onSubmit("replace")}>Replace without penalty</button><button type="button" disabled={props.pending || !props.challenge.reason.trim()} onClick={() => props.onSubmit("reevaluate")}>Re-evaluate criteria</button></div></section>;
}

function ProEvaluationDialog({ challenge, pending, onCancel, onConfirm }: { challenge: PublicProviderAuthorizationChallenge; pending: boolean; onCancel: () => void; onConfirm: () => void }) {
  const generating = challenge.operationKind === "assessment_item_generation";
  return <AccessibleDialog className="pro-confirmation-dialog" eyebrow="One exact provider call" title={generating ? "Confirm Pro fresh-item generation" : "Confirm Pro criterion evaluation"} description={<p>{generating ? "Generate the next preflighted fresh-item pool" : "Evaluate this response"} with <strong>{challenge.model}</strong>, <strong>{challenge.effort}</strong> effort, in <strong>Pro</strong> mode. {generating ? "Private keys remain server-side and every candidate must pass deterministic preflight." : "The model may return criterion judgments only; the server decides evidence state."}</p>} pending={pending} onClose={onCancel}><p className="field-help">This single-use confirmation is bound to persisted job {challenge.jobId.slice(0, 8)} and its exact study version.</p><div className="workspace-actions"><button className="text-button" type="button" disabled={pending} onClick={onCancel}>Not now</button><button type="button" disabled={pending} onClick={onConfirm}>Confirm exact job</button></div></AccessibleDialog>;
}

async function assessmentApi<T>(url: string, init?: RequestInit): Promise<T> {
  const request: RequestInit = { credentials: "same-origin", cache: "no-store", ...init };
  const csrfToken = new Headers(request.headers).get("x-csrf-token");
  const response = csrfToken
    ? await fetchWithCsrfRecovery(url, request, csrfToken)
    : await fetch(url, request);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "The local server could not complete this checkpoint action.");
  }
  return response.json() as Promise<T>;
}

function jsonHeaders(csrfToken: string): Record<string, string> { return { "content-type": "application/json", "x-csrf-token": csrfToken }; }
function stateTitle(status: PublicAssessmentSession["status"]): string {
  if (status === "human_help") return "Continue with a teacher, peer, or other human.";
  if (status === "prerequisite_reset") return "Return to a blocking prerequisite.";
  return "Checkpoint paused at a durable boundary.";
}
function stateMessage(status: PublicAssessmentSession["status"]): string {
  if (status === "human_help") return "No failure label was added. Bring the visible goal, remaining facet, and evidence ledger to the person helping you.";
  if (status === "prerequisite_reset") return "The target remains the destination; the selected prerequisite is a temporary support route, not a new completion gate without evidence.";
  return "Your item sequence, assistance history, and current evidence decision remain local and unchanged.";
}
