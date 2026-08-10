import { useState } from "react";
import { sampleRelationship, type CompiledSimulation, type SimulationRuntimeState } from "@atlas/interactive-runtime";

export function TrustedVisualRenderer(props: {
  compiled: CompiledSimulation;
  state: SimulationRuntimeState;
  onAdvanceStep: () => void;
}) {
  if (props.compiled.spec.template === "relationship_plot") return <RelationshipPlot compiled={props.compiled} />;
  if (props.compiled.spec.template === "causal_stepper") return <CausalStepper compiled={props.compiled} state={props.state} onAdvanceStep={props.onAdvanceStep} />;
  if (props.compiled.spec.template === "restricted_spatial_3d") return <RestrictedSpatialScene compiled={props.compiled} state={props.state} />;
  return <VariableSystemDiagram compiled={props.compiled} state={props.state} />;
}

function RelationshipPlot({ compiled }: { compiled: CompiledSimulation }) {
  if (compiled.spec.template !== "relationship_plot") return null;
  const rows = sampleRelationship(compiled);
  const x = compiled.variables.get(compiled.spec.plot.xVariableId)!;
  const y = compiled.variables.get(compiled.spec.plot.yVariableId)!;
  const points = rows.map((row) => {
    const xValue = row.inputsSi[x.id]!;
    const yValue = row.outputsSi[y.id]!;
    const px = 36 + ((xValue - x.safeRange.minimumSi) / (x.safeRange.maximumSi - x.safeRange.minimumSi)) * 300;
    const py = 188 - ((yValue - y.safeRange.minimumSi) / (y.safeRange.maximumSi - y.safeRange.minimumSi)) * 150;
    return `${px},${py}`;
  }).join(" ");
  return <div className="simulation-visual-stack">
    <svg className="simulation-plot" viewBox="0 0 372 220" role="img" aria-labelledby="simulation-plot-title simulation-plot-description">
      <title id="simulation-plot-title">{y.label} against {x.label}</title>
      <desc id="simulation-plot-description">A bounded line plot. The same values are listed in the table immediately below.</desc>
      <path d="M36 18V188H350" className="simulation-axis" />
      <polyline points={points} className="simulation-line" />
      {points.split(" ").map((point, index) => {
        const [cx, cy] = point.split(",");
        return <circle key={index} cx={cx} cy={cy} r="3.5" className="simulation-point" />;
      })}
      <text x="190" y="214" textAnchor="middle">{x.label} ({x.displayUnit.label})</text>
      <text x="12" y="104" textAnchor="middle" transform="rotate(-90 12 104)">{y.label} ({y.displayUnit.label})</text>
    </svg>
    <table className="simulation-table"><caption>Graph values</caption><thead><tr><th scope="col">{x.label} ({x.displayUnit.label})</th><th scope="col">{y.label} ({y.displayUnit.label})</th></tr></thead><tbody>{rows.map((row) => <tr key={row.index}><td>{(row.inputsSi[x.id]! / x.displayUnit.scaleToSi).toFixed(x.precision)}</td><td>{(row.outputsSi[y.id]! / y.displayUnit.scaleToSi).toFixed(y.precision)}</td></tr>)}</tbody></table>
  </div>;
}

function CausalStepper({ compiled, state, onAdvanceStep }: { compiled: CompiledSimulation; state: SimulationRuntimeState; onAdvanceStep: () => void }) {
  if (compiled.spec.template !== "causal_stepper") return null;
  return <section className="causal-stepper" aria-labelledby="causal-stepper-title">
    <h4 id="causal-stepper-title">Ordered causal comparison</h4>
    <ol>{compiled.spec.steps.map((step, index) => <li key={step.id} aria-current={index === state.causalStepIndex ? "step" : undefined} className={index === state.causalStepIndex ? "active" : index < state.causalStepIndex ? "complete" : "pending"}><strong>{step.label}</strong><span>{step.description}</span></li>)}</ol>
    <button type="button" className="secondary-action" onClick={onAdvanceStep} disabled={state.causalStepIndex >= compiled.spec.steps.length - 1}>Advance to the next authored case</button>
  </section>;
}

function VariableSystemDiagram({ compiled, state }: { compiled: CompiledSimulation; state: SimulationRuntimeState }) {
  const outputId = compiled.outputIds[0]!;
  const output = compiled.variables.get(outputId)!;
  const latest = state.measurements.at(-1)?.outputsSi[outputId];
  const fraction = latest === undefined ? 0 : Math.max(0, Math.min(1, (latest - output.safeRange.minimumSi) / (output.safeRange.maximumSi - output.safeRange.minimumSi)));
  return <figure className="variable-system-figure">
    <div className="instrument-scale" aria-hidden="true"><span style={{ width: `${fraction * 100}%` }} /></div>
    <figcaption>{latest === undefined ? `Record a measurement to display ${output.label}.` : `${output.label}: ${(latest / output.displayUnit.scaleToSi).toFixed(output.precision)} ${output.displayUnit.label}. The measurement table repeats this value.`}</figcaption>
  </figure>;
}

function RestrictedSpatialScene({ compiled, state }: { compiled: CompiledSimulation; state: SimulationRuntimeState }) {
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotationEnabled, setRotationEnabled] = useState(true);
  const [zoomEnabled, setZoomEnabled] = useState(true);
  if (compiled.spec.template !== "restricted_spatial_3d") return null;
  const spec = compiled.spec;
  const scene = spec.scene;
  const scaleVariable = compiled.variables.get(scene.scaleVariableId)!;
  const scaleValueSi = state.controlsSi[scaleVariable.id]!;
  const scaleFraction = (scaleValueSi - scaleVariable.safeRange.minimumSi) / (scaleVariable.safeRange.maximumSi - scaleVariable.safeRange.minimumSi);
  const modelScale = 0.75 + Math.max(0, Math.min(1, scaleFraction)) * 0.5;
  const label = sceneLabel(scene.family);
  return <section className="restricted-spatial-scene" aria-labelledby="spatial-scene-title">
    <div className="spatial-scene-heading"><div><p className="plate-number">Allowlisted spatial scene</p><h4 id="spatial-scene-title">{label}</h4></div><p>{spec.spatialRationale}</p></div>
    <svg viewBox="0 0 480 230" role="img" aria-label={`${label}. Rotation changes only the viewpoint; the semantic geometry and measurements remain unchanged.`}>
      <g transform={`translate(240 115) scale(${zoom * modelScale}) rotate(${rotation})`}>
        <TrustedSpatialGeometry family={scene.family} />
      </g>
    </svg>
    <div className="spatial-control-toggles"><label><input type="checkbox" checked={rotationEnabled} onChange={(event) => setRotationEnabled(event.target.checked)} /> Allow rotation</label><label><input type="checkbox" checked={zoomEnabled} onChange={(event) => setZoomEnabled(event.target.checked)} /> Allow zoom</label></div>
    <div className="spatial-controls" aria-label="Spatial viewpoint controls">
      <button type="button" disabled={!rotationEnabled} onClick={() => setRotation((value) => value - 15)}>Rotate left</button>
      <button type="button" disabled={!rotationEnabled} onClick={() => setRotation((value) => value + 15)}>Rotate right</button>
      <button type="button" disabled={!zoomEnabled || zoom <= scene.minimumZoom} onClick={() => setZoom((value) => Math.max(scene.minimumZoom, value - 0.1))}>Zoom out</button>
      <button type="button" disabled={!zoomEnabled || zoom >= scene.maximumZoom} onClick={() => setZoom((value) => Math.min(scene.maximumZoom, value + 0.1))}>Zoom in</button>
    </div>
    <p>{scaleVariable.label}: {(scaleValueSi / scaleVariable.displayUnit.scaleToSi).toFixed(scaleVariable.precision)} {scaleVariable.displayUnit.label}. This declared variable changes the trusted geometry scale; rotation and zoom change only the viewpoint.</p>
    <p className="semantic-scene-summary">{sceneSummary(scene.family)}</p>
  </section>;
}

function TrustedSpatialGeometry({ family }: { family: "linear_molecule" | "vector_axes" | "orbital_orientation" | "membrane_transport" }) {
  if (family === "linear_molecule") return <>
    <line x1="-112" y1="0" x2="112" y2="0" className="molecule-bond" />
    <circle cx="-126" cy="0" r="27" className="terminal-atom" />
    <circle cx="0" cy="0" r="32" className="central-atom" />
    <circle cx="126" cy="0" r="27" className="terminal-atom" />
    <text x="-126" y="6" textAnchor="middle">A</text><text x="0" y="7" textAnchor="middle">B</text><text x="126" y="6" textAnchor="middle">A</text>
  </>;
  if (family === "vector_axes") return <>
    <circle cx="0" cy="0" r="8" className="central-atom" />
    <line x1="0" y1="0" x2="130" y2="0" className="molecule-bond" /><path d="M130 0 L112 -9 L112 9 Z" className="terminal-atom" />
    <line x1="0" y1="0" x2="-66" y2="-92" className="molecule-bond" /><path d="M-66 -92 L-47 -82 L-61 -71 Z" className="terminal-atom" />
    <line x1="0" y1="0" x2="-48" y2="92" className="molecule-bond" /><path d="M-48 92 L-47 71 L-29 80 Z" className="terminal-atom" />
    <text x="142" y="5">x</text><text x="-78" y="-98">y</text><text x="-60" y="108">z</text>
  </>;
  if (family === "orbital_orientation") return <>
    <line x1="-150" y1="0" x2="150" y2="0" className="molecule-bond" />
    <ellipse cx="-72" cy="0" rx="66" ry="38" className="terminal-atom" />
    <ellipse cx="72" cy="0" rx="66" ry="38" className="terminal-atom" />
    <circle cx="0" cy="0" r="16" className="central-atom" />
    <text x="0" y="62" textAnchor="middle">oriented axis</text>
  </>;
  return <>
    <line x1="-150" y1="-24" x2="150" y2="-24" className="molecule-bond" />
    <line x1="-150" y1="24" x2="150" y2="24" className="molecule-bond" />
    {[-120, -80, -40, 0, 40, 80, 120].map((x) => <g key={x}><circle cx={x} cy="-24" r="9" className="terminal-atom" /><circle cx={x} cy="24" r="9" className="terminal-atom" /></g>)}
    <circle cx="0" cy="-82" r="12" className="central-atom" /><path d="M0 -67 L0 67 M0 67 L-10 49 M0 67 L10 49" className="molecule-bond" />
    <text x="18" y="-77">solute</text><text x="18" y="83">transport direction</text>
  </>;
}

function sceneLabel(family: "linear_molecule" | "vector_axes" | "orbital_orientation" | "membrane_transport"): string {
  if (family === "vector_axes") return "Orthogonal vector axes";
  if (family === "orbital_orientation") return "Orbital orientation";
  if (family === "membrane_transport") return "Membrane transport orientation";
  return "Linear molecular geometry";
}

function sceneSummary(family: "linear_molecule" | "vector_axes" | "orbital_orientation" | "membrane_transport"): string {
  if (family === "linear_molecule") return "Semantic geometry: two equivalent terminal atoms lie on opposite sides of one central atom along a single straight axis. Viewpoint changes do not alter that relationship.";
  if (family === "vector_axes") return "Semantic geometry: three labeled axes share one origin and preserve their authored directions under viewpoint changes.";
  if (family === "orbital_orientation") return "Semantic geometry: two opposed lobes share a nucleus and one declared orientation axis; the picture does not imply a particle path.";
  return "Semantic geometry: a solute crosses a two-layer membrane along the declared transport direction; viewpoint changes do not change sides or direction.";
}
