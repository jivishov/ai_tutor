import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { reviewedSimulationFixture } from "./fixtures.js";
import {
  applySimulationAction,
  compileSimulationSpec,
  createSimulationState,
  evaluateSimulation,
  replayIdentity,
  replaySimulation,
  validateSimulationSpec
} from "./runtime.js";

describe("simulation.v2 scientific runtime", () => {
  it("validates reviewed known cases, invariants, limiting behavior, and SI dimensions in all four disciplines", () => {
    for (const discipline of ["mathematics", "physics", "chemistry", "biology"] as const) {
      const result = validateSimulationSpec(reviewedSimulationFixture(discipline, randomUUID(), `Learner can use the reviewed ${discipline} model.`));
      expect(result.valid, discipline).toBe(true);
    }
    const physics = compileSimulationSpec(reviewedSimulationFixture("physics", randomUUID(), "Learner can test pendulum period."));
    expect(evaluateSimulation(physics, { length: 1, gravity: 9.80665 }).period).toBeCloseTo(2.0064092925890407, 12);
    expect(physics.expressions.get("period")?.dimension).toEqual([0, 0, 1, 0, 0, 0, 0]);
  });

  it("produces byte-equivalent measurements for identical spec, seed, and actions after reset and replay", () => {
    const spec = reviewedSimulationFixture("mathematics", randomUUID(), "Learner can interpret a linear relationship.");
    const noisy = {
      ...spec,
      variables: spec.variables.map((variable) => variable.id === "y" ? { ...variable, measurementNoise: { kind: "uniform" as const, amplitudeSi: 0.05, rationale: "A bounded display-precision exercise." } } : variable)
    };
    const compiled = compileSimulationSpec(noisy);
    const actions = [
      { kind: "predict", response: "The output should increase." },
      { kind: "set_variable", variableId: "x", valueSi: 2 },
      { kind: "record_measurement" },
      { kind: "set_variable", variableId: "x", valueSi: 4 },
      { kind: "record_measurement" }
    ] as const;
    const first = replaySimulation(compiled, actions);
    const reset = createSimulationState(compiled);
    expect(reset.measurements).toEqual([]);
    expect(replayIdentity(replaySimulation(compiled, actions))).toBe(replayIdentity(first));
  });

  it("requires prediction before manipulation and enforces row bounds", () => {
    const source = reviewedSimulationFixture("mathematics", randomUUID(), "Learner can interpret a linear relationship.");
    const compiled = compileSimulationSpec({ ...source, dataCapture: { ...source.dataCapture, maximumRows: 3 } });
    expect(() => applySimulationAction(compiled, createSimulationState(compiled), { kind: "record_measurement" })).toThrow(/prediction/i);
    let state = applySimulationAction(compiled, createSimulationState(compiled), { kind: "predict", response: "not_sure" });
    state = applySimulationAction(compiled, state, { kind: "record_measurement" });
    expect(() => applySimulationAction(compiled, state, { kind: "record_measurement" })).toThrow(/change at least one/i);
    for (let index = 1; index < compiled.spec.dataCapture.maximumRows; index += 1) {
      state = applySimulationAction(compiled, state, { kind: "set_variable", variableId: "x", valueSi: index + 1 });
      state = applySimulationAction(compiled, state, { kind: "record_measurement" });
    }
    expect(() => applySimulationAction(compiled, state, { kind: "record_measurement" })).toThrow(/row limit/i);
  });

  it("rejects unknown fields, excessive rows, cycles, bad arity, and unit mismatches", () => {
    const source = reviewedSimulationFixture("mathematics", randomUUID(), "Learner can interpret a linear relationship.");
    expect(validateSimulationSpec({ ...source, executableCode: "return 1" }).valid).toBe(false);
    expect(validateSimulationSpec({ ...source, dataCapture: { ...source.dataCapture, maximumRows: 65 } }).valid).toBe(false);
    const expression = source.expressions[0]!;
    const cycle = { ...source, expressions: [{ ...expression, nodes: expression.nodes.map((node) => node.id === "sum" ? { id: "sum", type: "add" as const, operands: ["sum", "one"] } : node) }] };
    expect(issues(cycle)).toContain("cyclic_dependency");
    const badArity = { ...source, expressions: [{ ...expression, nodes: expression.nodes.map((node) => node.id === "sum" ? { id: "sum", type: "add" as const, operands: ["one"] } : node) }] };
    expect(validateSimulationSpec(badArity).valid).toBe(false);
    const badUnits = { ...source, variables: source.variables.map((variable) => variable.id === "y" ? { ...variable, unitSignature: [0, 1, 0, 0, 0, 0, 0] as const } : variable) };
    expect(issues(badUnits)).toContain("output_dimension_mismatch");
  });

  it("rejects affine display units, zero denominators, non-normalized powers, and invalid rational-power domains", () => {
    const math = reviewedSimulationFixture("mathematics", randomUUID(), "Learner can interpret a linear relationship.");
    const affine = { ...math, variables: math.variables.map((variable) => variable.id === "x" ? { ...variable, displayUnit: { ...variable.displayUnit, offsetToSi: 273.15 } } : variable) };
    expect(validateSimulationSpec(affine).valid).toBe(false);
    const division = { ...math, expressions: [{ outputVariableId: "y", rootNodeId: "quotient", nodes: [
      { id: "one", type: "constant" as const, value: 1 },
      { id: "x_ref", type: "variable" as const, variableId: "x" },
      { id: "quotient", type: "divide" as const, operands: ["one", "x_ref"] as [string, string] }
    ] }], knownCases: [{ ...math.knownCases[0]!, expectedOutputsSi: { y: 1 } }] };
    expect(issues(division)).toContain("division_by_zero");
    const physics = reviewedSimulationFixture("physics", randomUUID(), "Learner can test pendulum period.");
    const nonNormalized = { ...physics, expressions: physics.expressions.map((candidate) => ({ ...candidate, nodes: candidate.nodes.map((node) => node.id === "half" ? { ...node, value: 0.5, rational: { numerator: 2, denominator: 4 } } : node) })) };
    expect(validateSimulationSpec(nonNormalized).valid).toBe(false);
    const negativeBase = {
      ...physics,
      variables: physics.variables.map((variable) => variable.id === "length" ? { ...variable, safeRange: { minimumSi: -1, maximumSi: 4, defaultSi: -1, stepSi: 0.25 } } : variable),
      knownCases: [{ ...physics.knownCases[0]!, inputsSi: { length: -1, gravity: 9.80665 } }]
    };
    expect(issues(negativeBase)).toContain("power_domain_invalid");
  });
});

function issues(input: unknown): string {
  const result = validateSimulationSpec(input);
  return result.valid ? "" : result.issues.map((issue) => issue.code).join(",");
}
