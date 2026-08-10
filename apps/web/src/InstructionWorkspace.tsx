import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefCallback } from "react";
import type { CoachExchange, CoachOwner, InstructionActionResponse, InstructionContentBlock, InstructionFeedback, PresentationProjection, PresentationRoute, PublicInstructionPlan, PublicInstructionStep, PublicProviderAuthorizationChallenge } from "@atlas/contracts";
import { FlowJourney } from "./FlowJourney.js";
import { AccessibleDialog } from "./AccessibleDialog.js";
import { CoachPanel } from "./CoachPanel.js";
import { ViewControl, type StudyView } from "./ViewControl.js";
import { apiErrorFromResponse, AtlasApiError, isStaleVersionError } from "./api-errors.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

const SimulationActivity = lazy(async () => ({ default: (await import("./interactive/SimulationActivity.js")).SimulationActivity }));
const AtlasOverview = lazy(async () => ({ default: (await import("./AtlasOverview.js")).AtlasOverview }));

type AssessmentStartRequest = { commandId: string; expectedStudyVersion: number; proConfirmationNonce?: string };
type InstructionProAction =
  | { kind: "step"; stepId: string; request: { kind: "continue" | "response"; commandId: string; expectedStudyVersion: number; response?: string } }
  | { kind: "different_example"; request: { commandId: string; expectedStudyVersion: number; stepId: string } }
  | { kind: "source_solution"; stepId: string; request: { commandId: string; expectedStudyVersion: number; explicitlyRequested: true } };

export function InstructionWorkspace(props: {
  initialPlan: PublicInstructionPlan;
  initialCoachExchanges?: CoachExchange[];
  csrfToken: string;
  selectedRoute: PresentationRoute;
  selectedProjection?: PresentationProjection;
  reducedMotion?: boolean;
  onPresentationRouteChange: (route: PresentationRoute, expectedStudyVersion: number) => Promise<number>;
  onPresentationProjectionChange?: ((projection: PresentationProjection, expectedStudyVersion: number) => Promise<number>) | undefined;
  onWorkspaceModeChange?: ((mode: "standard" | "flow" | "atlas") => void) | undefined;
  onVersionChange: (version: number) => void;
  onRecoverStale?: (() => Promise<PublicInstructionPlan>) | undefined;
  onBeginAssessment: (plan: PublicInstructionPlan, request: AssessmentStartRequest, signal: AbortSignal) => Promise<void>;
  onReviseSource: () => void;
  providerStatus?: ReactNode;
  resourceExplorer?: ReactNode;
}) {
  const onWorkspaceModeChange = props.onWorkspaceModeChange;
  const [plan, setPlan] = useState(props.initialPlan);
  const [view, setView] = useState<StudyView>(studyViewFromPreference(props.selectedRoute, props.selectedProjection));
  const [atlasReturnView, setAtlasReturnView] = useState<Exclude<StudyView, "atlas">>(props.selectedRoute === "flow" ? "flow" : "classic");
  const [responseDrafts, setResponseDrafts] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{ stepId: string; value: InstructionFeedback } | null>(null);
  const [solution, setSolution] = useState<string | null>(null);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const [assessmentPro, setAssessmentPro] = useState<{ challenge: PublicProviderAuthorizationChallenge; request: AssessmentStartRequest } | null>(null);
  const [instructionPro, setInstructionPro] = useState<{ challenge: PublicProviderAuthorizationChallenge; action: InstructionProAction } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const retryRef = useRef<(() => Promise<void>) | null>(null);
  const pendingRef = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const flowFocusTimerRef = useRef(0);
  const current = plan.steps.find((step) => step.id === plan.currentStepId) ?? null;
  const currentStepId = current?.id ?? null;
  const flowFocusTargetId = plan.status === "complete" ? "route-complete-title" : plan.status === "paused" || plan.status === "enough_for_now" ? "instruction-paused-title" : current ? `step-title-${current.id}` : "instruction-title";
  const response = current ? responseDrafts[current.id] ?? "" : "";
  const focusFlowTitle = useCallback<RefCallback<HTMLHeadingElement>>((element) => {
    window.clearTimeout(flowFocusTimerRef.current);
    if (view !== "flow" || !element || !flowFocusTargetId) return;
    element.focus({ preventScroll: true });
    flowFocusTimerRef.current = window.setTimeout(() => {
      if (element.isConnected) element.focus({ preventScroll: true });
    }, props.reducedMotion ? 80 : 420);
  }, [flowFocusTargetId, props.reducedMotion, view]);
  const focusCurrentTitle = useCallback<RefCallback<HTMLHeadingElement>>((element) => {
    if (view === "flow" || !element || !currentStepId || element.id !== `step-title-${currentStepId}`) return;
    element.focus({ preventScroll: true });
  }, [currentStepId, view]);

  function setResponse(value: string): void {
    if (!current) return;
    setResponseDrafts((drafts) => ({ ...drafts, [current.id]: value }));
  }

  useEffect(() => {
    setView(studyViewFromPreference(props.selectedRoute, props.selectedProjection));
    if (props.selectedProjection !== "atlas_overview" && props.selectedRoute === "classic") requestAnimationFrame(() => titleRef.current?.focus());
  }, [props.selectedProjection, props.selectedRoute]);
  useEffect(() => { setPlan(props.initialPlan); }, [props.initialPlan]);

  useEffect(() => {
    onWorkspaceModeChange?.(view === "flow" ? "flow" : view === "atlas" ? "atlas" : "standard");
    return () => onWorkspaceModeChange?.("standard");
  }, [onWorkspaceModeChange, view]);

  function acceptPlan(next: PublicInstructionPlan): void {
    setPlan(next);
    props.onVersionChange(next.studyVersion);
    setConfirmReveal(false);
    requestAnimationFrame(() => {
      const currentId = next.currentStepId;
      if (next.status === "paused" || next.status === "enough_for_now") document.getElementById("instruction-paused-title")?.focus();
      else if (currentId) document.getElementById(`step-title-${currentId}`)?.focus();
      else document.getElementById("route-complete-title")?.focus();
    });
  }

  async function run(label: string, operation: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (pendingRef.current) return;
    const execute = async () => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setError(null);
      setPending(label);
      const controller = new AbortController();
      abortRef.current = controller;
      try { await operation(controller.signal); }
      catch (reason) {
        if (reason instanceof DOMException && reason.name === "AbortError") {
          setError("That local operation was cancelled. You can retry without losing the current step.");
          requestAnimationFrame(() => document.getElementById(current ? `step-title-${current.id}` : "instruction-title")?.focus({ preventScroll: true }));
        }
        else if (isStaleVersionError(reason) && props.onRecoverStale) {
          retryRef.current = null;
          try {
            acceptPlan(await props.onRecoverStale());
            setError("The canonical study changed in another action. The active node was refreshed; review it and repeat the action if it is still useful.");
          } catch (recoveryReason) {
            setError(recoveryReason instanceof Error ? recoveryReason.message : "The canonical study changed, but the active node could not be refreshed.");
          }
        }
        else setError(reason instanceof Error ? reason.message : "The local server could not complete this step.");
      } finally { abortRef.current = null; pendingRef.current = false; setPending(null); }
    };
    retryRef.current = execute;
    await execute();
  }

  async function completeStep(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (!current) return;
    const request = {
      kind: current.task ? "response" as const : "continue" as const,
      commandId: crypto.randomUUID(),
      expectedStudyVersion: plan.studyVersion,
      ...(current.task ? { response } : {})
    };
    await run(current.task ? "Checking practice" : "Opening next waypoint", async (signal) => {
      try {
        const result = await instructionApi<InstructionActionResponse>(`/api/studies/${plan.studyId}/instruction/${plan.id}/steps/${current.id}/action`, props.csrfToken, request, signal);
        setFeedback(result.feedback ? { stepId: current.id, value: result.feedback } : null);
        acceptPlan(result.plan);
      } catch (reason) {
        if (captureInstructionPro(reason, { kind: "step", stepId: current.id, request })) return;
        throw reason;
      }
    });
  }

  async function support(direction: "more" | "less"): Promise<void> {
    if (!current) return;
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: plan.studyVersion, direction };
    await run(direction === "more" ? "Adding one support level" : "Reducing support", async (signal) => {
      acceptPlan(await instructionApi<PublicInstructionPlan>(`/api/studies/${plan.studyId}/instruction/${plan.id}/steps/${current.id}/support`, props.csrfToken, request, signal));
    });
  }

  async function differentExample(): Promise<void> {
    if (!current || current.task) return;
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: plan.studyVersion, stepId: current.id };
    await run("Preparing a different analogous example", async (signal) => {
      try {
        setFeedback(null);
        acceptPlan(await instructionApi<PublicInstructionPlan>(`/api/studies/${plan.studyId}/instruction/${plan.id}/different-example`, props.csrfToken, request, signal));
      }
      catch (reason) { if (captureInstructionPro(reason, { kind: "different_example", request })) return; throw reason; }
    });
  }

  async function challenge(): Promise<void> {
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: plan.studyVersion };
    await run("Opening a fresh challenge", async (signal) => {
      setFeedback(null);
      acceptPlan(await instructionApi<PublicInstructionPlan>(`/api/studies/${plan.studyId}/instruction/${plan.id}/challenge`, props.csrfToken, request, signal));
    });
  }

  async function revealSource(): Promise<void> {
    if (!current) return;
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: plan.studyVersion, explicitlyRequested: true as const };
    await run("Revealing the requested source solution", async (signal) => {
      try {
        const result = await instructionApi<{ plan: PublicInstructionPlan; solution: string }>(`/api/studies/${plan.studyId}/instruction/${plan.id}/steps/${current.id}/reveal-source-solution`, props.csrfToken, request, signal);
        setSolution(result.solution);
        acceptPlan(result.plan);
      } catch (reason) { if (captureInstructionPro(reason, { kind: "source_solution", stepId: current.id, request })) return; throw reason; }
    });
  }

  async function lifecycle(action: "pause" | "resume" | "enough_for_now"): Promise<void> {
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: plan.studyVersion, action };
    await run(action === "resume" ? "Resuming study" : "Saving this stopping point", async (signal) => {
      acceptPlan(await instructionApi<PublicInstructionPlan>(`/api/studies/${plan.studyId}/instruction/${plan.id}/lifecycle`, props.csrfToken, request, signal));
    });
  }

  async function beginAssessment(): Promise<void> {
    const request = { commandId: crypto.randomUUID(), expectedStudyVersion: plan.studyVersion };
    await run("Preparing the evidence checkpoint", async (signal) => {
      try { await props.onBeginAssessment(plan, request, signal); }
      catch (reason) {
        if (reason instanceof AtlasApiError && reason.code === "pro_confirmation_required" && reason.challenge) {
          setAssessmentPro({ challenge: reason.challenge, request });
          return;
        }
        throw reason;
      }
    });
  }

  async function switchPresentation(route: PresentationRoute): Promise<void> {
    if (route === props.selectedRoute) return;
    await run("Switching presentation route", async () => {
      const studyVersion = await props.onPresentationRouteChange(route, plan.studyVersion);
      setPlan((currentPlan) => ({ ...currentPlan, studyVersion }));
    });
  }

  async function selectView(next: StudyView): Promise<void> {
    if (next === "atlas") {
      if (!props.onPresentationProjectionChange) return;
      if (view !== "atlas") setAtlasReturnView(view);
      await run("Opening Atlas Overview", async () => {
        const studyVersion = await props.onPresentationProjectionChange!("atlas_overview", plan.studyVersion);
        setPlan((currentPlan) => ({ ...currentPlan, studyVersion }));
        setView("atlas");
      });
      return;
    }
    if (next === "outline") {
      if (props.onPresentationProjectionChange) {
        await run("Switching to semantic outline", async () => {
          const studyVersion = await props.onPresentationProjectionChange!("outline", plan.studyVersion);
          setPlan((currentPlan) => ({ ...currentPlan, studyVersion }));
        });
      }
      setView("outline");
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".semantic-outline summary")?.focus({ preventScroll: true }));
      return;
    }
    const route: PresentationRoute = next === "flow" ? "flow" : "classic";
    if (route === props.selectedRoute) {
      if (props.onPresentationProjectionChange) {
        await run("Returning to current work", async () => {
          const studyVersion = await props.onPresentationProjectionChange!(route === "flow" ? "flow_journey" : "guided", plan.studyVersion);
          setPlan((currentPlan) => ({ ...currentPlan, studyVersion }));
        });
      }
      setView(next);
      return;
    }
    await switchPresentation(route);
  }

  async function confirmAssessmentGeneration(): Promise<void> {
    if (!assessmentPro) return;
    const pendingPro = assessmentPro;
    setAssessmentPro(null);
    await run("Generating the preflighted checkpoint", async (signal) => {
      await props.onBeginAssessment(plan, { ...pendingPro.request, proConfirmationNonce: pendingPro.challenge.nonce }, signal);
    });
  }

  function captureInstructionPro(reason: unknown, action: InstructionProAction): boolean {
    if (!(reason instanceof AtlasApiError) || reason.code !== "pro_confirmation_required" || !reason.challenge) return false;
    setInstructionPro({ challenge: reason.challenge, action });
    return true;
  }

  async function confirmInstructionOperation(): Promise<void> {
    if (!instructionPro) return;
    const pendingPro = instructionPro;
    setInstructionPro(null);
    await run(pendingPro.action.kind === "different_example" ? "Preparing a different analogous example" : `Running ${pendingPro.challenge.operationKind.replaceAll("_", " ")}`, async (signal) => {
      const action = pendingPro.action;
      if (action.kind === "step") {
        const result = await instructionApi<InstructionActionResponse>(`/api/studies/${plan.studyId}/instruction/${plan.id}/steps/${action.stepId}/action`, props.csrfToken, { ...action.request, proConfirmationNonce: pendingPro.challenge.nonce }, signal);
        setFeedback(result.feedback ? { stepId: action.stepId, value: result.feedback } : null);
        acceptPlan(result.plan);
      } else if (action.kind === "different_example") {
        acceptPlan(await instructionApi<PublicInstructionPlan>(`/api/studies/${plan.studyId}/instruction/${plan.id}/different-example`, props.csrfToken, { ...action.request, proConfirmationNonce: pendingPro.challenge.nonce }, signal));
      } else {
        const result = await instructionApi<{ plan: PublicInstructionPlan; solution: string }>(`/api/studies/${plan.studyId}/instruction/${plan.id}/steps/${action.stepId}/reveal-source-solution`, props.csrfToken, { ...action.request, proConfirmationNonce: pendingPro.challenge.nonce }, signal);
        setSolution(result.solution);
        acceptPlan(result.plan);
      }
    });
  }

  async function recoverAfterCoaching(studyVersion: number): Promise<void> {
    props.onVersionChange(studyVersion);
    if (props.onRecoverStale) acceptPlan(await props.onRecoverStale());
  }

  const coachOwner: CoachOwner | null = current ? {
    visibleNodeId: `instruction:${current.id}`,
    canonicalEntityId: current.id,
    kind: "instruction_step",
    taskId: current.task ? current.id : null,
    taskVersion: current.task ? current.attemptCount + 1 : null
  } : plan.status === "complete" ? {
    visibleNodeId: `plan:${plan.id}:complete`,
    canonicalEntityId: plan.id,
    kind: "decision",
    taskId: null,
    taskVersion: null
  } : null;
  const coachPanel = coachOwner ? <CoachPanel studyId={plan.studyId} studyVersion={plan.studyVersion} csrfToken={props.csrfToken} objectiveId={plan.objectiveId} owner={coachOwner} initialExchanges={props.initialCoachExchanges ?? []} disabled={pending !== null} disabledReason={pending ? "Finish the current operation before asking about this node." : null} responsePlacement={view === "flow" ? "connected_node" : "inline"} onCommitted={recoverAfterCoaching} /> : null;

  const simulationActivity = current?.task ? <Suspense fallback={<p className="simulation-loading" role="status">Loading the trusted interactive runtime...</p>}><SimulationActivity key={current.id} initialActivity={current.simulation ?? null} studyId={plan.studyId} planId={plan.id} stepId={current.id} expectedStudyVersion={plan.studyVersion} csrfToken={props.csrfToken} disabled={pending !== null} onUseAnalysis={setResponse} /></Suspense> : null;

  const currentControls = current ? (
    <StepActions
      step={current}
      response={response}
      onResponse={setResponse}
      onSubmit={(event) => void completeStep(event)}
      onContinue={() => void completeStep()}
      onSupport={(direction) => void support(direction)}
      confirmReveal={confirmReveal}
      onRequestReveal={() => setConfirmReveal(true)}
      onCancelReveal={() => setConfirmReveal(false)}
      onConfirmReveal={() => void revealSource()}
      pending={pending !== null}
      showPrimaryAction={view !== "flow"}
    />
  ) : null;

  const routeCompletePanel = (
    <div className="route-complete"><p className="plate-number">Instructional route complete</p><h2 ref={focusFlowTitle} id="route-complete-title" tabIndex={-1}>Ready for an evidence checkpoint.</h2><p>This route has reached fresh practice and the original transfer destination. The checkpoint now builds sequential items only from unresolved evidence facets; no status claim exists until the server-owned evidence contract is satisfied.</p>{coachPanel}{view !== "flow" ? <div className="workspace-actions split"><button className="text-button" type="button" onClick={props.onReviseSource}>Revise the source instead</button><button className="primary-action" type="button" disabled={pending !== null} onClick={() => void beginAssessment()}>Begin evidence checkpoint <span aria-hidden="true">↗</span></button></div> : null}</div>
  );
  const pausedPanel = (
    <div className="paused-route"><h2 ref={focusFlowTitle} id="instruction-paused-title" tabIndex={-1}>Study paused at a durable waypoint.</h2><p>Your current step, support level, and attempts remain in local persistence.</p>{view !== "flow" ? <button className="secondary-action" type="button" onClick={() => void lifecycle("resume")}>Resume study</button> : null}</div>
  );
  const activeStepPanel = current ? (
    <div className="flow-step-panel">
      <StepContent step={current} titleRef={focusFlowTitle} learnerFocused />
      {simulationActivity}
      {current.task ? currentControls : null}
      {feedback?.stepId === current.id ? <FeedbackPanel feedback={feedback.value} /> : null}
      {solution ? <div className="revealed-solution" role="note"><p className="plate-number">Explicitly revealed source solution</p><p>{solution}</p><strong>Later work on this source is practice, not independent evidence.</strong></div> : null}
      {coachPanel}
    </div>
  ) : null;
  const flowPanel = plan.status === "complete" ? routeCompletePanel : plan.status === "paused" || plan.status === "enough_for_now" ? pausedPanel : activeStepPanel;
  const flowPanelWithResources = flowPanel;
  const flowFooter = plan.status === "active" ? (
    <div className="flow-active-actions">
      <button className="text-button" type="button" onClick={() => void lifecycle("pause")} disabled={pending !== null}>Pause</button>
      {plan.route === "quantitative_procedural" && current && !current.task ? <button className="text-button" type="button" onClick={() => void differentExample()} disabled={pending !== null}>Show another example</button> : null}
      {current?.task ? <button className="primary-action flow-footer-primary" type="submit" form={`instruction-response-form-${current.id}`} disabled={pending !== null || !response.trim()}>Use this response <span aria-hidden="true">↗</span></button> : current ? <button className="primary-action flow-footer-primary" type="button" onClick={() => void completeStep()} disabled={pending !== null}>Continue <span aria-hidden="true">↗</span></button> : null}
    </div>
  ) : plan.status === "complete" ? (
    <div className="flow-active-actions">
      <button className="text-button" type="button" onClick={props.onReviseSource}>Revise the source instead</button>
      <button className="primary-action flow-footer-primary" type="button" disabled={pending !== null} onClick={() => void beginAssessment()}>Begin evidence checkpoint <span aria-hidden="true">↗</span></button>
    </div>
  ) : plan.status === "paused" || plan.status === "enough_for_now" ? (
    <div className="flow-active-actions"><button className="primary-action flow-footer-primary" type="button" disabled={pending !== null} onClick={() => void lifecycle("resume")}>Resume study <span aria-hidden="true">↗</span></button></div>
  ) : null;

  return (
    <section className="instruction-workspace" aria-labelledby={view === "atlas" ? undefined : "instruction-title"} data-presentation-route={props.selectedRoute} data-projection={view}>
      {view !== "atlas" ? props.providerStatus : null}
      {instructionPro ? <AccessibleDialog className="pro-confirmation-dialog" eyebrow="One exact provider call" title={`Confirm Pro ${instructionPro.challenge.operationKind.replaceAll("_", " ")}`} description={<p>Run this persisted job with <strong>{instructionPro.challenge.model}</strong>, <strong>{instructionPro.challenge.effort}</strong> effort, in <strong>Pro</strong> mode. The nonce applies only to this exact source version and request.</p>} pending={pending !== null} onClose={() => setInstructionPro(null)}><p className="field-help">Job {instructionPro.challenge.jobId.slice(0, 8)} remains paused if you close this dialog.</p><div className="workspace-actions"><button className="text-button" type="button" disabled={pending !== null} onClick={() => setInstructionPro(null)}>Not now</button><button type="button" disabled={pending !== null} onClick={() => void confirmInstructionOperation()}>Confirm exact job</button></div></AccessibleDialog> : null}
      {assessmentPro ? <AccessibleDialog className="pro-confirmation-dialog" eyebrow="One exact provider call" title="Confirm Pro assessment-item generation" description={<p>Generate a private, preflighted pool of fresh checkpoint items with <strong>{assessmentPro.challenge.model}</strong>, <strong>{assessmentPro.challenge.effort}</strong> effort, in <strong>Pro</strong> mode. The server validates every item and retains authority over evidence state.</p>} pending={pending !== null} onClose={() => setAssessmentPro(null)}><p className="field-help">This confirmation is short-lived, single-use, and bound to persisted job {assessmentPro.challenge.jobId.slice(0, 8)} and its exact source version.</p><div className="workspace-actions"><button className="text-button" type="button" disabled={pending !== null} onClick={() => setAssessmentPro(null)}>Not now</button><button type="button" disabled={pending !== null} onClick={() => void confirmAssessmentGeneration()}>Confirm exact job</button></div></AccessibleDialog> : null}
      {view !== "atlas" ? <header className="instruction-header">
        <div><p className="eyebrow">Instructional field route</p><h1 id="instruction-title" ref={titleRef} tabIndex={-1}>{plan.title}</h1><p>{plan.routeBasis}</p></div>
        <ViewControl selected={view === "flow" ? "flow" : view === "outline" ? "outline" : "classic"} disabled={pending !== null} onChange={(next) => void selectView(next)} />
      </header> : null}

      {view !== "atlas" ? <div className="instruction-toolbar">
        <span><strong>{plan.steps.filter((step) => step.status === "complete").length}</strong> of {plan.steps.length} waypoints complete</span>
        <div>
          {plan.status === "active" ? <><button className="text-button" type="button" onClick={() => void lifecycle("pause")}>Pause</button><button className="text-button" type="button" onClick={() => void lifecycle("enough_for_now")}>Enough for now</button></> : null}
          {plan.status === "paused" || plan.status === "enough_for_now" ? <span className="paused-label">Paused locally</span> : null}
          {plan.status === "active" && plan.route === "quantitative_procedural" && current && !current.task ? <button className="text-button" type="button" onClick={() => void differentExample()} disabled={pending !== null}>Different example</button> : null}
          {plan.status === "active" && current && current.kind !== "independent_practice" && current.kind !== "transfer_destination" ? <button className="secondary-action" type="button" onClick={() => void challenge()}>Challenge me</button> : null}
        </div>
      </div> : null}

      {view !== "atlas" ? <div className="instruction-live" aria-live="polite">
        {pending && pending !== "Preparing a different analogous example" ? <span><i className="status-pulse" aria-hidden="true" />{pending}… <button className="text-button" type="button" onClick={() => abortRef.current?.abort()}>Cancel</button></span> : null}
        {error ? <span className="instruction-error" role="alert">{error} {retryRef.current ? <button className="text-button" type="button" onClick={() => void retryRef.current?.()}>Retry last action</button> : null}</span> : null}
      </div> : null}

      {view === "classic" && feedback && feedback.stepId !== current?.id && plan.status !== "complete" ? <div className="previous-step-feedback"><p className="plate-number">Feedback from the previous response</p><FeedbackPanel feedback={feedback.value} /></div> : null}

      {view === "atlas" ? (
        <Suspense fallback={<div className="atlas-overview-loading" role="status">Loading Atlas Overview…</div>}>
          <AtlasOverview studyId={plan.studyId} studyVersion={plan.studyVersion} csrfToken={props.csrfToken} reducedMotion={props.reducedMotion ?? false} returnView={atlasReturnView} onViewChange={(next) => void selectView(next)} viewDisabled={pending !== null} />
        </Suspense>
      ) : view === "flow" && flowPanel ? (
        <FlowJourney studyId={plan.studyId} studyVersion={plan.studyVersion} reducedMotion={props.reducedMotion ?? false} activePanel={flowPanelWithResources} activePanelEntityId={current?.id ?? plan.id} activeFooter={flowFooter} focusTargetId={flowFocusTargetId} onViewChange={(next) => void selectView(next)} viewDisabled={pending !== null} />
      ) : plan.status === "complete" ? (
        routeCompletePanel
      ) : plan.status === "paused" || plan.status === "enough_for_now" ? (
        <div className="paused-route"><h2>Study paused at a durable waypoint.</h2><p>Your current step, support level, and attempts remain in local persistence.</p><button className="secondary-action" type="button" onClick={() => void lifecycle("resume")}>Resume study</button></div>
      ) : view === "classic" && current ? (
        <div className="guided-layout">
          <article className="current-step" aria-labelledby={`step-title-${current.id}`}>
            <StepContent step={current} titleRef={focusCurrentTitle} />
            {simulationActivity}
            {currentControls}
            {feedback?.stepId === current.id ? <FeedbackPanel feedback={feedback.value} /> : null}
            {solution ? <div className="revealed-solution" role="note"><p className="plate-number">Explicitly revealed source solution</p><p>{solution}</p><strong>Later work on this source is practice, not independent evidence.</strong></div> : null}
            {coachPanel}
          </article>
          <aside className="route-context"><p className="plate-number">Current waypoint · {current.sequence} / {plan.steps.length}</p><details open><summary>Why this next?</summary><p>{current.whyNext}</p></details><p className="independence-note">{current.eligibleForIndependentEvidence ? "No support has contaminated this fresh task." : current.task ? "This task is practice at the current support level." : "Reading steps orient the work; they are not evidence."}</p><ol>{plan.steps.map((step) => <li key={step.id} className={`outline-marker ${step.status}`}><span>{step.sequence.toString().padStart(2, "0")}</span>{step.title}</li>)}</ol></aside>
        </div>
      ) : view === "outline" ? (
        <ol className="semantic-outline" aria-label="Complete instructional outline">
          {plan.steps.map((step) => {
            const isCurrent = step.id === plan.currentStepId;
            return <li key={step.id} className={`outline-step ${step.status}`}><details open={isCurrent || step.status === "complete"}><summary><span>{step.sequence.toString().padStart(2, "0")}</span><strong>{step.title}</strong><em>{step.status.replaceAll("_", " ")}</em></summary>{step.status === "locked" ? <p className="locked-note">Opens after the current waypoint.</p> : <div className="outline-step-body"><StepContent step={step} compact {...(isCurrent ? { titleRef: focusCurrentTitle } : {})} />{isCurrent ? simulationActivity : null}{isCurrent ? currentControls : null}{feedback?.stepId === step.id ? <FeedbackPanel feedback={feedback.value} /> : null}{isCurrent && solution ? <div className="revealed-solution" role="note"><p>{solution}</p><strong>Later work on this source is practice, not independent evidence.</strong></div> : null}{isCurrent ? coachPanel : null}</div>}</details></li>;
          })}
        </ol>
      ) : null}
      {view !== "flow" && view !== "atlas" ? props.resourceExplorer : null}
    </section>
  );
}

function studyViewFromPreference(route: PresentationRoute, projection?: PresentationProjection): StudyView {
  if (projection === "atlas_overview") return "atlas";
  if (projection === "outline") return "outline";
  return route === "flow" ? "flow" : "classic";
}

function StepContent({ step, compact = false, learnerFocused = false, titleRef }: { step: PublicInstructionStep; compact?: boolean; learnerFocused?: boolean; titleRef?: RefCallback<HTMLHeadingElement> }) {
  const activeExample = step.differentExamples.at(-1) ?? null;
  const visibleContent = activeExample?.content ?? step.content;
  const purpose = activeExample?.purpose ?? step.purpose;
  return <>{learnerFocused ? null : <p className="plate-number">{step.kind.replaceAll("_", " ")} · waypoint {step.sequence}</p>}<h2 ref={titleRef} id={`step-title-${step.id}`} tabIndex={-1}>{learnerFocused ? learnerStepTitle(step.kind) : step.title}</h2><p className="step-purpose">{purpose}</p>{activeExample ? <p className="different-example-heading"><span>Another example</span><strong>{activeExample.title}</strong></p> : null}<div className={compact ? "step-content compact" : "step-content"} key={activeExample?.artifactId ?? "original-example"}>{visibleContent.map((block, index) => <InstructionBlock key={index} block={block} />)}</div>{step.task ? <div className="task-prompt"><p className="plate-number">{learnerFocused ? "Try this" : "Your task"}</p><p>{step.task.prompt}</p></div> : null}{step.lastFeedback && !activeExample ? <p className="support-note" role="status">{step.lastFeedback}</p> : null}</>;
}

function InstructionBlock({ block }: { block: InstructionContentBlock }) {
  if (block.kind === "paragraph") return <p>{block.text}</p>;
  if (block.kind === "list") return <ul>{block.items.map((item) => <li key={item}>{item}</li>)}</ul>;
  if (block.kind === "math") return <figure className="math-block"><div className="math-expression" role="math" aria-label={block.spokenLabel}>{block.expression}</div><figcaption>{block.spokenLabel}</figcaption></figure>;
  if (block.kind === "analogy") return <section className="analogy-block"><span>Picture it</span><h3>{block.title}</h3><p>{block.familiarSituation}</p><p className="analogy-connection">{block.conceptConnection}</p><small>{block.boundary}</small></section>;
  if (block.kind === "diagram") return <DiagramBlock block={block} />;
  return <figure className="representation-block"><strong>{block.title}</strong><p aria-hidden="true">{block.description}</p><figcaption>{block.textAlternative}</figcaption></figure>;
}

function DiagramBlock({ block }: { block: Extract<InstructionContentBlock, { kind: "diagram" }> }) {
  const groupedAverage = isGroupedAverageDiagram(block.items);
  const semanticSequence = block.items.some((item) => item.visual?.relationToNext && item.visual.relationToNext !== "none");
  const useSketch = semanticSequence || groupedAverage;
  const context = `${block.title} ${block.caption} ${block.items.map((item) => `${item.label} ${item.detail}`).join(" ")}`;
  return <figure className="learning-diagram"><strong>{block.title}</strong>{useSketch ? <div className="learning-diagram-sketch" aria-hidden="true">{block.items.map((item, index) => <div className="learning-diagram-item" data-relation={diagramRelation(item, index, groupedAverage)} key={`${item.label}-${index}`}><DiagramPictogram item={item} context={context} count={item.visual?.quantity ?? diagramSymbolCount(block.items, index)} collection={groupedAverage} result={index === block.items.length - 1} /><strong>{item.label}</strong><small className={diagramFeatureClass(item)}>{item.detail}</small></div>)}</div> : <div className="learning-diagram-track" aria-hidden="true">{block.items.map((item, index) => <div className="learning-diagram-card" key={`${item.label}-${index}`}><DiagramPictogram item={item} context={context} count={item.visual?.quantity ?? 3} compact result={index === block.items.length - 1} /><div><strong>{item.label}</strong><small className={diagramFeatureClass(item)}>{item.detail}</small></div></div>)}</div>}<p className="learning-diagram-caption" aria-hidden="true">{block.caption}</p><figcaption className="sr-only">{block.textAlternative}</figcaption></figure>;
}

type DiagramItem = Extract<InstructionContentBlock, { kind: "diagram" }>["items"][number];
type DiagramSubject = "fruit" | "atom" | "liquid" | "gas" | "cell" | "plant" | "animal" | "wave" | "motion" | "circuit" | "magnet" | "planet" | "geometry" | "data" | "generic";
type DiagramFeature = "mass" | "time" | "temperature" | "distance" | "volume" | "percentage" | "force";

function DiagramPictogram({ item, context, count, collection = false, compact = false, result = false }: { item: DiagramItem; context: string; count: number; collection?: boolean; compact?: boolean; result?: boolean }) {
  const subject = diagramSubject(item, context);
  const hasContainer = item.visual ? item.visual.container === "vessel" : collection;
  const container = item.visual?.container ?? (collection ? "group" : "none");
  return <div className={`diagram-pictogram subject-${subject} container-${container}${hasContainer ? " collection" : ""}${compact ? " compact" : ""}${result ? " result" : ""}`}><span className="diagram-symbols">{Array.from({ length: count }, (_, symbol) => <i key={symbol} />)}</span></div>;
}

function diagramSubject(item: DiagramItem, context: string): DiagramSubject {
  if (item.visual) return visualSubject(item.visual.subject);
  const own = `${item.label} ${item.detail}`.toLowerCase();
  return detectDiagramSubject(own) ?? detectDiagramSubject(context.toLowerCase()) ?? "generic";
}

function visualSubject(subject: NonNullable<DiagramItem["visual"]>["subject"]): DiagramSubject {
  if (subject === "fruit") return "fruit";
  if (subject === "particle" || subject === "atom" || subject === "molecule" || subject === "charge") return "atom";
  if (subject === "cell" || subject === "organism") return "cell";
  if (subject === "plant") return "plant";
  if (subject === "animal") return "animal";
  if (subject === "liquid") return "liquid";
  if (subject === "gas") return "gas";
  if (subject === "wave" || subject === "ray" || subject === "vector") return "wave";
  if (subject === "motion_object") return "motion";
  if (subject === "circuit") return "circuit";
  if (subject === "magnet") return "magnet";
  if (subject === "planet" || subject === "terrain") return "planet";
  if (subject === "number" || subject === "fraction" || subject === "angle" || subject === "shape_2d" || subject === "solid_3d") return "geometry";
  if (subject === "graph" || subject === "table") return "data";
  return "generic";
}

function detectDiagramSubject(text: string): DiagramSubject | null {
  if (/\b(?:apple|fruit|orange|berry|pear)\b/.test(text)) return "fruit";
  if (/\b(?:atom|isotope|electron|proton|nucleus|molecule)\b/.test(text)) return "atom";
  if (/\b(?:water|liquid|drop|solution|fluid|rain)\b/.test(text)) return "liquid";
  if (/\b(?:cell|bacteria|organism|membrane|tissue)\b/.test(text)) return "cell";
  if (/\b(?:move|motion|speed|velocity|travel|cart|car|ball)\b/.test(text)) return "motion";
  return null;
}

function diagramFeatureClass(item: DiagramItem): string | undefined {
  const feature = item.visual ? (item.visual.feature === "none" ? null : item.visual.feature) : diagramFeature(item.detail);
  return feature ? `diagram-feature feature-${feature}` : undefined;
}

function diagramRelation(item: DiagramItem, index: number, groupedAverage: boolean): string {
  if (item.visual) return item.visual.relationToNext;
  if (!groupedAverage) return "none";
  return index === 0 ? "plus" : index === 1 ? "arrow" : "none";
}

function diagramFeature(text: string): DiagramFeature | null {
  if (/\b(?:mass|weight|grams?|kilograms?|kg)\b|\d\s*g\b/i.test(text)) return "mass";
  if (/\b(?:time|seconds?|minutes?|hours?)\b/i.test(text)) return "time";
  if (/\b(?:temperature|degrees?|celsius|kelvin|fahrenheit)\b|°/i.test(text)) return "temperature";
  if (/\b(?:distance|length|meters?|metres?|centimeters?|centimetres?|kilometers?|kilometres?|miles?)\b/i.test(text)) return "distance";
  if (/\b(?:volume|liters?|litres?|milliliters?|millilitres?)\b/i.test(text)) return "volume";
  if (/\b(?:percent|percentage|abundance)\b|%/i.test(text)) return "percentage";
  if (/\b(?:force|newtons?|push|pull)\b/i.test(text)) return "force";
  return null;
}

function learnerStepTitle(kind: PublicInstructionStep["kind"]): string {
  if (kind === "orientation") return "Let’s start here";
  if (kind === "concept_model" || kind === "annotated_representation") return "See the idea";
  if (kind === "worked_example") return "Watch one example";
  if (kind === "guided_completion" || kind === "faded_practice") return "Try one step";
  if (kind === "independent_practice") return "Now you try";
  if (kind === "transfer_destination") return "Back to your question";
  return "Think it through";
}

function diagramSymbolCount(items: ReadonlyArray<DiagramItem>, index: number): number {
  if (index === items.length - 1) return 6;
  const values = items.map((item) => Number.parseInt(item.label.match(/\d+/)?.[0] ?? "", 10));
  const current = values[index] ?? Number.NaN;
  const maximum = Math.max(...values.filter(Number.isFinite));
  if (!Number.isFinite(current) || !Number.isFinite(maximum) || maximum <= 0) return 3;
  return Math.max(2, Math.round((current / maximum) * 6));
}

function isGroupedAverageDiagram(items: ReadonlyArray<{ label: string; detail: string }>): boolean {
  if (items.length !== 3) return false;
  const [firstGroup, secondGroup, result] = items;
  return /\d/.test(firstGroup?.label ?? "")
    && /\d/.test(secondGroup?.label ?? "")
    && /\beach\b/i.test(`${firstGroup?.detail ?? ""} ${secondGroup?.detail ?? ""}`)
    && /\b(?:average|mean)\b/i.test(`${result?.label ?? ""} ${result?.detail ?? ""}`);
}

function StepActions(props: {
  step: PublicInstructionStep; response: string; onResponse: (value: string) => void; onSubmit: (event: FormEvent) => void; onContinue: () => void;
  onSupport: (direction: "more" | "less") => void; confirmReveal: boolean; onRequestReveal: () => void; onCancelReveal: () => void; onConfirmReveal: () => void; pending: boolean;
  showPrimaryAction: boolean;
}) {
  if (!props.step.task) return <div className="step-actions"><button className="primary-action" type="button" onClick={props.onContinue} disabled={props.pending}>Continue <span aria-hidden="true">↗</span></button></div>;
  return <form id={`instruction-response-form-${props.step.id}`} className="response-form" onSubmit={props.onSubmit}>
    <label htmlFor={`response-${props.step.id}`}>{props.step.task.inputMode === "math_text" ? "Math or plain-text response" : "Your response"}</label>
    <textarea id={`response-${props.step.id}`} value={props.response} onChange={(event) => props.onResponse(event.target.value)} rows={6} required placeholder={props.step.task.inputMode === "math_text" ? "Plain text is accepted: use ^ for powers and / for fractions if helpful." : "Write enough reasoning to make your starting point visible."} />
    <div className="support-row"><span>Support: <strong>{supportLabel(props.step.assistanceLevel)}</strong></span><button className="text-button" type="button" disabled={props.pending || props.step.assistanceLevel === "independent"} onClick={() => props.onSupport("less")}>Less support</button><button className="text-button" type="button" disabled={props.pending || props.step.assistanceLevel === "worked_step" || props.step.assistanceLevel === "solution_exposed"} onClick={() => props.onSupport("more")}>More support</button></div>
    {props.step.task.sourceQuestion && !props.step.task.solutionRevealed ? <div className="solution-boundary">{props.confirmReveal ? <><p><strong>Generate and reveal the complete source solution?</strong> Any later response to this source will be contaminated practice; a fresh task is required before decisive evidence.</p><button className="text-button" type="button" onClick={props.onCancelReveal}>Keep it hidden</button><button className="secondary-action" type="button" onClick={props.onConfirmReveal}>Generate, reveal, and mark exposure</button></> : <button className="text-button" type="button" onClick={props.onRequestReveal}>Generate the complete source solution</button>}</div> : null}
    {props.showPrimaryAction ? <div className="step-actions"><button className="primary-action" type="submit" disabled={props.pending || !props.response.trim()}>Use this response <span aria-hidden="true">↗</span></button></div> : null}
  </form>;
}

function FeedbackPanel({ feedback }: { feedback: InstructionFeedback }) {
  return <section className="practice-feedback" aria-labelledby="feedback-title"><p className="plate-number">Practice feedback · not a status claim</p><h3 id="feedback-title">Smallest useful next move</h3><p>{feedback.preserved}</p>{feedback.exactMismatch ? <p><strong>Mismatch:</strong> {feedback.exactMismatch}</p> : null}<p><strong>Cue:</strong> {feedback.smallestUsefulCue}</p><p>{feedback.revisionInvitation}</p><small>{feedback.eligibleForIndependentEvidence ? "This response remained independent practice." : "Support or exposure means this response cannot serve as decisive independent evidence."}</small></section>;
}

async function instructionApi<T>(url: string, csrfToken: string, body: unknown, signal: AbortSignal): Promise<T> {
  const response = await fetchWithCsrfRecovery(url, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }, csrfToken);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "The local server could not complete this instructional action.");
  }
  return response.json() as Promise<T>;
}

function supportLabel(level: PublicInstructionStep["assistanceLevel"]): ReactNode {
  if (level === "prompt_only") return "neutral clarification";
  if (level === "strategy_hint") return "strategy cue";
  if (level === "worked_step") return "worked step";
  if (level === "solution_exposed") return "solution exposed";
  return "independent";
}
