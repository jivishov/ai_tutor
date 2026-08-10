import {
  simulationSpecSchema,
  type ExpressionNode,
  type RationalConstant,
  type SiDimensionVector,
  type SimulationExpression,
  type SimulationSpec,
  type SimulationVariable
} from "@atlas/contracts";

const DIMENSIONLESS: SiDimensionVector = [0, 0, 0, 0, 0, 0, 0];
const MAX_TOTAL_NODES = 128;
const MAX_GRAPH_DEPTH = 16;
const MAX_CONTROL_STEPS = 256;

export type SimulationValidationIssue = Readonly<{ code: string; path: string; message: string }>;
export type SimulationValidationResult =
  | Readonly<{ valid: true; spec: SimulationSpec; compiled: CompiledSimulation }>
  | Readonly<{ valid: false; issues: readonly SimulationValidationIssue[] }>;

export type CompiledExpression = Readonly<{
  definition: SimulationExpression;
  dimension: SiDimensionVector;
  nodes: ReadonlyMap<string, ExpressionNode>;
}>;

export type CompiledSimulation = Readonly<{
  spec: SimulationSpec;
  variables: ReadonlyMap<string, SimulationVariable>;
  expressions: ReadonlyMap<string, CompiledExpression>;
  controllableIds: readonly string[];
  outputIds: readonly string[];
}>;

export type SimulationMeasurement = Readonly<{
  index: number;
  inputsSi: Readonly<Record<string, number>>;
  outputsSi: Readonly<Record<string, number>>;
  displayValues: Readonly<Record<string, string>>;
}>;

export type SimulationReplayAction =
  | Readonly<{ kind: "predict"; response: string | "not_sure" }>
  | Readonly<{ kind: "set_variable"; variableId: string; valueSi: number }>
  | Readonly<{ kind: "advance_step" }>
  | Readonly<{ kind: "record_measurement" }>;

export type SimulationRuntimeState = Readonly<{
  prediction: string | "not_sure" | null;
  controlsSi: Readonly<Record<string, number>>;
  causalStepIndex: number;
  measurements: readonly SimulationMeasurement[];
  actions: readonly SimulationReplayAction[];
}>;

export class SimulationValidationError extends Error {
  constructor(readonly issues: readonly SimulationValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
    this.name = "SimulationValidationError";
  }
}

export class SimulationEvaluationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "SimulationEvaluationError";
  }
}

export function validateSimulationSpec(input: unknown): SimulationValidationResult {
  const parsed = simulationSpecSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => ({ code: "schema_invalid", path: issue.path.join("."), message: issue.message }))
    };
  }
  try {
    const compiled = compileParsedSpec(parsed.data);
    validateScientificClaims(compiled);
    return { valid: true, spec: parsed.data, compiled };
  } catch (error) {
    if (error instanceof SimulationValidationError) return { valid: false, issues: error.issues };
    if (error instanceof SimulationEvaluationError) return { valid: false, issues: [{ code: error.code, path: "expressions", message: error.message }] };
    throw error;
  }
}

export function compileSimulationSpec(input: unknown): CompiledSimulation {
  const result = validateSimulationSpec(input);
  if (!result.valid) throw new SimulationValidationError(result.issues);
  return result.compiled;
}

export function evaluateSimulation(compiled: CompiledSimulation, suppliedInputs: Readonly<Record<string, number>>, budget?: { remaining: number }): Readonly<Record<string, number>> {
  const inputs = normalizeInputs(compiled, suppliedInputs);
  const evaluationBudget = budget ?? { remaining: compiled.spec.dataCapture.maximumEvaluations };
  const outputs: Record<string, number> = {};
  for (const outputId of compiled.outputIds) {
    const expression = compiled.expressions.get(outputId);
    if (!expression) throw new SimulationEvaluationError("missing_expression", `No expression exists for ${outputId}`);
    const value = evaluateExpression(expression, inputs, evaluationBudget);
    const variable = compiled.variables.get(outputId)!;
    assertInSafeRange(variable, value, `Output ${outputId}`);
    outputs[outputId] = value;
  }
  return Object.freeze(outputs);
}

export function createSimulationState(compiled: CompiledSimulation): SimulationRuntimeState {
  return Object.freeze({
    prediction: null,
    controlsSi: Object.freeze(Object.fromEntries(compiled.controllableIds.map((id) => [id, compiled.variables.get(id)!.safeRange.defaultSi]))),
    causalStepIndex: 0,
    measurements: Object.freeze([]),
    actions: Object.freeze([])
  });
}

export function applySimulationAction(compiled: CompiledSimulation, state: SimulationRuntimeState, action: SimulationReplayAction): SimulationRuntimeState {
  if (action.kind === "predict") {
    if (state.prediction !== null) throw new SimulationEvaluationError("prediction_already_committed", "Reset before replacing a committed prediction");
    const response = action.response === "not_sure" ? action.response : action.response.trim();
    if (!response) throw new SimulationEvaluationError("prediction_required", "Enter a prediction or choose Not sure");
    return freezeState({ ...state, prediction: response, actions: [...state.actions, { ...action, response }] });
  }
  if (state.prediction === null) throw new SimulationEvaluationError("prediction_required", "Commit a prediction or choose Not sure before manipulating controls");
  if (action.kind === "set_variable") {
    const variable = compiled.variables.get(action.variableId);
    if (!variable || variable.role === "dependent") throw new SimulationEvaluationError("control_invalid", `${action.variableId} is not an adjustable variable`);
    assertInSafeRange(variable, action.valueSi, `Control ${action.variableId}`);
    return freezeState({ ...state, controlsSi: { ...state.controlsSi, [action.variableId]: action.valueSi }, actions: [...state.actions, action] });
  }
  if (action.kind === "advance_step") {
    if (compiled.spec.template !== "causal_stepper") throw new SimulationEvaluationError("action_invalid", "Only causal steppers support advance_step");
    const nextIndex = Math.min(compiled.spec.steps.length - 1, state.causalStepIndex + 1);
    const step = compiled.spec.steps[nextIndex]!;
    let next = freezeState({ ...state, causalStepIndex: nextIndex, actions: [...state.actions, action] });
    for (const [variableId, valueSi] of Object.entries(step.setVariablesSi)) {
      next = applySimulationActionWithoutHistory(compiled, next, { kind: "set_variable", variableId, valueSi });
    }
    return next;
  }
  if (state.measurements.length >= compiled.spec.dataCapture.maximumRows) throw new SimulationEvaluationError("row_limit_exceeded", "The measurement row limit has been reached");
  if (state.measurements.some((measurement) => compiled.controllableIds.every((id) => Object.is(measurement.inputsSi[id], state.controlsSi[id])))) {
    throw new SimulationEvaluationError("duplicate_measurement", "Change at least one independent or controlled variable before recording another measurement");
  }
  const rawOutputs = evaluateSimulation(compiled, state.controlsSi);
  const outputs: Record<string, number> = {};
  const displayValues: Record<string, string> = {};
  for (const outputId of compiled.outputIds) {
    const variable = compiled.variables.get(outputId)!;
    const raw = rawOutputs[outputId]!;
    const noise = variable.measurementNoise;
    const value = noise?.kind === "uniform"
      ? raw + deterministicUnitNoise(compiled.spec.seed, state.measurements.length, outputId) * noise.amplitudeSi
      : raw;
    assertInSafeRange(variable, value, `Measured output ${outputId}`);
    outputs[outputId] = value;
    displayValues[outputId] = `${(value / variable.displayUnit.scaleToSi).toFixed(variable.precision)} ${variable.displayUnit.label}`;
  }
  const measurement: SimulationMeasurement = Object.freeze({
    index: state.measurements.length + 1,
    inputsSi: Object.freeze({ ...state.controlsSi }),
    outputsSi: Object.freeze(outputs),
    displayValues: Object.freeze(displayValues)
  });
  return freezeState({ ...state, measurements: [...state.measurements, measurement], actions: [...state.actions, action] });
}

export function resetSimulationState(compiled: CompiledSimulation): SimulationRuntimeState {
  return createSimulationState(compiled);
}

export function replaySimulation(compiled: CompiledSimulation, actions: readonly SimulationReplayAction[]): SimulationRuntimeState {
  return actions.reduce((state, action) => applySimulationAction(compiled, state, action), createSimulationState(compiled));
}

export function replayIdentity(state: SimulationRuntimeState): string {
  return JSON.stringify(state);
}

export function sampleRelationship(compiled: CompiledSimulation): readonly SimulationMeasurement[] {
  if (compiled.spec.template !== "relationship_plot") throw new SimulationEvaluationError("template_invalid", "Relationship sampling requires a relationship_plot spec");
  const x = compiled.variables.get(compiled.spec.plot.xVariableId)!;
  const count = Math.min(compiled.spec.plot.sampleCount, compiled.spec.dataCapture.graphPointLimit);
  const initial = applySimulationAction(compiled, createSimulationState(compiled), { kind: "predict", response: "not_sure" });
  let state = initial;
  for (let index = 0; index < count; index += 1) {
    const valueSi = x.safeRange.minimumSi + ((x.safeRange.maximumSi - x.safeRange.minimumSi) * index) / Math.max(1, count - 1);
    state = applySimulationAction(compiled, state, { kind: "set_variable", variableId: x.id, valueSi });
    state = applySimulationAction(compiled, state, { kind: "record_measurement" });
  }
  return state.measurements;
}

function compileParsedSpec(spec: SimulationSpec): CompiledSimulation {
  const issues: SimulationValidationIssue[] = [];
  const variables = uniqueMap(spec.variables, "variables", issues);
  const controllableIds = spec.variables.filter((variable) => variable.role !== "dependent").map((variable) => variable.id);
  const outputIds = spec.variables.filter((variable) => variable.role === "dependent").map((variable) => variable.id);
  if (controllableIds.length === 0) issues.push(issue("variables", "missing_control", "At least one independent or controlled variable is required"));
  if (outputIds.length === 0) issues.push(issue("variables", "missing_output", "At least one dependent variable is required"));
  for (const variable of spec.variables) {
    const steps = (variable.safeRange.maximumSi - variable.safeRange.minimumSi) / variable.safeRange.stepSi;
    if (!Number.isFinite(steps) || steps > MAX_CONTROL_STEPS) issues.push(issue(`variables.${variable.id}.safeRange`, "unsafe_range", `Control ranges may contain at most ${MAX_CONTROL_STEPS} steps`));
    if (variable.measurementNoise?.kind === "uniform" && variable.measurementNoise.amplitudeSi > (variable.safeRange.maximumSi - variable.safeRange.minimumSi) * 0.2) {
      issues.push(issue(`variables.${variable.id}.measurementNoise`, "noise_out_of_range", "Measurement noise cannot exceed 20% of the declared safe range"));
    }
  }
  const expressions = new Map<string, CompiledExpression>();
  let totalNodes = 0;
  for (const expression of spec.expressions) {
    totalNodes += expression.nodes.length;
    if (!outputIds.includes(expression.outputVariableId)) {
      issues.push(issue(`expressions.${expression.outputVariableId}`, "output_reference_invalid", "Expressions may target only declared dependent variables"));
      continue;
    }
    if (expressions.has(expression.outputVariableId)) {
      issues.push(issue(`expressions.${expression.outputVariableId}`, "duplicate_output", "Each dependent variable requires exactly one expression"));
      continue;
    }
    const nodes = uniqueMap(expression.nodes, `expressions.${expression.outputVariableId}.nodes`, issues);
    if (!nodes.has(expression.rootNodeId)) issues.push(issue(`expressions.${expression.outputVariableId}.rootNodeId`, "root_missing", "The expression root must reference a declared node"));
    try {
      const dimension = inferExpressionDimension(expression, nodes, variables, issues);
      const declared = variables.get(expression.outputVariableId)?.unitSignature;
      if (declared && !sameDimension(dimension, declared)) issues.push(issue(`expressions.${expression.outputVariableId}`, "output_dimension_mismatch", "The computed dimension does not match the declared dependent variable"));
      expressions.set(expression.outputVariableId, Object.freeze({ definition: expression, dimension, nodes }));
    } catch (error) {
      if (error instanceof SimulationValidationError) issues.push(...error.issues);
      else throw error;
    }
  }
  if (totalNodes > MAX_TOTAL_NODES) issues.push(issue("expressions", "node_limit_exceeded", `A spec may contain at most ${MAX_TOTAL_NODES} expression nodes`));
  for (const outputId of outputIds) if (!expressions.has(outputId)) issues.push(issue(`expressions.${outputId}`, "expression_missing", "Every dependent variable requires an expression"));
  validateTemplateBindings(spec, variables, issues);
  if (issues.length > 0) throw new SimulationValidationError(issues);
  return Object.freeze({ spec, variables, expressions, controllableIds: Object.freeze(controllableIds), outputIds: Object.freeze(outputIds) });
}

function inferExpressionDimension(expression: SimulationExpression, nodes: ReadonlyMap<string, ExpressionNode>, variables: ReadonlyMap<string, SimulationVariable>, issues: SimulationValidationIssue[]): SiDimensionVector {
  const visiting = new Set<string>();
  const memo = new Map<string, SiDimensionVector>();
  const visit = (nodeId: string, depth: number): SiDimensionVector => {
    if (depth > MAX_GRAPH_DEPTH) throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${nodeId}`, "depth_limit_exceeded", `Expression depth may not exceed ${MAX_GRAPH_DEPTH}`)]);
    const cached = memo.get(nodeId);
    if (cached) return cached;
    if (visiting.has(nodeId)) throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${nodeId}`, "cyclic_dependency", "Expression dependencies must be acyclic")]);
    const node = nodes.get(nodeId);
    if (!node) throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${nodeId}`, "reference_missing", "Every operand must reference a declared node")]);
    visiting.add(nodeId);
    let dimension: SiDimensionVector;
    if (node.type === "constant") {
      dimension = node.unitSignature ?? DIMENSIONLESS;
      if (node.rational) validateRationalConstant(node.value, node.rational, dimension, expression.outputVariableId, node.id, issues);
    } else if (node.type === "variable") {
      const variable = variables.get(node.variableId);
      if (!variable) throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${node.id}.variableId`, "variable_missing", "Variable nodes must reference a declared variable")]);
      if (variable.role === "dependent") throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${node.id}.variableId`, "dependent_expression_reference", "Dependent outputs cannot be used as expression inputs")]);
      dimension = variable.unitSignature;
    } else {
      const operandDimensions = node.operands.map((operand) => visit(operand, depth + 1));
      if (node.type === "add" || node.type === "subtract" || node.type === "min" || node.type === "max") {
        if (operandDimensions.some((candidate) => !sameDimension(candidate, operandDimensions[0]!))) throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${node.id}`, "operand_dimension_mismatch", `${node.type} requires identical operand dimensions`)]);
        dimension = operandDimensions[0]!;
      } else if (node.type === "multiply") {
        dimension = operandDimensions.reduce(addDimensions, DIMENSIONLESS);
      } else if (node.type === "divide") {
        dimension = subtractDimensions(operandDimensions[0]!, operandDimensions[1]!);
      } else {
        const exponentNode = nodes.get(node.operands[1]);
        if (exponentNode?.type !== "constant" || !exponentNode.rational || !sameDimension(exponentNode.unitSignature ?? DIMENSIONLESS, DIMENSIONLESS)) {
          throw new SimulationValidationError([issue(`expressions.${expression.outputVariableId}.${node.id}`, "power_exponent_invalid", "Power exponents must be normalized dimensionless rational constants")]);
        }
        dimension = scaleDimension(operandDimensions[0]!, exponentNode.rational, expression.outputVariableId, node.id);
      }
    }
    visiting.delete(nodeId);
    memo.set(nodeId, dimension);
    return dimension;
  };
  return visit(expression.rootNodeId, 1);
}

function validateScientificClaims(compiled: CompiledSimulation): void {
  const issues: SimulationValidationIssue[] = [];
  const budget = { remaining: compiled.spec.dataCapture.maximumEvaluations };
  const controllable = new Set(compiled.controllableIds);
  const outputs = new Set(compiled.outputIds);
  const claimIds = new Set<string>();
  for (const claim of [...compiled.spec.knownCases, ...compiled.spec.invariants, ...compiled.spec.limitingCases]) {
    if (claimIds.has(claim.id)) issues.push(issue(`claims.${claim.id}`, "duplicate_claim", "Known cases, invariants, and limiting cases require unique ids"));
    claimIds.add(claim.id);
  }
  for (const known of compiled.spec.knownCases) {
    validateInputKeys(known.inputsSi, controllable, compiled.controllableIds, `knownCases.${known.id}.inputsSi`, issues);
    validateOutputKeys(known.expectedOutputsSi, outputs, compiled.outputIds, `knownCases.${known.id}.expectedOutputsSi`, issues);
    if (issues.length > 0) continue;
    const actual = evaluateSimulation(compiled, known.inputsSi, budget);
    for (const outputId of compiled.outputIds) {
      if (Math.abs(actual[outputId]! - known.expectedOutputsSi[outputId]!) > known.tolerance) issues.push(issue(`knownCases.${known.id}.${outputId}`, "known_case_failed", "The evaluated output does not match the reviewed known case"));
    }
  }
  for (const invariant of compiled.spec.invariants) {
    if (!outputs.has(invariant.outputVariableId)) {
      issues.push(issue(`invariants.${invariant.id}.outputVariableId`, "output_reference_invalid", "Invariant output must be declared"));
      continue;
    }
    if (invariant.kind === "output_range") {
      if (invariant.minimumSi > invariant.maximumSi) issues.push(issue(`invariants.${invariant.id}`, "invariant_range_invalid", "Invariant minimum cannot exceed its maximum"));
      for (const sample of sampledInputs(compiled, 5)) {
        const value = evaluateSimulation(compiled, sample, budget)[invariant.outputVariableId]!;
        if (value < invariant.minimumSi - invariant.tolerance || value > invariant.maximumSi + invariant.tolerance) issues.push(issue(`invariants.${invariant.id}`, "invariant_failed", "A bounded sample violates the declared output invariant"));
      }
      continue;
    }
    const input = compiled.variables.get(invariant.inputVariableId);
    if (!input || input.role === "dependent") {
      issues.push(issue(`invariants.${invariant.id}.inputVariableId`, "input_reference_invalid", "Monotonic invariants require a controllable input"));
      continue;
    }
    for (const key of Object.keys(invariant.fixedInputsSi)) if (!controllable.has(key) || key === input.id) issues.push(issue(`invariants.${invariant.id}.fixedInputsSi.${key}`, "fixed_input_invalid", "Fixed inputs must reference other controllable variables"));
    let previous: number | null = null;
    for (let index = 0; index < invariant.samples; index += 1) {
      const valueSi = input.safeRange.minimumSi + ((input.safeRange.maximumSi - input.safeRange.minimumSi) * index) / (invariant.samples - 1);
      const value = evaluateSimulation(compiled, { ...invariant.fixedInputsSi, [input.id]: valueSi }, budget)[invariant.outputVariableId]!;
      if (previous !== null) {
        const violation = invariant.direction === "nondecreasing" ? value < previous - invariant.tolerance : value > previous + invariant.tolerance;
        if (violation) issues.push(issue(`invariants.${invariant.id}`, "invariant_failed", "Bounded samples violate the declared monotonic direction"));
      }
      previous = value;
    }
  }
  for (const limiting of compiled.spec.limitingCases) {
    validateInputKeys(limiting.inputsSi, controllable, compiled.controllableIds, `limitingCases.${limiting.id}.inputsSi`, issues);
    if (!outputs.has(limiting.outputVariableId)) issues.push(issue(`limitingCases.${limiting.id}.outputVariableId`, "output_reference_invalid", "Limiting-case output must be declared"));
    if (issues.length > 0) continue;
    const actual = evaluateSimulation(compiled, limiting.inputsSi, budget)[limiting.outputVariableId]!;
    const passed = limiting.comparison === "approximately"
      ? Math.abs(actual - limiting.expectedValueSi) <= limiting.tolerance
      : limiting.comparison === "at_least"
        ? actual >= limiting.expectedValueSi - limiting.tolerance
        : actual <= limiting.expectedValueSi + limiting.tolerance;
    if (!passed) issues.push(issue(`limitingCases.${limiting.id}`, "limiting_case_failed", "The evaluated output violates the declared limiting behavior"));
  }
  if (issues.length > 0) throw new SimulationValidationError(issues);
}

function evaluateExpression(expression: CompiledExpression, inputs: Readonly<Record<string, number>>, budget: { remaining: number }): number {
  const memo = new Map<string, number>();
  const evaluate = (nodeId: string): number => {
    const cached = memo.get(nodeId);
    if (cached !== undefined) return cached;
    budget.remaining -= 1;
    if (budget.remaining < 0) throw new SimulationEvaluationError("evaluation_limit_exceeded", "The declared evaluation budget was exceeded");
    const node = expression.nodes.get(nodeId);
    if (!node) throw new SimulationEvaluationError("reference_missing", `Expression node ${nodeId} is missing`);
    let value: number;
    if (node.type === "constant") value = node.value;
    else if (node.type === "variable") {
      const supplied = inputs[node.variableId];
      if (supplied === undefined) throw new SimulationEvaluationError("input_missing", `Input ${node.variableId} is missing`);
      value = supplied;
    } else {
      const operands = node.operands.map(evaluate);
      if (node.type === "add") value = operands.reduce((sum, operand) => sum + operand, 0);
      else if (node.type === "subtract") value = operands[0]! - operands[1]!;
      else if (node.type === "multiply") value = operands.reduce((product, operand) => product * operand, 1);
      else if (node.type === "divide") {
        if (operands[1] === 0) throw new SimulationEvaluationError("division_by_zero", `Expression ${node.id} divided by zero`);
        value = operands[0]! / operands[1]!;
      } else if (node.type === "min") value = Math.min(...operands);
      else if (node.type === "max") value = Math.max(...operands);
      else {
        const exponentNode = expression.nodes.get(node.operands[1]);
        if (exponentNode?.type !== "constant" || !exponentNode.rational) throw new SimulationEvaluationError("power_exponent_invalid", `Expression ${node.id} lacks a rational exponent`);
        const base = operands[0]!;
        const exponent = exponentNode.rational.numerator / exponentNode.rational.denominator;
        if (exponentNode.rational.denominator % 2 === 0 && base < 0) throw new SimulationEvaluationError("power_domain_invalid", `Expression ${node.id} requires a nonnegative base for an even-denominator power`);
        if (base === 0 && exponent < 0) throw new SimulationEvaluationError("power_zero_negative", `Expression ${node.id} cannot raise zero to a negative power`);
        value = Math.pow(base, exponent);
      }
    }
    if (!Number.isFinite(value)) throw new SimulationEvaluationError("nonfinite_result", `Expression node ${node.id} produced a nonfinite result`);
    memo.set(nodeId, value);
    return value;
  };
  return evaluate(expression.definition.rootNodeId);
}

function normalizeInputs(compiled: CompiledSimulation, supplied: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  for (const key of Object.keys(supplied)) if (!compiled.controllableIds.includes(key)) throw new SimulationEvaluationError("input_reference_invalid", `Input ${key} is not controllable`);
  const result: Record<string, number> = {};
  for (const id of compiled.controllableIds) {
    const variable = compiled.variables.get(id)!;
    const value = supplied[id] ?? variable.safeRange.defaultSi;
    assertInSafeRange(variable, value, `Input ${id}`);
    result[id] = value;
  }
  return Object.freeze(result);
}

function validateTemplateBindings(spec: SimulationSpec, variables: ReadonlyMap<string, SimulationVariable>, issues: SimulationValidationIssue[]): void {
  if (spec.template === "relationship_plot") {
    if (variables.get(spec.plot.xVariableId)?.role === "dependent" || !variables.has(spec.plot.xVariableId)) issues.push(issue("plot.xVariableId", "plot_binding_invalid", "The x axis must reference a controllable variable"));
    if (variables.get(spec.plot.yVariableId)?.role !== "dependent") issues.push(issue("plot.yVariableId", "plot_binding_invalid", "The y axis must reference a dependent variable"));
  } else if (spec.template === "causal_stepper") {
    const ids = new Set<string>();
    for (const step of spec.steps) {
      if (ids.has(step.id)) issues.push(issue(`steps.${step.id}`, "duplicate_step", "Causal step ids must be unique"));
      ids.add(step.id);
      for (const [variableId, value] of Object.entries(step.setVariablesSi)) {
        const variable = variables.get(variableId);
        if (!variable || variable.role === "dependent") issues.push(issue(`steps.${step.id}.${variableId}`, "step_binding_invalid", "Causal steps may set only controllable variables"));
        else if (value < variable.safeRange.minimumSi || value > variable.safeRange.maximumSi) issues.push(issue(`steps.${step.id}.${variableId}`, "step_range_invalid", "Causal step values must remain inside safe ranges"));
      }
    }
  } else if (spec.template === "variable_system") {
    if (new Set(spec.measurementOutputIds).size !== spec.measurementOutputIds.length) issues.push(issue("measurementOutputIds", "duplicate_output", "Measurement output ids must be unique"));
    for (const id of spec.measurementOutputIds) if (variables.get(id)?.role !== "dependent") issues.push(issue(`measurementOutputIds.${id}`, "output_reference_invalid", "Measurement outputs must reference dependent variables"));
  } else {
    const scale = variables.get(spec.scene.scaleVariableId);
    if (!scale || scale.role === "dependent") issues.push(issue("scene.scaleVariableId", "scene_binding_invalid", "The scene scale must reference a controllable variable"));
    if (spec.spatialRationale.length < 20) issues.push(issue("spatialRationale", "spatial_rationale_missing", "Restricted spatial scenes require a construct-relevant rationale"));
  }
}

function validateRationalConstant(value: number, rational: RationalConstant, dimension: SiDimensionVector, outputId: string, nodeId: string, issues: SimulationValidationIssue[]): void {
  if (!sameDimension(dimension, DIMENSIONLESS)) issues.push(issue(`expressions.${outputId}.${nodeId}`, "rational_unit_invalid", "Rational exponent constants must be dimensionless"));
  if (Math.abs(value - rational.numerator / rational.denominator) > Number.EPSILON * 8) issues.push(issue(`expressions.${outputId}.${nodeId}`, "rational_value_mismatch", "The constant value must equal its normalized rational value"));
}

function validateInputKeys(value: Readonly<Record<string, number>>, allowed: ReadonlySet<string>, required: readonly string[], path: string, issues: SimulationValidationIssue[]): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) issues.push(issue(`${path}.${key}`, "input_reference_invalid", "Scientific cases may use only controllable variables"));
  for (const key of required) if (!(key in value)) issues.push(issue(`${path}.${key}`, "input_missing", "Scientific cases must provide every controllable input"));
}

function validateOutputKeys(value: Readonly<Record<string, number>>, allowed: ReadonlySet<string>, required: readonly string[], path: string, issues: SimulationValidationIssue[]): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) issues.push(issue(`${path}.${key}`, "output_reference_invalid", "Known cases may expect only dependent outputs"));
  for (const key of required) if (!(key in value)) issues.push(issue(`${path}.${key}`, "output_missing", "Known cases must provide every dependent output"));
}

function sampledInputs(compiled: CompiledSimulation, samples: number): Readonly<Record<string, number>>[] {
  const base = Object.fromEntries(compiled.controllableIds.map((id) => [id, compiled.variables.get(id)!.safeRange.defaultSi]));
  const independent = compiled.spec.variables.find((variable) => variable.role === "independent") ?? compiled.spec.variables.find((variable) => variable.role === "controlled");
  if (!independent) return [base];
  return Array.from({ length: samples }, (_, index) => ({ ...base, [independent.id]: independent.safeRange.minimumSi + ((independent.safeRange.maximumSi - independent.safeRange.minimumSi) * index) / (samples - 1) }));
}

function uniqueMap<T extends { id: string }>(values: readonly T[], path: string, issues: SimulationValidationIssue[]): ReadonlyMap<string, T> {
  const map = new Map<string, T>();
  for (const value of values) {
    if (map.has(value.id)) issues.push(issue(`${path}.${value.id}`, "duplicate_reference", "References must be unique"));
    else map.set(value.id, value);
  }
  return map;
}

function scaleDimension(dimension: SiDimensionVector, rational: RationalConstant, outputId: string, nodeId: string): SiDimensionVector {
  const scaled = dimension.map((value) => (value * rational.numerator) / rational.denominator);
  if (scaled.some((value) => !Number.isInteger(value))) throw new SimulationValidationError([issue(`expressions.${outputId}.${nodeId}`, "power_dimension_fractional", "Power must leave every SI base-dimension exponent integral")]);
  return scaled as SiDimensionVector;
}

function addDimensions(left: SiDimensionVector, right: SiDimensionVector): SiDimensionVector {
  return left.map((value, index) => value + right[index]!) as SiDimensionVector;
}

function subtractDimensions(left: SiDimensionVector, right: SiDimensionVector): SiDimensionVector {
  return left.map((value, index) => value - right[index]!) as SiDimensionVector;
}

function sameDimension(left: SiDimensionVector, right: SiDimensionVector): boolean {
  return left.every((value, index) => value === right[index]);
}

function assertInSafeRange(variable: SimulationVariable, value: number, label: string): void {
  if (!Number.isFinite(value)) throw new SimulationEvaluationError("nonfinite_input", `${label} must be finite`);
  if (value < variable.safeRange.minimumSi || value > variable.safeRange.maximumSi) throw new SimulationEvaluationError("range_invalid", `${label} is outside its declared safe range`);
}

function deterministicUnitNoise(seed: number, rowIndex: number, outputId: string): number {
  let state = (seed ^ (rowIndex + 1) * 0x9e3779b9 ^ hashText(outputId)) >>> 0;
  state += 0x6d2b79f5;
  let value = state;
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return (((value ^ (value >>> 14)) >>> 0) / 4_294_967_296) * 2 - 1;
}

function hashText(value: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16_777_619);
  return hash >>> 0;
}

function freezeState(state: { prediction: string | "not_sure" | null; controlsSi: Readonly<Record<string, number>>; causalStepIndex: number; measurements: readonly SimulationMeasurement[]; actions: readonly SimulationReplayAction[] }): SimulationRuntimeState {
  return Object.freeze({ prediction: state.prediction, controlsSi: Object.freeze({ ...state.controlsSi }), causalStepIndex: state.causalStepIndex, measurements: Object.freeze([...state.measurements]), actions: Object.freeze([...state.actions]) });
}

function applySimulationActionWithoutHistory(compiled: CompiledSimulation, state: SimulationRuntimeState, action: Extract<SimulationReplayAction, { kind: "set_variable" }>): SimulationRuntimeState {
  const variable = compiled.variables.get(action.variableId);
  if (!variable || variable.role === "dependent") throw new SimulationEvaluationError("control_invalid", `${action.variableId} is not adjustable`);
  assertInSafeRange(variable, action.valueSi, `Control ${action.variableId}`);
  return freezeState({ ...state, controlsSi: { ...state.controlsSi, [action.variableId]: action.valueSi } });
}

function issue(path: string, code: string, message: string): SimulationValidationIssue {
  return Object.freeze({ path, code, message });
}
