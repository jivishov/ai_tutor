import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  simulationFallbackSchema,
  type PublicProviderAuthorizationChallenge,
  type PublicSimulationActivity,
  type PublicSimulationArtifact,
  type SimulationFallback
} from "@atlas/contracts";
import {
  applySimulationAction,
  compileSimulationSpec,
  createSimulationState,
  resetSimulationState,
  type CompiledSimulation,
  type SimulationRuntimeState
} from "@atlas/interactive-runtime";
import { AccessibleDialog } from "../AccessibleDialog.js";
import { fetchWithCsrfRecovery } from "../csrf-fetch.js";
import { TrustedVisualRenderer } from "./trusted-renderers.js";
import "./simulation.css";

type FailureBody = { message?: string; challenge?: PublicProviderAuthorizationChallenge };

export function SimulationActivity(props: {
  initialActivity: PublicSimulationActivity | null;
  studyId: string;
  planId: string;
  stepId: string;
  expectedStudyVersion: number;
  csrfToken: string;
  disabled: boolean;
  onUseAnalysis: (value: string) => void;
}) {
  const [activity, setActivity] = useState(props.initialActivity);
  const [pending, setPending] = useState(false);
  const [challenge, setChallenge] = useState<PublicProviderAuthorizationChallenge | null>(null);
  const [commandId, setCommandId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  async function generate(proConfirmationNonce?: string, fresh = false): Promise<void> {
    const operationId = fresh ? crypto.randomUUID() : commandId ?? crypto.randomUUID();
    setCommandId(operationId);
    setPending(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetchWithCsrfRecovery(`/api/studies/${props.studyId}/instruction/${props.planId}/steps/${props.stepId}/simulation`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json", "x-csrf-token": props.csrfToken },
        body: JSON.stringify({ commandId: operationId, expectedStudyVersion: props.expectedStudyVersion, ...(proConfirmationNonce ? { proConfirmationNonce } : {}) }),
        signal: controller.signal
      }, props.csrfToken);
      if (response.status === 428) {
        const failure = await response.json() as FailureBody;
        if (failure.challenge) {
          setChallenge(failure.challenge);
          setActivity(null);
        }
        return;
      }
      if (!response.ok) {
        const failure = await response.json().catch(() => ({})) as FailureBody;
        setActivity(providerFallback(failure.message));
        return;
      }
      setChallenge(null);
      setActivity(await response.json() as PublicSimulationActivity);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setActivity(providerFallback());
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setPending(false);
    }
  }

  if (!activity) return <section className="simulation-entry" aria-labelledby={`simulation-entry-${props.stepId}`}>
    <p className="plate-number">Try it</p>
    <h3 id={`simulation-entry-${props.stepId}`}>Explore the idea</h3>
    <p>Change one thing, compare what happens, then use what you notice in your answer.</p>
    <button type="button" className="secondary-action" disabled={props.disabled || pending} onClick={() => void generate()}>{pending ? "Getting it ready..." : "Open interactive"}</button>
    {challenge ? <ProSimulationDialog challenge={challenge} pending={pending} onCancel={() => setChallenge(null)} onConfirm={() => void generate(challenge.nonce)} /> : null}
  </section>;

  if (activity.kind === "fallback") return <SimulationSemanticFallback stepId={props.stepId} pending={pending} onRetry={() => void generate(undefined, true)} />;
  return <ValidatedSimulation artifact={activity} stepId={props.stepId} onUseAnalysis={props.onUseAnalysis} />;
}

function ValidatedSimulation({ artifact, stepId, onUseAnalysis }: { artifact: PublicSimulationArtifact; stepId: string; onUseAnalysis: (value: string) => void }) {
  const compilation = useMemo(() => {
    try { return { compiled: compileSimulationSpec(artifact.spec), failed: false as const }; }
    catch { return { compiled: null, failed: true as const }; }
  }, [artifact]);
  if (compilation.failed) return <SimulationSemanticFallback stepId={stepId} />;
  return <SimulationInvestigation compiled={compilation.compiled} stepId={stepId} onUseAnalysis={onUseAnalysis} />;
}

function SimulationInvestigation({ compiled, stepId, onUseAnalysis }: { compiled: CompiledSimulation; stepId: string; onUseAnalysis: (value: string) => void }) {
  const [runtime, setRuntime] = useState<SimulationRuntimeState>(() => createSimulationState(compiled));
  const [prediction, setPrediction] = useState("");
  const [analysis, setAnalysis] = useState("");
  const [explanation, setExplanation] = useState("");
  const [transfer, setTransfer] = useState("");
  const [phase, setPhase] = useState<"prediction" | "manipulate" | "analyze" | "explain" | "transfer" | "ready">("prediction");
  const [message, setMessage] = useState<string | null>(null);
  const spec = compiled.spec;
  const controls = spec.variables.filter((variable) => variable.role !== "dependent");

  function act(action: Parameters<typeof applySimulationAction>[2]): void {
    try { setRuntime((state) => applySimulationAction(compiled, state, action)); setMessage(null); }
    catch { setMessage("That change didn't work. Try a different value."); }
  }

  function commitPrediction(value: string | "not_sure"): void {
    act({ kind: "predict", response: value });
    setPhase("manipulate");
  }

  function reset(): void {
    setRuntime(resetSimulationState(compiled));
    setPrediction(""); setAnalysis(""); setExplanation(""); setTransfer(""); setPhase("prediction");
    setMessage("Interactive reset.");
  }

  function useAnalysis(): void {
    const draft = buildDraft(compiled, runtime, analysis, explanation, transfer);
    onUseAnalysis(draft);
    setPhase("ready");
    requestAnimationFrame(() => document.getElementById(`response-${stepId}`)?.focus());
  }

  return <section className="simulation-activity" aria-labelledby={`simulation-title-${spec.id}`}>
    <header><div><p className="plate-number">Interactive</p><h3 id={`simulation-title-${spec.id}`}>{spec.learnerMission.title}</h3></div></header>
    <p>{spec.learnerMission.instructions}</p>
    <details className="simulation-model-notes"><summary>About this model</summary><h4>Assumptions</h4><ul>{spec.assumptions.map((value) => <li key={value}>{value}</li>)}</ul><h4>Limitations</h4><ul>{spec.limitations.map((value) => <li key={value}>{value}</li>)}</ul></details>
    {phase === "prediction" ? <div className="simulation-phase"><p className="plate-number">1 · Predict</p><label htmlFor={`simulation-prediction-${spec.id}`}>{spec.prediction.prompt}</label><textarea id={`simulation-prediction-${spec.id}`} value={prediction} onChange={(event) => setPrediction(event.target.value)} rows={3} /><div className="simulation-actions"><button type="button" disabled={!prediction.trim()} onClick={() => commitPrediction(prediction.trim())}>Commit prediction</button><button type="button" className="text-button" onClick={() => commitPrediction("not_sure")}>Not sure yet</button></div></div> : <p className="committed-prediction"><strong>Committed prediction:</strong> {runtime.prediction === "not_sure" ? "Not sure yet" : runtime.prediction}</p>}
    {runtime.prediction !== null ? <>
      <div className="simulation-phase"><p className="plate-number">2 · Manipulate and measure</p><div className="simulation-controls">{controls.map((variable) => {
        const displayValue = runtime.controlsSi[variable.id]! / variable.displayUnit.scaleToSi;
        return <label key={variable.id}>{variable.label}<span>{displayValue.toFixed(variable.precision)} {variable.displayUnit.label}</span><input type="range" min={variable.safeRange.minimumSi / variable.displayUnit.scaleToSi} max={variable.safeRange.maximumSi / variable.displayUnit.scaleToSi} step={variable.safeRange.stepSi / variable.displayUnit.scaleToSi} value={displayValue} onChange={(event) => act({ kind: "set_variable", variableId: variable.id, valueSi: Number(event.target.value) * variable.displayUnit.scaleToSi })} /></label>;
      })}</div>
      <VisualBoundary fallback={<p className="renderer-fallback" role="alert">The picture didn't load. You can still use the controls and table below.</p>}><TrustedVisualRenderer compiled={compiled} state={runtime} onAdvanceStep={() => act({ kind: "advance_step" })} /></VisualBoundary>
      <p className="semantic-scene-summary">{spec.accessibleAlternative.summary}</p>
      <div className="simulation-actions"><button type="button" onClick={() => act({ kind: "record_measurement" })} disabled={runtime.measurements.length >= spec.dataCapture.maximumRows}>Record measurement</button><button type="button" className="text-button" onClick={reset}>Reset</button></div></div>
      <MeasurementTable compiled={compiled} state={runtime} />
    </> : null}
    {runtime.measurements.length >= 2 ? <div className="simulation-phase simulation-writing"><p className="plate-number">3 · Analyze</p><label htmlFor={`simulation-analysis-${spec.id}`}>{spec.prompts.analysis}</label><textarea id={`simulation-analysis-${spec.id}`} value={analysis} onChange={(event) => setAnalysis(event.target.value)} rows={3} /><button type="button" disabled={!analysis.trim()} onClick={() => setPhase("explain")}>Continue to explanation</button></div> : null}
    {["explain", "transfer", "ready"].includes(phase) ? <div className="simulation-phase simulation-writing"><p className="plate-number">4 · Explain</p><label htmlFor={`simulation-explanation-${spec.id}`}>{spec.prompts.explanation}</label><textarea id={`simulation-explanation-${spec.id}`} value={explanation} onChange={(event) => setExplanation(event.target.value)} rows={3} /><button type="button" disabled={!explanation.trim()} onClick={() => setPhase("transfer")}>Continue to transfer</button></div> : null}
    {["transfer", "ready"].includes(phase) ? <div className="simulation-phase simulation-writing"><p className="plate-number">5 · Transfer</p><label htmlFor={`simulation-transfer-${spec.id}`}>{spec.prompts.transfer}</label><textarea id={`simulation-transfer-${spec.id}`} value={transfer} onChange={(event) => setTransfer(event.target.value)} rows={3} /><button type="button" disabled={!transfer.trim()} onClick={useAnalysis}>Add to my answer</button></div> : null}
    {message ? <p className="simulation-message" role="status">{message}</p> : null}
  </section>;
}

function MeasurementTable({ compiled, state }: { compiled: CompiledSimulation; state: SimulationRuntimeState }) {
  const variables = compiled.spec.variables;
  return <div className="simulation-table-wrap" tabIndex={0} aria-label="Scrollable recorded measurements"><table className="simulation-table"><caption>Measurements · {state.measurements.length} of {compiled.spec.dataCapture.maximumRows}</caption><thead><tr><th scope="col">Trial</th>{variables.map((variable) => <th key={variable.id} scope="col">{variable.label} ({variable.displayUnit.label})</th>)}</tr></thead><tbody>{state.measurements.length === 0 ? <tr><td colSpan={variables.length + 1}>No measurements yet.</td></tr> : state.measurements.map((measurement) => <tr key={measurement.index}><th scope="row">{measurement.index}</th>{variables.map((variable) => {
    const value = variable.role === "dependent" ? measurement.outputsSi[variable.id]! : measurement.inputsSi[variable.id]!;
    return <td key={variable.id}>{(value / variable.displayUnit.scaleToSi).toFixed(variable.precision)}</td>;
  })}</tr>)}</tbody></table></div>;
}

function SimulationSemanticFallback({ stepId, pending = false, onRetry }: { stepId: string; pending?: boolean; onRetry?: () => void }) {
  const titleId = `simulation-fallback-${stepId}`;
  return <section className="simulation-fallback" role="status" aria-labelledby={titleId}><p className="plate-number">Try another way</p><h3 id={titleId}>Interactive didn't open</h3><p>You can keep answering the question above.</p>{onRetry ? <button type="button" className="secondary-action" disabled={pending} onClick={onRetry}>{pending ? "Trying again..." : "Try again"}</button> : null}</section>;
}

function ProSimulationDialog({ challenge, pending, onCancel, onConfirm }: { challenge: PublicProviderAuthorizationChallenge; pending: boolean; onCancel: () => void; onConfirm: () => void }) {
  return <AccessibleDialog className="pro-confirmation-dialog" eyebrow="Confirm" title="Open this interactive?" description={<p>This uses <strong>{challenge.model}</strong> in Pro mode.</p>} pending={pending} onClose={onCancel}><div className="workspace-actions"><button type="button" className="text-button" disabled={pending} onClick={onCancel}>Not now</button><button type="button" disabled={pending} onClick={onConfirm}>Continue</button></div></AccessibleDialog>;
}

function buildDraft(compiled: CompiledSimulation, state: SimulationRuntimeState, analysis: string, explanation: string, transfer: string): string {
  const rows = state.measurements.map((measurement) => `Trial ${measurement.index}: ${compiled.spec.variables.map((variable) => {
    const value = variable.role === "dependent" ? measurement.outputsSi[variable.id]! : measurement.inputsSi[variable.id]!;
    return `${variable.label} ${(value / variable.displayUnit.scaleToSi).toFixed(variable.precision)} ${variable.displayUnit.label}`;
  }).join(", ")}`).join("\n");
  return `Prediction: ${state.prediction === "not_sure" ? "Not sure before measuring." : state.prediction}\n\nMeasurements:\n${rows}\n\nAnalysis: ${analysis.trim()}\n\nExplanation: ${explanation.trim()}\n\nTransfer: ${transfer.trim()}`;
}

function providerFallback(message?: string): SimulationFallback {
  return simulationFallbackSchema.parse({ schemaVersion: "simulation-fallback.v1", kind: "fallback", reason: "provider_unavailable", title: "Interactive didn't open", message: message ?? "Try again, or keep working with the question above.", semanticAlternative: "Make a prediction, compare two examples, and explain what changed.", evidenceEligible: false });
}

class VisualBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override componentDidCatch(): void { /* Renderer errors are intentionally contained and not logged with learner state. */ }
  override render(): ReactNode { return this.state.failed ? this.props.fallback : this.props.children; }
}
