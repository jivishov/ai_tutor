import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type ComponentPropsWithoutRef, type FormEvent } from "react";
import { createDefaultPresentationPreference, type ConfirmedIntake, type CropRegion, type DiagnosticState, type DueReview, type PresentationPreference, type PresentationProjection, type PresentationRoute, type PublicAssessmentSession, type PublicAttachmentRef, type PublicInstructionPlan, type PublicProviderAuthorizationChallenge, type PublicResourceCollection, type PublicSourceRevision, type PublicStudyRecovery, type ResourceCollectionResponse } from "@atlas/contracts";
import { InstructionWorkspace } from "./InstructionWorkspace.js";
import { AssessmentWorkspace } from "./AssessmentWorkspace.js";
import { FlowJourney } from "./FlowJourney.js";
import { ViewControl, type StudyView } from "./ViewControl.js";
import { ProviderJobStatus } from "./ProviderJobStatus.js";
import { useStudyEventSource } from "./useStudyEventSource.js";
import { AccessibleDialog } from "./AccessibleDialog.js";
import { ResourceExplorer, type ResourceExplorerRequest } from "./resource-explorer.js";
import { resourceCommandForCollection, resourceCommandMatchesCollection, type ResourceCommand } from "./resource-command.js";
import { shouldApplyStudySnapshot } from "./study-sync.js";
import { fetchWithCsrfRecovery } from "./csrf-fetch.js";

const AtlasOverview = lazy(async () => ({ default: (await import("./AtlasOverview.js")).AtlasOverview }));

type Bootstrap = { csrfToken: string; studyId: string; studyVersion: number; recovery?: PublicStudyRecovery };
type SourceKind = "text" | "screenshot";
type SubmitResult = { studyId: string; studyVersion: number; sourceRevision: PublicSourceRevision };
type ApiFailure = { code?: string; message?: string; field?: string; challenge?: PublicProviderAuthorizationChallenge; issues?: Array<{ field: string; message: string }> };
type ConfirmSourceCommand = { commandId: string; expectedStudyVersion: number; sourceRevisionId: string; confirmedTranscription: string; confirmedQuestion: string; learnerGoal: string; selectedCandidateId: string | null; courseContext: string | null };
type DiagnosticCommand = { commandId: string; expectedStudyVersion: number; kind: "response" | "not_sure" | "skip"; response: string | null };
type DiagnosticProbeCommand = { commandId: string; expectedStudyVersion: number };
type InstructionCommand = { commandId: string; expectedStudyVersion: number };

const emptyCrop: CropRegion = { top: 0, right: 0, bottom: 0, left: 0 };
const acceptedScreenshotTypes = ["image/png", "image/jpeg", "image/webp"] as const;
const acceptedScreenshotTypeSet = new Set<string>(acceptedScreenshotTypes);

function resizeTextareaToContent(textarea: HTMLTextAreaElement | null) {
  if (!textarea) return;
  textarea.style.height = "0px";
  textarea.style.height = `${textarea.scrollHeight + 2}px`;
}

function AutoGrowingTextarea({ className, value, ...props }: ComponentPropsWithoutRef<"textarea">) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    resizeTextareaToContent(textareaRef.current);
  }, [value]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === "undefined") return undefined;
    let observedWidth = textarea.getBoundingClientRect().width;
    const resizeObserver = new ResizeObserver(([entry]) => {
      const nextWidth = entry?.contentRect.width ?? observedWidth;
      if (Math.abs(nextWidth - observedWidth) < 0.5) return;
      observedWidth = nextWidth;
      resizeTextareaToContent(textarea);
    });
    resizeObserver.observe(textarea);
    return () => resizeObserver.disconnect();
  }, []);

  return <textarea {...props} ref={textareaRef} value={value} className={["auto-growing-textarea", className].filter(Boolean).join(" ")} />;
}

export function LearningWorkspace({ onExit, resumeStudyId, onWorkspaceModeChange, onStudyReady }: {
  onExit: () => void;
  resumeStudyId?: string | undefined;
  onWorkspaceModeChange: (mode: "standard" | "flow" | "atlas") => void;
  onStudyReady: (study: { studyId: string; csrfToken: string }) => void;
}) {
  const bootstrapRef = useRef<Promise<Bootstrap> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingController = useRef<AbortController | null>(null);
  const analysisCommand = useRef<{ commandId: string; expectedStudyVersion: number } | null>(null);
  const delayedReviewCommand = useRef<{ commandId: string; expectedStudyVersion: number } | null>(null);
  const confirmSourceCommand = useRef<ConfirmSourceCommand | null>(null);
  const diagnosticCommand = useRef<DiagnosticCommand | null>(null);
  const diagnosticProbeCommand = useRef<DiagnosticProbeCommand | null>(null);
  const instructionCommand = useRef<InstructionCommand | null>(null);
  const automaticInstructionKey = useRef<string | null>(null);
  const beginInstructionRef = useRef<(() => Promise<void>) | null>(null);
  const resourceCommand = useRef<ResourceCommand | null>(null);
  const resourceController = useRef<AbortController | null>(null);
  const resourceObjectiveId = useRef<string | null>(null);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [phase, setPhase] = useState<"intake" | "confirmation" | "route_selection" | "diagnostic" | "instruction" | "assessment">("intake");
  const [sourceKind, setSourceKind] = useState<SourceKind>("text");
  const [sourceText, setSourceText] = useState("");
  const [attachment, setAttachment] = useState<PublicAttachmentRef | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [crop, setCrop] = useState<CropRegion>(emptyCrop);
  const [sourceRevision, setSourceRevision] = useState<PublicSourceRevision | null>(null);
  const [transcription, setTranscription] = useState("");
  const [selectedCandidateId, setSelectedCandidateId] = useState("");
  const [confirmedQuestion, setConfirmedQuestion] = useState("");
  const [learnerGoal, setLearnerGoal] = useState("");
  const [courseContext, setCourseContext] = useState("");
  const [confirmed, setConfirmed] = useState<ConfirmedIntake | null>(null);
  const [diagnostic, setDiagnostic] = useState<DiagnosticState | null>(null);
  const [diagnosticDrafts, setDiagnosticDrafts] = useState<Record<string, string>>({});
  const [instructionPlan, setInstructionPlan] = useState<PublicInstructionPlan | null>(null);
  const [assessmentSession, setAssessmentSession] = useState<PublicAssessmentSession | null>(null);
  const [dueReview, setDueReview] = useState<DueReview | null>(null);
  const [resourceCollection, setResourceCollection] = useState<PublicResourceCollection | null>(null);
  const [resourceChallenge, setResourceChallenge] = useState<PublicProviderAuthorizationChallenge | null>(null);
  const [resourcePending, setResourcePending] = useState(false);
  const [presentationPreference, setPresentationPreference] = useState<PresentationPreference | null>(null);
  const [presentationRevision, setPresentationRevision] = useState(0);
  const [diagnosticView, setDiagnosticView] = useState<StudyView>("classic");
  const [atlasReturnView, setAtlasReturnView] = useState<Exclude<StudyView, "atlas">>("classic");
  const [instructionRecovery, setInstructionRecovery] = useState<"failed" | "retrying" | null>(null);
  const [instructionAutoAdvancePaused, setInstructionAutoAdvancePaused] = useState(false);
  const [pending, setPending] = useState<"bootstrap" | "attachment" | "analysis" | "confirmation" | "presentation" | "diagnostic" | null>("bootstrap");
  const [, setMessage] = useState("Preparing a private local study…");
  const [error, setError] = useState<string | null>(null);
  const [proAuthorization, setProAuthorization] = useState<{ challenge: PublicProviderAuthorizationChallenge; resume: "analysis" | "confirm_source" | "diagnostic_probe" | "diagnostic" | "instruction" | "delayed_review" } | null>(null);
  const sync = useStudyEventSource(bootstrap?.studyId ?? null);
  const independentAssessmentResponsePending = assessmentSession?.items.find((item) => item.id === assessmentSession.currentItemId)?.eligibleForIndependentEvidence === true;

  useEffect(() => {
    const recovered = sync.snapshot?.recovery;
    const currentVersion = bootstrap?.studyVersion;
    const snapshotPresentationRevision = sync.snapshot?.presentationRevision;
    if (!recovered || currentVersion === undefined || snapshotPresentationRevision === undefined
      || !shouldApplyStudySnapshot(recovered.studyVersion, snapshotPresentationRevision, currentVersion, presentationRevision)) return;
    setBootstrap((current) => current ? { ...current, studyVersion: recovered.studyVersion, recovery: recovered } : current);
    setSourceRevision(recovered.sourceRevision);
    setDiagnostic(recovered.diagnostic);
    setInstructionPlan(recovered.instructionPlan);
    setAssessmentSession(recovered.assessment);
    setDueReview(recovered.dueReview);
    setResourceCollection(recovered.resourceCollection ?? null);
    setPresentationPreference(sync.snapshot?.presentationPreference ?? recovered.presentationPreference);
    setPresentationRevision(sync.snapshot?.presentationRevision ?? recovered.presentationRevision);
    setPhase(recovered.phase);
  }, [sync.snapshot, bootstrap?.studyVersion, presentationRevision]);

  useEffect(() => {
    if (!presentationPreference || phase !== "diagnostic") return;
    setDiagnosticView(studyViewFromPreference(presentationPreference));
  }, [phase, presentationPreference]);

  useEffect(() => {
    if (phase !== "diagnostic" || !bootstrap || !diagnostic || diagnostic.status === "awaiting_response"
      || pending !== null || instructionPlan || instructionRecovery || instructionAutoAdvancePaused || proAuthorization) return;
    const key = `${diagnostic.id}:${bootstrap.studyVersion}`;
    if (automaticInstructionKey.current === key) return;
    automaticInstructionKey.current = key;
    void beginInstructionRef.current?.();
  }, [bootstrap, diagnostic, instructionAutoAdvancePaused, instructionPlan, instructionRecovery, pending, phase, proAuthorization]);

  useEffect(() => {
    let active = true;
    bootstrapRef.current ??= bootstrapStudy(resumeStudyId);
    void bootstrapRef.current.then((result) => {
      if (!active) return;
      setBootstrap(result);
      onStudyReady({ studyId: result.studyId, csrfToken: result.csrfToken });
      if (result.recovery) {
        const recovered = result.recovery;
        setSourceRevision(recovered.sourceRevision);
        setDiagnostic(recovered.diagnostic);
        setInstructionPlan(recovered.instructionPlan);
        setAssessmentSession(recovered.assessment);
        setDueReview(recovered.dueReview);
        setResourceCollection(recovered.resourceCollection ?? null);
        setPresentationPreference(recovered.presentationPreference);
        setPresentationRevision(recovered.presentationRevision);
        setDiagnosticView(studyViewFromPreference(recovered.presentationPreference));
        if (recovered.presentationPreference?.selectedProjection === "atlas_overview") setAtlasReturnView(recovered.presentationPreference.selectedRoute === "flow" ? "flow" : "classic");
        setPhase(recovered.phase);
        if (recovered.sourceRevision) {
          setSourceKind(recovered.sourceRevision.sourceKind);
          setSourceText(recovered.sourceRevision.sourceText ?? "");
          setAttachment(recovered.sourceRevision.attachment);
          setCrop(recovered.sourceRevision.crop ?? emptyCrop);
        }
        if (recovered.sourceRevision?.analysis) {
          setTranscription(recovered.sourceRevision.analysis.transcription);
          setConfirmedQuestion(recovered.sourceRevision.selectedQuestion ?? recovered.sourceRevision.analysis.questionCandidates[0]?.question ?? "");
          setLearnerGoal(recovered.sourceRevision.learnerGoal ?? "Continue this confirmed learning goal.");
          setSelectedCandidateId(recovered.sourceRevision.analysis.questionCandidates.find((candidate) => candidate.question === recovered.sourceRevision?.selectedQuestion)?.id ?? "");
        }
        if (recovered.sourceRevision && recovered.diagnostic && recovered.objectives.length) {
          setConfirmed({ studyId: recovered.studyId, studyVersion: recovered.studyVersion, sourceRevision: recovered.sourceRevision, objectives: recovered.objectives.map((objective) => objective.contract), diagnostic: recovered.diagnostic });
        }
        setMessage(recovered.dueReview ? `${recovered.dueReview.statusLabel}. Open the fresh independent check when you are ready.` : recovered.recovery.unknownProviderOutcomeRequiresAction ? "A provider outcome is still unknown. No automatic retry will occur; review the restored study before choosing another paid action." : "Restored from canonical local study data.");
      }
      setPending(null);
    }).catch((reason: unknown) => {
      if (!active) return;
      setPending(null);
      setError(errorMessage(reason));
    });
    return () => { active = false; pendingController.current?.abort(); resourceController.current?.abort(); };
  }, [onStudyReady, resumeStudyId]);

  useEffect(() => {
    if (!bootstrap || resourceCollection || independentAssessmentResponsePending || !["instruction", "assessment"].includes(phase)) return;
    let active = true;
    void api<PublicResourceCollection | null>(`/api/studies/${bootstrap.studyId}/resources`).then((collection) => {
      if (active) setResourceCollection(collection);
    }).catch(() => { /* Optional resources never block the active learning workspace. */ });
    return () => { active = false; };
  }, [bootstrap, independentAssessmentResponsePending, phase, resourceCollection]);

  useEffect(() => {
    const nextObjectiveId = resourceCollection?.objectiveId ?? null;
    const previousObjectiveId = resourceObjectiveId.current;
    resourceObjectiveId.current = nextObjectiveId;
    if (previousObjectiveId === null || previousObjectiveId === nextObjectiveId) return;
    resourceController.current?.abort();
    resourceController.current = null;
    resourceCommand.current = null;
    setResourceChallenge(null);
    setResourcePending(false);
  }, [resourceCollection?.objectiveId]);

  useEffect(() => {
    if (!independentAssessmentResponsePending) return;
    resourceController.current?.abort();
    resourceController.current = null;
    resourceCommand.current = null;
    setResourceChallenge(null);
    setResourcePending(false);
  }, [independentAssessmentResponsePending]);

  useEffect(() => {
    const workspace = phase === "diagnostic" ? diagnosticView : "standard";
    onWorkspaceModeChange(workspace === "flow" ? "flow" : workspace === "atlas" ? "atlas" : "standard");
    return () => onWorkspaceModeChange("standard");
  }, [diagnosticView, onWorkspaceModeChange, phase]);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const diagnosticResponse = diagnostic ? diagnosticDrafts[diagnostic.id] ?? "" : "";
  function setDiagnosticResponse(value: string): void {
    if (!diagnostic) return;
    setDiagnosticDrafts((current) => ({ ...current, [diagnostic.id]: value }));
  }

  async function stageScreenshot(file: File, source: "chosen" | "pasted"): Promise<void> {
    if (!file || !bootstrap) return;
    setError(null);
    setPending("attachment");
    try {
      if (attachment) await removeScreenshot(false);
      const body = new FormData();
      body.append("file", file);
      const uploaded = await api<PublicAttachmentRef>(`/api/studies/${bootstrap.studyId}/attachment`, { method: "POST", headers: csrfHeader(bootstrap.csrfToken), body });
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(URL.createObjectURL(file));
      setAttachment(uploaded);
      setCrop(emptyCrop);
      setMessage(`${source === "pasted" ? "Pasted screenshot" : "Screenshot"} staged locally. Adjust the crop only if the image includes unrelated material.`);
    } catch (reason) {
      setError(errorMessage(reason));
      if (fileInputRef.current) fileInputRef.current.value = "";
    } finally { setPending(null); }
  }

  async function chooseScreenshot(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    await stageScreenshot(file, "chosen");
  }

  function pasteScreenshot(event: ClipboardEvent<HTMLElement>): void {
    const clipboardImage = Array.from(event.clipboardData.items)
      .find((item) => item.kind === "file" && item.type.startsWith("image/"))
      ?.getAsFile() ?? Array.from(event.clipboardData.files).find((file) => file.type.startsWith("image/"));
    if (!clipboardImage) return;
    event.preventDefault();
    if (!acceptedScreenshotTypeSet.has(clipboardImage.type)) {
      setError("That clipboard image format is not supported. Paste a PNG, JPEG, or WebP screenshot.");
      return;
    }
    void stageScreenshot(clipboardImage, "pasted");
  }

  async function removeScreenshot(clearMessage = true): Promise<void> {
    if (!attachment || !bootstrap) return;
    await api<void>(`/api/studies/${bootstrap.studyId}/attachments/${attachment.id}`, { method: "DELETE", headers: csrfHeader(bootstrap.csrfToken) });
    setAttachment(null);
    setCrop(emptyCrop);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (clearMessage) setMessage("Screenshot removed from local staging.");
  }

  async function analyze(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!bootstrap) return;
    setError(null);
    setPending("analysis");
    setMessage("Persisting the analysis intent before provider work begins…");
    try {
      await runAnalysis();
    } catch (reason) {
      setPending(null);
      setError(errorMessage(reason));
    }
  }

  async function confirmProAndAnalyze(): Promise<void> {
    if (!bootstrap || !proAuthorization) return;
    setError(null);
    setPending("analysis");
    try {
      const pendingAuthorization = proAuthorization;
      setProAuthorization(null);
      if (pendingAuthorization.resume === "analysis") await runAnalysis(pendingAuthorization.challenge.nonce);
      else if (pendingAuthorization.resume === "confirm_source") await runConfirmSource(pendingAuthorization.challenge.nonce);
      else if (pendingAuthorization.resume === "diagnostic_probe") {
        const generated = await generateSubjectSpecificProbe(pendingAuthorization.challenge.nonce);
        if (generated && phase === "route_selection") openDiagnosticRoute(presentationPreference?.selectedRoute ?? "classic");
      }
      else if (pendingAuthorization.resume === "diagnostic") await answerDiagnostic(undefined, pendingAuthorization.challenge.nonce);
      else if (pendingAuthorization.resume === "instruction") await beginInstruction(pendingAuthorization.challenge.nonce);
      else await beginDelayedReview(pendingAuthorization.challenge.nonce);
    } catch (reason) {
      setPending(null);
      setError(errorMessage(reason));
    }
  }

  function cancelProAuthorization(): void {
    if (proAuthorization?.resume === "instruction") setInstructionAutoAdvancePaused(true);
    setProAuthorization(null);
    setMessage("The persisted Pro job remains paused until confirmed or canceled.");
  }

  async function runAnalysis(proConfirmationNonce?: string): Promise<void> {
    if (!bootstrap) return;
    setError(null);
    setPending("analysis");
    setMessage("Reading the source and proposing one bounded route…");
    const controller = new AbortController();
    pendingController.current = controller;
    const command = analysisCommand.current ?? { commandId: crypto.randomUUID(), expectedStudyVersion: bootstrap.studyVersion };
    analysisCommand.current = command;
    try {
      const result = await api<SubmitResult>(`/api/studies/${bootstrap.studyId}/source`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          ...command, sourceKind,
          text: sourceKind === "text" ? sourceText : null,
          attachmentRef: sourceKind === "screenshot" ? attachment?.id ?? null : null,
          sourceAttempt: null,
          crop: sourceKind === "screenshot" ? crop : null,
          ...(proConfirmationNonce ? { proConfirmationNonce } : {})
        })
      });
      analysisCommand.current = null;
      setBootstrap({ ...bootstrap, studyVersion: result.studyVersion });
      setSourceRevision(result.sourceRevision);
      if (result.sourceRevision.analysisStatus === "unsupported") {
        setMessage("This source needs a clearer mathematics or science question before a route can be proposed.");
        setError(result.sourceRevision.analysis?.unsupportedReason ?? "The source is not supported yet.");
        return;
      }
      if (result.sourceRevision.analysisStatus !== "ready" || !result.sourceRevision.analysis) throw new Error(result.sourceRevision.analysisError?.message ?? "Analysis did not finish. Revise the source and try again.");
      const analysis = result.sourceRevision.analysis;
      setTranscription(analysis.transcription);
      const soleCandidate = analysis.questionCandidates.length === 1 ? analysis.questionCandidates[0]! : null;
      setSelectedCandidateId(soleCandidate?.id ?? "");
      setConfirmedQuestion(soleCandidate?.question ?? "");
      setLearnerGoal(soleCandidate?.targetCapability.replace(/^Learner can /, "I want to learn to ").replace(/\.$/, ".") ?? "");
      setCourseContext("");
      setPhase("confirmation");
      setMessage("Check the transcription and destination. Your corrections become the canonical source revision.");
      requestAnimationFrame(() => document.getElementById("confirmation-title")?.focus());
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setProAuthorization({ challenge: reason.failure.challenge, resume: "analysis" });
        setMessage("Pro mode needs confirmation for this exact persisted analysis job.");
        requestAnimationFrame(() => document.getElementById("confirm-pro-operation")?.focus());
      } else {
        if (!(reason instanceof ApiRequestError && reason.failure.code === "unknown_outcome")) analysisCommand.current = null;
        if (reason instanceof DOMException && reason.name === "AbortError") setMessage("Analysis cancelled. Revise the source or try again when ready.");
        else setError(errorMessage(reason));
      }
    } finally { pendingController.current = null; setPending(null); }
  }

  function cancelPending(): void {
    pendingController.current?.abort();
  }

  async function confirmSource(event: FormEvent): Promise<void> {
    event.preventDefault();
    await runConfirmSource();
  }

  async function runConfirmSource(proConfirmationNonce?: string): Promise<void> {
    if (!bootstrap || !sourceRevision?.analysis) return;
    setError(null);
    setPending("confirmation");
    setMessage("Saving the confirmed destination and preparing the smallest useful diagnostic…");
    const command = confirmSourceCommand.current ?? { commandId: crypto.randomUUID(), expectedStudyVersion: bootstrap.studyVersion, sourceRevisionId: sourceRevision.id, confirmedTranscription: transcription, confirmedQuestion, learnerGoal, selectedCandidateId: selectedCandidateId || null, courseContext: courseContext || null };
    confirmSourceCommand.current = command;
    try {
      const result = await api<ConfirmedIntake>(`/api/studies/${bootstrap.studyId}/confirm`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        body: JSON.stringify({ ...command, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) })
      });
      confirmSourceCommand.current = null;
      setBootstrap({ ...bootstrap, studyVersion: result.studyVersion });
      setConfirmed(result);
      setSourceRevision(result.sourceRevision);
      setDiagnostic(result.diagnostic);
      setPhase("route_selection");
      setMessage("Choose how the shared learning state should be presented. You can switch later without restarting.");
      requestAnimationFrame(() => document.getElementById("route-selection-title")?.focus());
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setProAuthorization({ challenge: reason.failure.challenge, resume: "confirm_source" });
        setMessage("Confirm this exact persisted Pro objective-proposal job.");
      } else { confirmSourceCommand.current = null; setError(errorMessage(reason)); }
    }
    finally { setPending(null); }
  }

  async function updatePresentationRoute(route: PresentationRoute): Promise<number> {
    if (!bootstrap) throw new Error("The local study is not ready yet.");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const base = presentationPreference ?? createDefaultPresentationPreference(route, reducedMotion);
    const preference: PresentationPreference = {
      ...base,
      selectedRoute: route,
      selectedProjection: route === "flow" ? "flow_journey" : "guided",
      reducedMotion
    };
    const result = await api<{ presentationRevision: number; preference: PresentationPreference }>(`/api/studies/${bootstrap.studyId}/presentation`, {
      method: "PUT",
      headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
      body: JSON.stringify({ commandId: crypto.randomUUID(), expectedPresentationRevision: presentationRevision, preference })
    });
    setPresentationPreference(result.preference);
    setPresentationRevision(result.presentationRevision);
    return bootstrap.studyVersion;
  }

  async function updatePresentationProjection(projection: PresentationProjection): Promise<number> {
    if (!bootstrap) throw new Error("The local study is not ready yet.");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const base = presentationPreference ?? createDefaultPresentationPreference("classic", reducedMotion);
    const preference: PresentationPreference = { ...base, selectedProjection: projection, reducedMotion };
    const result = await api<{ presentationRevision: number; preference: PresentationPreference }>(`/api/studies/${bootstrap.studyId}/presentation`, {
      method: "PUT",
      headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
      body: JSON.stringify({ commandId: crypto.randomUUID(), expectedPresentationRevision: presentationRevision, preference })
    });
    setPresentationPreference(result.preference);
    setPresentationRevision(result.presentationRevision);
    return bootstrap.studyVersion;
  }

  async function choosePresentationRoute(route: PresentationRoute): Promise<void> {
    if (!bootstrap || !diagnostic) return;
    setError(null);
    setPending("presentation");
    try {
      await updatePresentationRoute(route);
      if (diagnostic.status === "awaiting_response" && diagnostic.contentOrigin === "local_template" && !await generateSubjectSpecificProbe()) return;
      openDiagnosticRoute(route);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setPending(null); }
  }

  function openDiagnosticRoute(route: PresentationRoute): void {
    setDiagnosticView(route === "flow" ? "flow" : "classic");
    setPhase("diagnostic");
    setMessage(diagnostic?.status === "awaiting_response" ? `${route === "flow" ? "Flow Tutorial" : "Classic Study"} selected. One subject-specific probe can distinguish the most useful starting point.` : `${route === "flow" ? "Flow Tutorial" : "Classic Study"} selected. The source attempt already provided enough routing information.`);
    requestAnimationFrame(() => document.getElementById("diagnostic-title")?.focus());
  }

  async function generateSubjectSpecificProbe(proConfirmationNonce?: string): Promise<boolean> {
    if (!bootstrap || !diagnostic || diagnostic.status !== "awaiting_response" || diagnostic.contentOrigin !== "local_template") return true;
    const command = diagnosticProbeCommand.current ?? { commandId: crypto.randomUUID(), expectedStudyVersion: bootstrap.studyVersion };
    diagnosticProbeCommand.current = command;
    setError(null);
    setPending("diagnostic");
    setMessage("Generating one subject-specific diagnostic probe with the configured provider…");
    try {
      const result = await api<{ studyVersion: number; diagnostic: DiagnosticState }>(`/api/studies/${bootstrap.studyId}/diagnostics/${diagnostic.id}/probe`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        body: JSON.stringify({ ...command, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) })
      });
      diagnosticProbeCommand.current = null;
      setBootstrap((current) => current ? { ...current, studyVersion: result.studyVersion } : current);
      setDiagnostic(result.diagnostic);
      setMessage("The focused node now contains the subject-specific diagnostic probe.");
      return true;
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setProAuthorization({ challenge: reason.failure.challenge, resume: "diagnostic_probe" });
        setMessage("Confirm this exact persisted Pro diagnostic-probe job.");
        return false;
      }
      if (!(reason instanceof ApiRequestError && reason.failure.code === "unknown_outcome")) diagnosticProbeCommand.current = null;
      throw reason;
    } finally {
      setPending(null);
    }
  }

  async function switchDiagnosticPresentation(route: PresentationRoute): Promise<void> {
    if (!bootstrap || route === presentationPreference?.selectedRoute) return;
    setError(null);
    setPending("presentation");
    try {
      await updatePresentationRoute(route);
      setDiagnosticView(route === "flow" ? "flow" : "classic");
      setMessage(`${route === "flow" ? "Flow Tutorial" : "Classic Study"} is now showing the same diagnostic state and destination.`);
      requestAnimationFrame(() => document.getElementById("diagnostic-title")?.focus({ preventScroll: true }));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPending(null);
    }
  }

  async function selectDiagnosticView(next: StudyView): Promise<void> {
    if (next === "atlas") {
      if (diagnosticView !== "atlas") setAtlasReturnView(diagnosticView);
      setError(null);
      setPending("presentation");
      try {
        await updatePresentationProjection("atlas_overview");
        setDiagnosticView("atlas");
      } catch (reason) { setError(errorMessage(reason)); }
      finally { setPending(null); }
      return;
    }
    if (next === "outline") {
      await updatePresentationProjection("outline");
      setDiagnosticView("outline");
      requestAnimationFrame(() => document.getElementById("diagnostic-title")?.focus({ preventScroll: true }));
      return;
    }
    const route: PresentationRoute = next === "flow" ? "flow" : "classic";
    if (route === presentationPreference?.selectedRoute) {
      await updatePresentationProjection(route === "flow" ? "flow_journey" : "guided");
      setDiagnosticView(next);
      return;
    }
    await switchDiagnosticPresentation(route);
  }

  async function answerDiagnostic(kind?: "response" | "not_sure" | "skip", proConfirmationNonce?: string): Promise<void> {
    if (!bootstrap || !diagnostic) return;
    const command = diagnosticCommand.current ?? (kind ? { commandId: crypto.randomUUID(), expectedStudyVersion: bootstrap.studyVersion, kind, response: kind === "response" ? diagnosticResponse : null } : null);
    if (!command) return;
    diagnosticCommand.current = command;
    setError(null);
    setPending("diagnostic");
    try {
      const result = await api<{ studyVersion: number; diagnostic: DiagnosticState }>(`/api/studies/${bootstrap.studyId}/diagnostics/${diagnostic.id}/respond`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        body: JSON.stringify({ ...command, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) })
      });
      diagnosticCommand.current = null;
      setBootstrap({ ...bootstrap, studyVersion: result.studyVersion });
      setDiagnostic(result.diagnostic);
      setDiagnosticResponse("");
      setMessage(result.diagnostic.status === "awaiting_response" ? "One narrower probe remains useful." : "The diagnostic route is set and remains revisable as new evidence appears.");
      if (result.diagnostic.status === "awaiting_response") requestAnimationFrame(() => document.getElementById("diagnostic-response")?.focus());
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setProAuthorization({ challenge: reason.failure.challenge, resume: "diagnostic" });
        setMessage("Confirm this exact persisted Pro diagnostic-probe job.");
      } else { diagnosticCommand.current = null; setError(errorMessage(reason)); }
    }
    finally { setPending(null); }
  }

  async function beginInstruction(proConfirmationNonce?: string): Promise<void> {
    if (!bootstrap || !diagnostic || diagnostic.status === "awaiting_response") return;
    setError(null);
    if (instructionRecovery === "failed") setInstructionRecovery("retrying");
    setPending("diagnostic");
    setMessage("Generating the construct-specific instructional route and semantic Outline…");
    const command = instructionCommand.current ?? { commandId: crypto.randomUUID(), expectedStudyVersion: bootstrap.studyVersion };
    instructionCommand.current = command;
    try {
      const plan = await api<PublicInstructionPlan>(`/api/studies/${bootstrap.studyId}/diagnostics/${diagnostic.id}/instruction`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        body: JSON.stringify({ ...command, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) })
      });
      instructionCommand.current = null;
      setBootstrap({ ...bootstrap, studyVersion: plan.studyVersion });
      setInstructionPlan(plan);
      setInstructionRecovery(null);
      setPhase("instruction");
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setInstructionRecovery(null);
        setProAuthorization({ challenge: reason.failure.challenge, resume: "instruction" });
        setMessage("Confirm this exact persisted Pro instruction-episode job.");
      } else {
        instructionCommand.current = null;
        setError(null);
        setInstructionRecovery("failed");
      }
    }
    finally { setPending(null); }
  }

  useLayoutEffect(() => {
    beginInstructionRef.current = () => beginInstruction();
  });

  async function beginAssessment(plan: PublicInstructionPlan, request: { commandId: string; expectedStudyVersion: number; proConfirmationNonce?: string }, signal: AbortSignal): Promise<void> {
    if (!bootstrap) return;
    const assessment = await api<PublicAssessmentSession>(`/api/studies/${plan.studyId}/instruction/${plan.id}/assessment`, {
      method: "POST",
      headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
      body: JSON.stringify(request),
      signal
    });
    setBootstrap({ ...bootstrap, studyVersion: assessment.studyVersion });
    setAssessmentSession(assessment);
    setPhase("assessment");
  }

  async function beginDelayedReview(proConfirmationNonce?: string): Promise<void> {
    if (!bootstrap || !assessmentSession || !dueReview) return;
    resourceController.current?.abort();
    resourceController.current = null;
    setResourcePending(false);
    setError(null);
    setMessage("Preparing a fresh independent delayed-review set…");
    const command = delayedReviewCommand.current ?? { commandId: crypto.randomUUID(), expectedStudyVersion: bootstrap.studyVersion };
    delayedReviewCommand.current = command;
    try {
      const next = await api<PublicAssessmentSession>(`/api/studies/${bootstrap.studyId}/assessments/${assessmentSession.id}/delayed-review`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        body: JSON.stringify({ ...command, objectiveId: dueReview.objectiveId, reviewNumber: dueReview.reviewNumber, proConfirmationNonce: proConfirmationNonce ?? null })
      });
      delayedReviewCommand.current = null;
      setBootstrap({ ...bootstrap, studyVersion: next.studyVersion });
      setAssessmentSession(next);
      setDueReview(null);
      setResourceCollection(null);
      setResourceChallenge(null);
      resourceCommand.current = null;
      setMessage(`Delayed review window ${next.reviewNumber ?? dueReview.reviewNumber} is open. Earlier evidence remains in history.`);
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setProAuthorization({ challenge: reason.failure.challenge, resume: "delayed_review" });
        setMessage("Confirm this exact persisted Pro delayed-review generation job.");
      } else {
        delayedReviewCommand.current = null;
        setError(errorMessage(reason));
      }
    }
  }

  async function refreshCanonicalRecovery(): Promise<PublicStudyRecovery> {
    if (!bootstrap) throw new Error("The local study is not ready yet.");
    const recovery = await api<PublicStudyRecovery>(`/api/studies/${bootstrap.studyId}/recovery`, { credentials: "same-origin", cache: "no-store" });
    setBootstrap((current) => current ? { ...current, studyVersion: recovery.studyVersion, recovery } : current);
    setSourceRevision(recovery.sourceRevision);
    setDiagnostic(recovery.diagnostic);
    setInstructionPlan(recovery.instructionPlan);
    setAssessmentSession(recovery.assessment);
    setDueReview(recovery.dueReview);
    setResourceCollection(recovery.resourceCollection ?? null);
    setPresentationPreference(recovery.presentationPreference);
    setPresentationRevision(recovery.presentationRevision);
    setPhase(recovery.phase);
    return recovery;
  }

  async function recoverInstructionAfterStale(): Promise<PublicInstructionPlan> {
    const recovery = await refreshCanonicalRecovery();
    if (!recovery.instructionPlan) throw new Error("The refreshed study no longer has an active instructional route.");
    return recovery.instructionPlan;
  }

  async function recoverAssessmentAfterStale(): Promise<PublicAssessmentSession> {
    const recovery = await refreshCanonicalRecovery();
    if (!recovery.assessment) throw new Error("The refreshed study no longer has an active evidence checkpoint.");
    return recovery.assessment;
  }

  function reviseSource(): void {
    automaticInstructionKey.current = null;
    setInstructionAutoAdvancePaused(false);
    setPhase("intake");
    setConfirmed(null);
    setDiagnostic(null);
    setInstructionPlan(null);
    setAssessmentSession(null);
    setResourceCollection(null);
    setResourceChallenge(null);
    resourceCommand.current = null;
    setPresentationPreference(null);
    setPresentationRevision(0);
    setSourceRevision(null);
    setError(null);
    setMessage("Submit a new source revision. Earlier analysis cannot overwrite it.");
    requestAnimationFrame(() => document.getElementById(sourceKind === "text" ? "source-text" : "source-file")?.focus());
  }

  async function handleResourceRequest(request: ResourceExplorerRequest): Promise<void> {
    if (!bootstrap || !resourceCollection || resourcePending) return;
    const currentResourceCommand = resourceCommand.current;
    const operation = currentResourceCommand && resourceCommandMatchesCollection(currentResourceCommand, resourceCollection, bootstrap.studyVersion)
      ? currentResourceCommand
      : resourceCommandForCollection(resourceCollection, bootstrap.studyVersion);
    resourceCommand.current = operation;
    const controller = new AbortController();
    resourceController.current = controller;
    setResourcePending(true);
    try {
      const result = await api<ResourceCollectionResponse>(`/api/studies/${bootstrap.studyId}/resources`, {
        method: "POST",
        headers: { ...csrfHeader(bootstrap.csrfToken), "content-type": "application/json" },
        body: JSON.stringify({ ...operation, ...(request.kind === "confirm_pro" ? { proConfirmationNonce: request.proConfirmationNonce } : {}) }),
        signal: controller.signal
      });
      setBootstrap((current) => current ? { ...current, studyVersion: result.studyVersion } : current);
      setResourceCollection(result.collection);
      setResourceChallenge(null);
      if (["complete", "unavailable", "failed", "canceled"].includes(result.collection.status)) resourceCommand.current = null;
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.failure.code === "pro_confirmation_required" && reason.failure.challenge) {
        setResourceChallenge(reason.failure.challenge);
      }
      try {
        const restored = await api<PublicResourceCollection | null>(`/api/studies/${bootstrap.studyId}/resources`);
        if (restored) setResourceCollection(restored);
      } catch { /* The lesson stays available even when optional recovery cannot refresh. */ }
    } finally {
      if (resourceController.current === controller) {
        resourceController.current = null;
        setResourcePending(false);
      }
    }
  }

  const resourceChallengeForCollection = bootstrap && resourceCollection && resourceCommand.current
    && resourceCommandMatchesCollection(resourceCommand.current, resourceCollection, bootstrap.studyVersion)
    ? resourceChallenge
    : null;
  const resourceExplorer = resourceCollection ? (
    <ResourceExplorer collection={resourceCollection} proChallenge={resourceChallengeForCollection} pending={resourcePending} onRequest={(request) => void handleResourceRequest(request)} />
  ) : null;

  if (phase === "instruction" && instructionPlan && bootstrap) {
    return <InstructionWorkspace resourceExplorer={resourceExplorer} providerStatus={<ProviderJobStatus studyId={bootstrap.studyId} csrfToken={bootstrap.csrfToken} jobs={sync.snapshot?.jobs ?? []} onChanged={sync.resync} />} initialPlan={instructionPlan} initialCoachExchanges={bootstrap.recovery?.coachExchanges ?? []} csrfToken={bootstrap.csrfToken} selectedRoute={presentationPreference?.selectedRoute ?? "classic"} selectedProjection={presentationPreference?.selectedProjection ?? "guided"} reducedMotion={presentationPreference?.reducedMotion ?? false} onPresentationRouteChange={updatePresentationRoute} onPresentationProjectionChange={updatePresentationProjection} onWorkspaceModeChange={onWorkspaceModeChange} onVersionChange={(studyVersion) => setBootstrap((current) => current ? { ...current, studyVersion } : current)} onRecoverStale={recoverInstructionAfterStale} onBeginAssessment={beginAssessment} onReviseSource={reviseSource} />;
  }

  if (phase === "assessment" && assessmentSession && bootstrap) {
    return <AssessmentWorkspace resourceExplorer={resourceExplorer} providerStatus={<ProviderJobStatus studyId={bootstrap.studyId} csrfToken={bootstrap.csrfToken} jobs={sync.snapshot?.jobs ?? []} onChanged={sync.resync} />} initialSession={assessmentSession} initialCoachExchanges={bootstrap.recovery?.coachExchanges ?? []} csrfToken={bootstrap.csrfToken} selectedRoute={presentationPreference?.selectedRoute ?? "classic"} selectedProjection={presentationPreference?.selectedProjection ?? "guided"} reducedMotion={presentationPreference?.reducedMotion ?? false} onPresentationRouteChange={updatePresentationRoute} onPresentationProjectionChange={updatePresentationProjection} onWorkspaceModeChange={onWorkspaceModeChange} dueReview={dueReview} onStartDelayedReview={() => void beginDelayedReview()} onVersionChange={(studyVersion) => setBootstrap((current) => current ? { ...current, studyVersion } : current)} onRecoverStale={recoverAssessmentAfterStale} onReviseSource={reviseSource} />;
  }

  const diagnosticProbeUpgrade = diagnostic?.status === "awaiting_response" && diagnostic.contentOrigin === "local_template" ? (
    <div className="route-result">
      <button className="primary-action" type="button" disabled={pending !== null} onClick={() => void generateSubjectSpecificProbe().catch((reason) => setError(errorMessage(reason)))}>Try another question</button>
    </div>
  ) : null;

  const diagnosticPrimary = phase === "diagnostic" && diagnostic && confirmed ? (
    <section className="diagnostic-card" aria-labelledby="diagnostic-title">
      {diagnostic.status === "awaiting_response" ? <h2 id="diagnostic-title" tabIndex={-1}>Quick question</h2> : <p id="diagnostic-title" className="route-ready-copy" role="status" tabIndex={-1}>{instructionAutoAdvancePaused ? "Ready when you are." : "Getting your first learning step ready..."}</p>}
      {diagnosticProbeUpgrade}
      {diagnostic.status === "awaiting_response" && diagnostic.currentProbe && diagnostic.contentOrigin !== "local_template" ? (
        <form id="diagnostic-response-form" noValidate onSubmit={(event) => { event.preventDefault(); if (diagnosticResponse.trim()) void answerDiagnostic("response"); }}>
          <p className="probe-prompt">{learnerDiagnosticPrompt(diagnostic.currentProbe.prompt)}</p>
          <label className="stacked-field" htmlFor="diagnostic-response"><span>Your answer</span><textarea id="diagnostic-response" value={diagnosticResponse} onChange={(event) => setDiagnosticResponse(event.target.value)} rows={4} required /></label>
          {diagnosticView !== "flow" ? <div className="diagnostic-actions"><button type="button" className="text-button" disabled={pending !== null} onClick={() => void answerDiagnostic("skip")}>Skip</button><button type="button" className="secondary-action" disabled={pending !== null} onClick={() => void answerDiagnostic("not_sure")}>Not sure</button><button type="submit" className="primary-action" disabled={pending !== null || !diagnosticResponse.trim()}>Use answer</button></div> : null}
        </form>
      ) : null}
    </section>
  ) : null;

  const diagnosticFlowFooter = diagnostic?.status === "awaiting_response" && diagnostic.currentProbe && diagnostic.contentOrigin !== "local_template" ? (
    <div className="flow-active-actions" aria-label="Quick check actions">
      <button className="text-button" type="button" disabled={pending !== null} onClick={() => void answerDiagnostic("skip")}>Skip</button>
      <button className="secondary-action" type="button" disabled={pending !== null} onClick={() => void answerDiagnostic("not_sure")}>Not sure</button>
      <button className="primary-action flow-footer-primary" type="submit" form="diagnostic-response-form" disabled={pending !== null || !diagnosticResponse.trim()}>Use answer <span aria-hidden="true">↗</span></button>
    </div>
  ) : diagnostic && diagnostic.status !== "awaiting_response" && instructionAutoAdvancePaused ? <div className="flow-active-actions"><button className="primary-action flow-footer-primary" type="button" onClick={() => { setInstructionAutoAdvancePaused(false); void beginInstruction(); }} disabled={pending !== null}>Continue <span aria-hidden="true">↗</span></button></div> : null;

  if (instructionRecovery) {
    return (
      <section className="learning-workspace recovery-workspace" aria-labelledby="instruction-recovery-title">
        <div className="instruction-recovery" role={instructionRecovery === "failed" ? "alert" : "status"}>
          <h1 id="instruction-recovery-title">{instructionRecovery === "failed" ? "That step didn’t load." : "Trying again…"}</h1>
          {instructionRecovery === "failed" ? <button className="primary-action" type="button" onClick={() => void beginInstruction()}>Retry</button> : <span className="status-pulse" aria-hidden="true" />}
        </div>
      </section>
    );
  }

  return (
    <section className="learning-workspace" aria-labelledby={phase === "confirmation" && sourceRevision?.analysis ? "confirmation-title" : "workspace-title"}>
      {phase !== "confirmation" || !sourceRevision?.analysis ? (
        <header className="workspace-heading">
          <div><p className="eyebrow">Active field study</p><h1 id="workspace-title" tabIndex={-1}>{phase === "intake" ? "What do you want help with?" : phase === "route_selection" ? "Choose how you want to move through the lesson." : phase === "confirmation" ? "Check what the source says." : "Confirm the destination before the route."}</h1></div>
          <button className="text-button" type="button" onClick={onExit}>Return to field guide</button>
        </header>
      ) : null}

      {bootstrap ? <ProviderJobStatus studyId={bootstrap.studyId} csrfToken={bootstrap.csrfToken} jobs={sync.snapshot?.jobs ?? []} onChanged={sync.resync} /> : null}
      {error ? <div className="error-note" role="alert"><strong>{diagnosticView === "flow" ? "This step did not load." : "Route paused."}</strong><span>{diagnosticView === "flow" ? "Try again. If it still does not work, choose another model in Settings." : error}</span></div> : null}

      {proAuthorization ? (
        <AccessibleDialog className="pro-confirmation-dialog" eyebrow="One exact provider call" title={`Confirm Pro ${proAuthorization.challenge.operationKind.replaceAll("_", " ")}`} description={<p>Run this persisted {proAuthorization.challenge.operationKind.replaceAll("_", " ")} job with <strong>{proAuthorization.challenge.model}</strong>, <strong>{proAuthorization.challenge.effort}</strong> effort, in <strong>Pro</strong> mode. Pro can take longer and may cost more.</p>} pending={pending !== null} onClose={cancelProAuthorization}>
            <p className="field-help">This confirmation expires shortly, cannot be reused, and is bound to job {proAuthorization.challenge.jobId.slice(0, 8)} and the exact study version.</p>
            <div className="workspace-actions"><button className="text-button" type="button" disabled={pending !== null} onClick={cancelProAuthorization}>Not now</button><button id="confirm-pro-operation" type="button" disabled={pending !== null} onClick={() => void confirmProAndAnalyze()}>Confirm exact job</button></div>
        </AccessibleDialog>
      ) : null}

      {phase === "intake" ? (
        <form className="intake-grid" onSubmit={(event) => void analyze(event)} onPaste={sourceKind === "screenshot" ? pasteScreenshot : undefined} aria-busy={pending !== null}>
          <div className="intake-primary">
            <fieldset className="source-kind">
              <legend>Question source</legend>
              <label><input type="radio" name="source-kind" value="text" checked={sourceKind === "text"} onChange={() => setSourceKind("text")} /> Typed or pasted text</label>
              <label><input type="radio" name="source-kind" value="screenshot" checked={sourceKind === "screenshot"} onChange={() => setSourceKind("screenshot")} /> One screenshot</label>
            </fieldset>

            {sourceKind === "text" ? (
              <label className="stacked-field" htmlFor="source-text"><span>Question text</span><textarea id="source-text" value={sourceText} onChange={(event) => setSourceText(event.target.value)} rows={8} maxLength={20_000} required placeholder="Paste the exact question here. Keep diagrams or given values in the wording when possible." /></label>
            ) : (
              <div className="screenshot-field">
                <div className="field-label">Question screenshot</div>
                <input ref={fileInputRef} id="source-file" className="visually-hidden-file" type="file" accept={acceptedScreenshotTypes.join(",")} onChange={(event) => void chooseScreenshot(event)} />
                {!attachment ? <button type="button" className="upload-plate" onClick={() => fileInputRef.current?.click()} disabled={!bootstrap || pending !== null}><span aria-hidden="true">＋</span><strong>Choose or paste a screenshot</strong><small>Click to browse, or press Ctrl/Cmd+V anywhere on this form</small><small>PNG, JPEG, or WebP · up to 10 MB</small></button> : null}
                {attachment && previewUrl ? (
                  <div className="image-editor">
                    <div className="crop-stage"><img src={previewUrl} alt="Selected question screenshot preview" style={{ clipPath: `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)` }} /></div>
                    <div className="image-actions"><button type="button" className="text-button" onClick={() => fileInputRef.current?.click()}>Replace</button><button type="button" className="text-button danger" onClick={() => void removeScreenshot()}>Remove</button></div>
                    <details className="crop-controls"><summary>Crop unrelated margins</summary><p>Values are percentages removed from each edge. The original stays private and unchanged.</p><div className="crop-grid">{(["top", "right", "bottom", "left"] as const).map((edge) => <label key={edge}>{edge}<input type="range" min="0" max="45" value={crop[edge]} onChange={(event) => setCrop((current) => ({ ...current, [edge]: Number(event.target.value) }))} /><output>{crop[edge]}%</output></label>)}</div></details>
                  </div>
                ) : null}
                {attachment && !previewUrl ? <div className="image-editor restored-attachment" role="status"><p><strong>Local screenshot restored.</strong> The browser preview is not persisted; the opaque staged copy and crop values remain available for analysis.</p><div className="image-actions"><button type="button" className="text-button" onClick={() => fileInputRef.current?.click()}>Replace</button><button type="button" className="text-button danger" onClick={() => void removeScreenshot()}>Remove</button></div></div> : null}
              </div>
            )}
          </div>

          <div className="workspace-actions">
            {pending === "analysis" ? <button className="text-button" type="button" onClick={cancelPending}>Cancel analysis</button> : <button className="primary-action" type="submit" disabled={!bootstrap || pending !== null || (sourceKind === "text" ? !sourceText.trim() : !attachment)}>Analyze question <span aria-hidden="true">↗</span></button>}
          </div>
        </form>
      ) : null}

      {phase === "confirmation" && sourceRevision?.analysis ? (
        <form className="confirmation-layout" onSubmit={(event) => void confirmSource(event)} aria-busy={pending === "confirmation"}>
          <div className="confirmation-form">
            <div className="confirmation-kicker-row">
              <p className="plate-number">Source revision {sourceRevision.revisionNumber}</p>
              <button className="text-button" type="button" onClick={onExit}>Return to field guide</button>
            </div>
            <h2 id="confirmation-title" tabIndex={-1}>Check what the source says.</h2>
            <label className="stacked-field" htmlFor="confirmed-transcription"><span>Transcription</span><AutoGrowingTextarea id="confirmed-transcription" value={transcription} onChange={(event) => setTranscription(event.target.value)} rows={2} required /></label>
            {sourceRevision.analysis.questionCandidates.length > 1 ? (
              <fieldset className="candidate-list"><legend>Choose one question to study</legend>{sourceRevision.analysis.questionCandidates.map((candidate) => <label key={candidate.id}><input type="radio" name="candidate" checked={selectedCandidateId === candidate.id} onChange={() => { setSelectedCandidateId(candidate.id); setConfirmedQuestion(candidate.question); setLearnerGoal(candidate.targetCapability.replace(/^Learner can /, "I want to learn to ")); }} /><span><strong>{candidate.label}</strong>{candidate.question}</span></label>)}</fieldset>
            ) : null}
            <label className="stacked-field" htmlFor="confirmed-question"><span>Selected question</span><AutoGrowingTextarea id="confirmed-question" value={confirmedQuestion} onChange={(event) => setConfirmedQuestion(event.target.value)} rows={2} required /></label>
            <label className="stacked-field" htmlFor="learner-goal"><span>What do you want to be able to do?</span><AutoGrowingTextarea id="learner-goal" value={learnerGoal} onChange={(event) => setLearnerGoal(event.target.value)} rows={1} required /></label>
            {sourceRevision.analysis.ambiguity.requiresClarification ? <label className="stacked-field" htmlFor="course-context"><span>{sourceRevision.analysis.ambiguity.prompt}</span><select id="course-context" value={courseContext} onChange={(event) => setCourseContext(event.target.value)} required><option value="">Choose the matching context</option>{sourceRevision.analysis.ambiguity.options.map((option) => <option key={option}>{option}</option>)}</select><small>{sourceRevision.analysis.ambiguity.reason}</small></label> : null}
            <div className="workspace-actions split"><button className="text-button" type="button" onClick={reviseSource}>Use a different source</button><button className="primary-action" type="submit" disabled={pending !== null || !confirmedQuestion.trim() || !learnerGoal.trim() || (sourceRevision.analysis.questionCandidates.length > 1 && !selectedCandidateId)}>Confirm and find a starting point <span aria-hidden="true">↗</span></button></div>
          </div>

        </form>
      ) : null}

      {phase === "route_selection" && confirmed && diagnostic ? (
        <section className="route-selection" aria-labelledby="workspace-title" aria-busy={pending === "presentation"}>
          <p className="route-selection-intro">Pick the format that feels right. You can switch later without losing your work.</p>
          <div className="route-choice-grid">
            <button type="button" className="route-choice classic-choice" disabled={pending !== null} onClick={() => void choosePresentationRoute("classic")}>
              <strong>Classic Study</strong>
              <small>A focused page-by-page lesson with an outline.</small>
            </button>
            <button type="button" className="route-choice flow-choice" disabled={pending !== null} onClick={() => void choosePresentationRoute("flow")}>
              <strong>Flow Tutorial</strong>
              <small>A guided visual journey that keeps one step in focus.</small>
            </button>
          </div>
          <details className="route-choice-context">
            <summary>Shared destination</summary>
            <div>
              <strong>{confirmed.objectives.find((objective) => objective.role === "target")?.studentFriendlyGoal}</strong>
              <small>Both formats use the same goal and progress.</small>
            </div>
          </details>
        </section>
      ) : null}

      {phase === "diagnostic" && diagnostic && confirmed && bootstrap && diagnosticView === "flow" && diagnosticPrimary ? (
        <FlowJourney studyId={bootstrap.studyId} studyVersion={bootstrap.studyVersion} reducedMotion={presentationPreference?.reducedMotion ?? false} activePanel={diagnosticPrimary} activePanelEntityId={diagnostic.id} activeFooter={diagnosticFlowFooter} focusTargetId="diagnostic-title" onViewChange={(next) => void selectDiagnosticView(next)} viewDisabled={pending !== null} />
      ) : null}

      {phase === "diagnostic" && diagnostic && confirmed && bootstrap && diagnosticView === "atlas" ? (
        <Suspense fallback={<div className="atlas-overview-loading" role="status">Loading Atlas Overview…</div>}>
          <AtlasOverview studyId={bootstrap.studyId} studyVersion={bootstrap.studyVersion} csrfToken={bootstrap.csrfToken} reducedMotion={presentationPreference?.reducedMotion ?? false} returnView={atlasReturnView} onViewChange={(next) => void selectDiagnosticView(next)} viewDisabled={pending !== null} />
        </Suspense>
      ) : null}

      {phase === "diagnostic" && diagnostic && confirmed && diagnosticView !== "flow" && diagnosticView !== "atlas" ? (
        <div className="diagnostic-layout" data-projection={diagnosticView}>
          <section className="diagnostic-card" aria-labelledby="diagnostic-title">
            {diagnostic.status === "awaiting_response" ? <h2 id="diagnostic-title" tabIndex={-1}>Quick question</h2> : <p id="diagnostic-title" className="route-ready-copy" role="status" tabIndex={-1}>{instructionAutoAdvancePaused ? "Ready when you are." : "Getting your first learning step ready..."}</p>}
            {diagnosticProbeUpgrade}
            {diagnostic.status === "awaiting_response" && diagnostic.currentProbe && diagnostic.contentOrigin !== "local_template" ? (
              <form onSubmit={(event) => { event.preventDefault(); void answerDiagnostic("response"); }}>
                <p className="probe-prompt">{learnerDiagnosticPrompt(diagnostic.currentProbe.prompt)}</p>
                <label className="stacked-field" htmlFor="diagnostic-response"><span>Your answer</span><textarea id="diagnostic-response" value={diagnosticResponse} onChange={(event) => setDiagnosticResponse(event.target.value)} rows={5} required /></label>
                <div className="diagnostic-actions"><button type="button" className="text-button" disabled={pending !== null} onClick={() => void answerDiagnostic("skip")}>Skip</button><button type="button" className="secondary-action" disabled={pending !== null} onClick={() => void answerDiagnostic("not_sure")}>Not sure</button><button type="submit" className="primary-action" disabled={pending !== null || !diagnosticResponse.trim()}>Use answer <span aria-hidden="true">↗</span></button></div>
              </form>
            ) : diagnostic.status !== "awaiting_response" && instructionAutoAdvancePaused ? (
              <div className="route-ready"><button className="primary-action" type="button" onClick={() => { setInstructionAutoAdvancePaused(false); void beginInstruction(); }} disabled={pending !== null}>Continue</button></div>
            ) : null}
          </section>
          <div className="diagnostic-toolbar">
            <ViewControl selected={diagnosticView} disabled={pending !== null} onChange={(next) => void selectDiagnosticView(next)} />
            <button className="text-button" type="button" onClick={reviseSource}>Change question</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function studyViewFromPreference(preference: PresentationPreference | null): StudyView {
  if (preference?.selectedProjection === "atlas_overview") return "atlas";
  if (preference?.selectedProjection === "outline") return "outline";
  return preference?.selectedRoute === "flow" ? "flow" : "classic";
}

async function bootstrapStudy(resumeStudyId?: string): Promise<Bootstrap> {
  const session = await api<{ csrfToken: string }>("/api/session", { credentials: "same-origin", cache: "no-store" });
  if (resumeStudyId) {
    const recovery = await api<PublicStudyRecovery>(`/api/studies/${resumeStudyId}/recovery`, { credentials: "same-origin", cache: "no-store" });
    return { csrfToken: session.csrfToken, studyId: recovery.studyId, studyVersion: recovery.studyVersion, recovery };
  }
  const study = await api<{ studyId: string; studyVersion: 0 }>("/api/studies", { method: "POST", credentials: "same-origin", headers: csrfHeader(session.csrfToken) });
  return { csrfToken: session.csrfToken, ...study };
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const request: RequestInit = { credentials: "same-origin", cache: "no-store", ...init };
  const csrfToken = new Headers(request.headers).get("x-csrf-token");
  const response = csrfToken
    ? await fetchWithCsrfRecovery(url, request, csrfToken)
    : await fetch(url, request);
  if (!response.ok) {
    let failure: ApiFailure = {};
    try { failure = await response.json() as ApiFailure; } catch { /* Sanitized fallback below. */ }
    throw new ApiRequestError(failure);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

class ApiRequestError extends Error {
  constructor(readonly failure: ApiFailure) {
    super(failure.message ?? (failure.code === "csrf_failed" ? "The local session changed. Try again." : "The local server could not complete that action."));
    this.name = "ApiRequestError";
  }
}

function csrfHeader(token: string): Record<string, string> { return { "x-csrf-token": token }; }
function errorMessage(reason: unknown): string { return reason instanceof Error ? reason.message : "The local server could not complete that action."; }

function learnerDiagnosticPrompt(prompt: string): string {
  return /\b(relationship|principle|representation|governing|observable feature|limiting case)\b/i.test(prompt)
    ? "What is the question asking you to find?"
    : prompt;
}
