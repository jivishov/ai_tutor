import { simulationSpecSchema, type SimulationSpec } from "@atlas/contracts";

const D0 = [0, 0, 0, 0, 0, 0, 0] as const;
const LENGTH = [0, 1, 0, 0, 0, 0, 0] as const;
const ACCELERATION = [0, 1, -2, 0, 0, 0, 0] as const;
const TIME = [0, 0, 1, 0, 0, 0, 0] as const;
const CONCENTRATION = [0, -3, 0, 0, 0, 1, 0] as const;
const CONCENTRATION_RATE = [0, -3, -1, 0, 0, 1, 0] as const;
const reviewedAt = "2026-07-17T12:00:00.000Z";

export function reviewedSimulationFixture(discipline: SimulationSpec["discipline"], objectiveId: string, observableCapability: string): SimulationSpec {
  if (discipline === "physics") return physicsPendulum(objectiveId, observableCapability);
  if (discipline === "chemistry") return chemistryLinearMolecule(objectiveId, observableCapability);
  if (discipline === "biology") return biologyEnzymeRate(objectiveId, observableCapability);
  return mathematicsLinearRelationship(objectiveId, observableCapability);
}

function mathematicsLinearRelationship(objectiveId: string, capability: string): SimulationSpec {
  return simulationSpecSchema.parse({
    ...common("10000000-0000-4000-8000-000000000017", objectiveId, capability, "mathematics", "Map a linear relationship", "Predict how y changes, adjust x, record at least two rows, and explain the constant rate of change.", 1701),
    template: "relationship_plot",
    variables: [
      variable("x", "Input x", "independent", D0, "unitless", 1, 0, 10, 1, 1, 2),
      variable("y", "Output y", "dependent", D0, "unitless", 1, 1, 21, 1, 1, 2)
    ],
    expressions: [{ outputVariableId: "y", rootNodeId: "sum", nodes: [
      { id: "two", type: "constant", value: 2 },
      { id: "x_ref", type: "variable", variableId: "x" },
      { id: "scaled_x", type: "multiply", operands: ["two", "x_ref"] },
      { id: "one", type: "constant", value: 1 },
      { id: "sum", type: "add", operands: ["scaled_x", "one"] }
    ] }],
    knownCases: [
      known("origin_case", "At x equals zero the intercept is one.", { x: 0 }, { y: 1 }, 1e-12),
      known("slope_case", "At x equals two the output is five.", { x: 2 }, { y: 5 }, 1e-12)
    ],
    invariants: [
      { id: "range_invariant", kind: "output_range", description: "The bounded plot remains within the declared y range.", outputVariableId: "y", minimumSi: 1, maximumSi: 21, tolerance: 1e-12 },
      { id: "monotonic_invariant", kind: "monotonic", description: "Increasing x cannot decrease y.", inputVariableId: "x", outputVariableId: "y", direction: "nondecreasing", fixedInputsSi: {}, samples: 6, tolerance: 1e-12 }
    ],
    limitingCases: [{ id: "intercept_limit", description: "At the lower x boundary the intercept remains one.", inputsSi: { x: 0 }, outputVariableId: "y", comparison: "approximately", expectedValueSi: 1, tolerance: 1e-12, scientificRationale: "The additive constant is the y-intercept." }],
    plot: { xVariableId: "x", yVariableId: "y", sampleCount: 11 },
    spatialRationale: null,
    accessibleAlternative: alternative("The relationship follows y = 2x + 1.", ["Input x", "Output y"]),
    prompts: prompts("Describe the numerical pattern in the table and graph.", "Explain why the rate of change is two and the intercept is one.", "Predict y for an x value outside the recorded rows while staying inside the declared range."),
    provenance: reviewed("cycle17-mathematics-linear-v1")
  });
}

function physicsPendulum(objectiveId: string, capability: string): SimulationSpec {
  return simulationSpecSchema.parse({
    ...common("20000000-0000-4000-8000-000000000017", objectiveId, capability, "physics", "Test a pendulum-period model", "Predict how length changes period, hold gravity controlled, record trials, and explain the square-root relationship.", 1702),
    template: "variable_system",
    variables: [
      variable("length", "Pendulum length", "independent", LENGTH, "m", 1, 0.25, 4, 1, 0.25, 2),
      variable("gravity", "Gravitational field strength", "controlled", ACCELERATION, "m/s^2", 1, 1, 20, 9.80665, 0.1, 3),
      variable("period", "Ideal period", "dependent", TIME, "s", 1, 0.5, 13, 2.0064092925890407, 0.05, 3)
    ],
    expressions: [{ outputVariableId: "period", rootNodeId: "period_root", nodes: [
      { id: "two_pi", type: "constant", value: 6.283185307179586 },
      { id: "length_ref", type: "variable", variableId: "length" },
      { id: "gravity_ref", type: "variable", variableId: "gravity" },
      { id: "ratio", type: "divide", operands: ["length_ref", "gravity_ref"] },
      { id: "half", type: "constant", value: 0.5, rational: { numerator: 1, denominator: 2 } },
      { id: "root", type: "power", operands: ["ratio", "half"] },
      { id: "period_root", type: "multiply", operands: ["two_pi", "root"] }
    ] }],
    knownCases: [known("earth_one_meter", "A one metre ideal pendulum under standard gravity has a period near 2.0064 seconds.", { length: 1, gravity: 9.80665 }, { period: 2.0064092925890407 }, 1e-10)],
    invariants: [
      { id: "period_range", kind: "output_range", description: "Every bounded trial remains inside the declared period range.", outputVariableId: "period", minimumSi: 0.5, maximumSi: 13, tolerance: 1e-9 },
      { id: "length_monotonic", kind: "monotonic", description: "At fixed gravity, increasing length cannot decrease ideal period.", inputVariableId: "length", outputVariableId: "period", direction: "nondecreasing", fixedInputsSi: { gravity: 9.80665 }, samples: 7, tolerance: 1e-10 }
    ],
    limitingCases: [{ id: "short_length", description: "At one quarter metre the ideal period is about one second under standard gravity.", inputsSi: { length: 0.25, gravity: 9.80665 }, outputVariableId: "period", comparison: "approximately", expectedValueSi: 2.0064092925890407 / 2, tolerance: 1e-10, scientificRationale: "Period scales with the square root of length in the small-angle idealization." }],
    measurementOutputIds: ["period"],
    spatialRationale: null,
    assumptions: ["The swing angle is small enough for the small-angle approximation.", "The string is massless and the pivot is frictionless."],
    limitations: ["The model does not represent large-angle motion, drag, string elasticity, or pivot friction."],
    accessibleAlternative: alternative("Use T = 2 pi times the square root of L divided by g.", ["Length (m)", "Gravity (m/s^2)", "Period (s)"]),
    prompts: prompts("Compare period ratios when length changes and gravity stays fixed.", "Explain why dimensional analysis leaves time after the square root.", "Predict the period on a world with a different gravitational field strength."),
    provenance: reviewed("cycle17-physics-pendulum-v1")
  });
}

function chemistryLinearMolecule(objectiveId: string, capability: string): SimulationSpec {
  return simulationSpecSchema.parse({
    ...common("30000000-0000-4000-8000-000000000017", objectiveId, capability, "chemistry", "Inspect a linear molecular geometry", "Predict how changing equal bond length changes end-to-end separation, rotate the authored model, measure, and explain the linear geometry.", 1703),
    template: "restricted_spatial_3d",
    variables: [
      variable("bond_length", "Equal bond length", "independent", LENGTH, "pm", 1e-12, 100e-12, 150e-12, 116e-12, 5e-12, 0),
      variable("atom_separation", "Terminal-atom separation", "dependent", LENGTH, "pm", 1e-12, 200e-12, 300e-12, 232e-12, 10e-12, 0)
    ],
    expressions: [{ outputVariableId: "atom_separation", rootNodeId: "separation", nodes: [
      { id: "two", type: "constant", value: 2 },
      { id: "bond_ref", type: "variable", variableId: "bond_length" },
      { id: "separation", type: "multiply", operands: ["two", "bond_ref"] }
    ] }],
    knownCases: [known("co2_scale_case", "Two equal 116 pm bonds produce a 232 pm terminal separation in the linear authored geometry.", { bond_length: 116e-12 }, { atom_separation: 232e-12 }, 1e-18)],
    invariants: [
      { id: "separation_range", kind: "output_range", description: "The terminal separation remains twice the bounded bond length.", outputVariableId: "atom_separation", minimumSi: 200e-12, maximumSi: 300e-12, tolerance: 1e-18 },
      { id: "bond_monotonic", kind: "monotonic", description: "Increasing equal bond length cannot decrease terminal separation.", inputVariableId: "bond_length", outputVariableId: "atom_separation", direction: "nondecreasing", fixedInputsSi: {}, samples: 6, tolerance: 1e-18 }
    ],
    limitingCases: [{ id: "minimum_bond", description: "At the minimum authored bond length the terminal separation is 200 pm.", inputsSi: { bond_length: 100e-12 }, outputVariableId: "atom_separation", comparison: "approximately", expectedValueSi: 200e-12, tolerance: 1e-18, scientificRationale: "In a 180 degree linear geometry the two equal bond vectors extend in opposite directions." }],
    scene: { family: "linear_molecule", scaleVariableId: "bond_length", rotationEnabled: true, zoomEnabled: true, minimumZoom: 0.6, maximumZoom: 2 },
    spatialRationale: "Depth and orientation are construct-relevant because the learner must distinguish a linear 180 degree arrangement from a merely adjacent two-dimensional drawing.",
    assumptions: ["The renderer shows an authored idealized linear triatomic geometry with equal bonds."],
    limitations: ["The scene does not calculate electron density, vibration, bond energetics, or molecular dynamics."],
    accessibleAlternative: alternative("A central atom lies between two terminal atoms on one straight axis; the terminal separation is twice one bond length.", ["Bond length (pm)", "Terminal separation (pm)", "Geometry"]),
    prompts: prompts("Compare bond length with terminal-atom separation in the table.", "Explain why rotation changes the view but not the 180 degree geometry or measured separation.", "Contrast this linear arrangement with a bent triatomic arrangement without claiming an unmodeled bond angle."),
    provenance: reviewed("cycle17-chemistry-linear-molecule-v1")
  });
}

function biologyEnzymeRate(objectiveId: string, capability: string): SimulationSpec {
  return simulationSpecSchema.parse({
    ...common("40000000-0000-4000-8000-000000000017", objectiveId, capability, "biology", "Trace a saturating enzyme-rate model", "Predict the rate response, advance through bounded substrate cases, record measurements, and explain saturation without claiming a complete cell model.", 1704),
    template: "causal_stepper",
    variables: [
      variable("substrate", "Substrate concentration", "independent", CONCENTRATION, "mol/m^3", 1, 0, 10, 0, 0.5, 2),
      variable("vmax", "Maximum modeled rate", "controlled", CONCENTRATION_RATE, "mol/(m^3 s)", 1, 1, 5, 4, 0.5, 2),
      variable("km", "Half-rate concentration", "controlled", CONCENTRATION, "mol/m^3", 1, 0.5, 5, 2, 0.5, 2),
      variable("rate", "Modeled reaction rate", "dependent", CONCENTRATION_RATE, "mol/(m^3 s)", 1, 0, 5, 0, 0.1, 2)
    ],
    expressions: [{ outputVariableId: "rate", rootNodeId: "rate_root", nodes: [
      { id: "substrate_ref", type: "variable", variableId: "substrate" },
      { id: "vmax_ref", type: "variable", variableId: "vmax" },
      { id: "km_ref", type: "variable", variableId: "km" },
      { id: "numerator", type: "multiply", operands: ["vmax_ref", "substrate_ref"] },
      { id: "denominator", type: "add", operands: ["km_ref", "substrate_ref"] },
      { id: "rate_root", type: "divide", operands: ["numerator", "denominator"] }
    ] }],
    knownCases: [
      known("zero_substrate", "With no substrate the modeled rate is zero.", { substrate: 0, vmax: 4, km: 2 }, { rate: 0 }, 1e-12),
      known("half_rate", "When substrate equals Km the modeled rate is half Vmax.", { substrate: 2, vmax: 4, km: 2 }, { rate: 2 }, 1e-12)
    ],
    invariants: [
      { id: "rate_range", kind: "output_range", description: "The bounded rate remains nonnegative and no greater than the declared maximum.", outputVariableId: "rate", minimumSi: 0, maximumSi: 5, tolerance: 1e-12 },
      { id: "substrate_monotonic", kind: "monotonic", description: "At fixed Vmax and Km, increasing substrate cannot decrease modeled rate.", inputVariableId: "substrate", outputVariableId: "rate", direction: "nondecreasing", fixedInputsSi: { vmax: 4, km: 2 }, samples: 8, tolerance: 1e-12 }
    ],
    limitingCases: [{ id: "bounded_saturation", description: "At high bounded substrate the rate remains below Vmax.", inputsSi: { substrate: 10, vmax: 4, km: 2 }, outputVariableId: "rate", comparison: "at_most", expectedValueSi: 4, tolerance: 1e-12, scientificRationale: "The denominator grows with substrate, so the idealized rate approaches but does not exceed Vmax." }],
    steps: [
      { id: "empty_case", label: "No substrate", description: "Establish the zero-substrate boundary.", setVariablesSi: { substrate: 0 } },
      { id: "half_case", label: "Substrate equals Km", description: "Observe the half-rate known case.", setVariablesSi: { substrate: 2 } },
      { id: "saturation_case", label: "Higher substrate", description: "Observe bounded approach toward Vmax.", setVariablesSi: { substrate: 8 } }
    ],
    spatialRationale: null,
    assumptions: ["The activity uses a single-substrate saturating rate model with fixed Vmax and Km during each comparison."],
    limitations: ["The model omits inhibition, cooperativity, transport, competing reactions, enzyme degradation, and cellular regulation."],
    accessibleAlternative: alternative("Use rate = Vmax times substrate divided by Km plus substrate.", ["Substrate", "Vmax", "Km", "Modeled rate"]),
    prompts: prompts("Compare the change in rate across the ordered substrate cases.", "Explain why the rate approaches Vmax without treating this model as a complete cellular mechanism.", "Predict how increasing Km would change the rate at the same substrate concentration."),
    provenance: reviewed("cycle17-biology-enzyme-rate-v1")
  });
}

function common(id: string, objectiveId: string, observableCapability: string, discipline: SimulationSpec["discipline"], title: string, instructions: string, seed: number) {
  return {
    schemaVersion: "simulation.v2" as const,
    id,
    objectiveBinding: { objectiveId, observableCapability, targetEvidence: ["A committed prediction", "A controlled comparison with recorded measurements", "An explanation and transfer response"] },
    discipline,
    learnerMission: { title, instructions, estimatedMinutes: 8 },
    prediction: { prompt: "What pattern do you expect before changing the controls? State a reason, or choose Not sure.", allowNotSure: true as const },
    assumptions: ["Only the variables and relationships declared in this bounded model are represented."],
    limitations: ["The activity is a learning model, not a claim that omitted effects are negligible in every real system."],
    dataCapture: { maximumRows: 16, graphPointLimit: 32, maximumEvaluations: 1_024 },
    seed
  };
}

function variable(id: string, label: string, role: "independent" | "controlled" | "dependent", unitSignature: readonly [number, number, number, number, number, number, number], labelUnit: string, scaleToSi: number, minimumSi: number, maximumSi: number, defaultSi: number, stepSi: number, precision: number) {
  return { id, label, role, unitSignature, displayUnit: { label: labelUnit, scaleToSi }, safeRange: { minimumSi, maximumSi, defaultSi, stepSi }, precision, measurementNoise: { kind: "none" as const } };
}

function known(id: string, description: string, inputsSi: Record<string, number>, expectedOutputsSi: Record<string, number>, tolerance: number) {
  return { id, description, inputsSi, expectedOutputsSi, tolerance };
}

function prompts(analysis: string, explanation: string, transfer: string) {
  return { analysis, explanation, transfer };
}

function alternative(summary: string, tableColumns: string[]) {
  return { summary, instructions: "Use the labeled controls and the semantic measurement table. Every visual result is repeated as text and numeric data.", tableColumns };
}

function reviewed(reviewId: string) {
  return { origin: "reviewed_fixture" as const, reviewId, authoredAt: reviewedAt };
}
