import { z } from "zod";

const identifierSchema = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
const dimensionExponentSchema = z.number().int().min(-8).max(8);

export const siDimensionVectorSchema = z.tuple([
  dimensionExponentSchema,
  dimensionExponentSchema,
  dimensionExponentSchema,
  dimensionExponentSchema,
  dimensionExponentSchema,
  dimensionExponentSchema,
  dimensionExponentSchema
]);

export const rationalConstantSchema = z.object({
  numerator: z.number().int().min(-8).max(8),
  denominator: z.number().int().min(1).max(8)
}).strict().superRefine((value, context) => {
  if (value.numerator === 0 && value.denominator !== 1) {
    context.addIssue({ code: "custom", path: ["denominator"], message: "Zero rational exponents must be normalized to 0/1" });
    return;
  }
  if (greatestCommonDivisor(Math.abs(value.numerator), value.denominator) !== 1) {
    context.addIssue({ code: "custom", path: ["denominator"], message: "Rational exponents must be normalized" });
  }
});

const nodeIdentity = { id: identifierSchema } as const;
const binaryOperands = z.tuple([identifierSchema, identifierSchema]);
const naryOperands = z.array(identifierSchema).min(2).max(4);

export const expressionNodeSchema = z.discriminatedUnion("type", [
  z.object({ ...nodeIdentity, type: z.literal("constant"), value: z.number().finite(), unitSignature: siDimensionVectorSchema.optional(), rational: rationalConstantSchema.optional() }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("variable"), variableId: identifierSchema }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("add"), operands: naryOperands }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("subtract"), operands: binaryOperands }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("multiply"), operands: naryOperands }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("divide"), operands: binaryOperands }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("power"), operands: binaryOperands }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("min"), operands: naryOperands }).strict(),
  z.object({ ...nodeIdentity, type: z.literal("max"), operands: naryOperands }).strict()
]);

export const simulationExpressionSchema = z.object({
  outputVariableId: identifierSchema,
  rootNodeId: identifierSchema,
  nodes: z.array(expressionNodeSchema).min(1).max(64)
}).strict();

const displayUnitSchema = z.object({
  label: z.string().trim().min(1).max(32),
  scaleToSi: z.number().finite().positive()
}).strict();

const safeRangeSchema = z.object({
  minimumSi: z.number().finite(),
  maximumSi: z.number().finite(),
  defaultSi: z.number().finite(),
  stepSi: z.number().finite().positive()
}).strict().superRefine((range, context) => {
  if (range.minimumSi >= range.maximumSi) context.addIssue({ code: "custom", path: ["maximumSi"], message: "The safe maximum must exceed the minimum" });
  if (range.defaultSi < range.minimumSi || range.defaultSi > range.maximumSi) context.addIssue({ code: "custom", path: ["defaultSi"], message: "The default must lie inside the safe range" });
  if (range.stepSi > range.maximumSi - range.minimumSi) context.addIssue({ code: "custom", path: ["stepSi"], message: "The step cannot exceed the safe range" });
});

const measurementNoiseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("uniform"), amplitudeSi: z.number().finite().positive(), rationale: z.string().trim().min(1).max(300) }).strict()
]);

export const simulationVariableSchema = z.object({
  id: identifierSchema,
  label: z.string().trim().min(1).max(80),
  role: z.enum(["independent", "controlled", "dependent"]),
  unitSignature: siDimensionVectorSchema,
  displayUnit: displayUnitSchema,
  safeRange: safeRangeSchema,
  precision: z.number().int().min(0).max(8),
  measurementNoise: measurementNoiseSchema.optional()
}).strict();

const knownCaseSchema = z.object({
  id: identifierSchema,
  description: z.string().trim().min(1).max(300),
  inputsSi: z.record(identifierSchema, z.number().finite()),
  expectedOutputsSi: z.record(identifierSchema, z.number().finite()),
  tolerance: z.number().finite().nonnegative()
}).strict();

const invariantSchema = z.discriminatedUnion("kind", [
  z.object({
    id: identifierSchema,
    kind: z.literal("output_range"),
    description: z.string().trim().min(1).max(300),
    outputVariableId: identifierSchema,
    minimumSi: z.number().finite(),
    maximumSi: z.number().finite(),
    tolerance: z.number().finite().nonnegative()
  }).strict(),
  z.object({
    id: identifierSchema,
    kind: z.literal("monotonic"),
    description: z.string().trim().min(1).max(300),
    inputVariableId: identifierSchema,
    outputVariableId: identifierSchema,
    direction: z.enum(["nondecreasing", "nonincreasing"]),
    fixedInputsSi: z.record(identifierSchema, z.number().finite()),
    samples: z.number().int().min(3).max(17),
    tolerance: z.number().finite().nonnegative()
  }).strict()
]);

const limitingCaseSchema = z.object({
  id: identifierSchema,
  description: z.string().trim().min(1).max(300),
  inputsSi: z.record(identifierSchema, z.number().finite()),
  outputVariableId: identifierSchema,
  comparison: z.enum(["approximately", "at_least", "at_most"]),
  expectedValueSi: z.number().finite(),
  tolerance: z.number().finite().nonnegative(),
  scientificRationale: z.string().trim().min(1).max(500)
}).strict();

const commonFields = {
  schemaVersion: z.literal("simulation.v2"),
  id: z.string().uuid(),
  objectiveBinding: z.object({
    objectiveId: z.string().uuid(),
    observableCapability: z.string().trim().min(1).max(500),
    targetEvidence: z.array(z.string().trim().min(1).max(300)).min(1).max(6)
  }).strict(),
  discipline: z.enum(["mathematics", "physics", "chemistry", "biology"]),
  learnerMission: z.object({ title: z.string().trim().min(1).max(140), instructions: z.string().trim().min(1).max(1_000), estimatedMinutes: z.number().int().min(2).max(30) }).strict(),
  prediction: z.object({ prompt: z.string().trim().min(1).max(1_000), allowNotSure: z.literal(true) }).strict(),
  variables: z.array(simulationVariableSchema).min(2).max(10),
  expressions: z.array(simulationExpressionSchema).min(1).max(6),
  assumptions: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
  limitations: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
  knownCases: z.array(knownCaseSchema).min(1).max(10),
  invariants: z.array(invariantSchema).min(1).max(10),
  limitingCases: z.array(limitingCaseSchema).min(1).max(10),
  dataCapture: z.object({ maximumRows: z.number().int().min(1).max(64), graphPointLimit: z.number().int().min(2).max(128), maximumEvaluations: z.number().int().min(16).max(4_096) }).strict(),
  prompts: z.object({ analysis: z.string().trim().min(1).max(1_000), explanation: z.string().trim().min(1).max(1_000), transfer: z.string().trim().min(1).max(1_000) }).strict(),
  accessibleAlternative: z.object({ summary: z.string().trim().min(1).max(1_000), instructions: z.string().trim().min(1).max(1_000), tableColumns: z.array(z.string().trim().min(1).max(80)).min(2).max(12) }).strict(),
  seed: z.number().int().min(0).max(4_294_967_295),
  provenance: z.object({
    origin: z.enum(["reviewed_fixture", "provider_generated"]),
    reviewId: z.string().trim().min(1).max(120).nullable(),
    authoredAt: z.string().datetime({ offset: true })
  }).strict().superRefine((provenance, context) => {
    if (provenance.origin === "reviewed_fixture" && provenance.reviewId === null) context.addIssue({ code: "custom", path: ["reviewId"], message: "Reviewed fixtures require a source-controlled review id" });
    if (provenance.origin === "provider_generated" && provenance.reviewId !== null) context.addIssue({ code: "custom", path: ["reviewId"], message: "Provider-generated specs cannot claim human review" });
  })
} as const;

const relationshipPlotSpecSchema = z.object({
  ...commonFields,
  template: z.literal("relationship_plot"),
  plot: z.object({ xVariableId: identifierSchema, yVariableId: identifierSchema, sampleCount: z.number().int().min(2).max(64) }).strict(),
  spatialRationale: z.null()
}).strict();

const causalStepperSpecSchema = z.object({
  ...commonFields,
  template: z.literal("causal_stepper"),
  steps: z.array(z.object({ id: identifierSchema, label: z.string().trim().min(1).max(100), description: z.string().trim().min(1).max(500), setVariablesSi: z.record(identifierSchema, z.number().finite()) }).strict()).min(2).max(12),
  spatialRationale: z.null()
}).strict();

const variableSystemSpecSchema = z.object({
  ...commonFields,
  template: z.literal("variable_system"),
  measurementOutputIds: z.array(identifierSchema).min(1).max(6),
  spatialRationale: z.null()
}).strict();

const restrictedSpatialSpecSchema = z.object({
  ...commonFields,
  template: z.literal("restricted_spatial_3d"),
  scene: z.object({
    family: z.enum(["linear_molecule", "vector_axes", "orbital_orientation", "membrane_transport"]),
    scaleVariableId: identifierSchema,
    rotationEnabled: z.literal(true),
    zoomEnabled: z.literal(true),
    minimumZoom: z.number().finite().min(0.5).max(1),
    maximumZoom: z.number().finite().min(1).max(2.5)
  }).strict().superRefine((scene, context) => {
    if (scene.minimumZoom >= scene.maximumZoom) context.addIssue({ code: "custom", path: ["maximumZoom"], message: "Maximum zoom must exceed minimum zoom" });
  }),
  spatialRationale: z.string().trim().min(20).max(1_000)
}).strict();

export const simulationSpecSchema = z.discriminatedUnion("template", [
  relationshipPlotSpecSchema,
  causalStepperSpecSchema,
  variableSystemSpecSchema,
  restrictedSpatialSpecSchema
]);

export const publicSimulationArtifactSchema = z.object({
  schemaVersion: z.literal("simulation-artifact.v1"),
  kind: z.literal("simulation"),
  id: z.string().uuid(),
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  ownerStepId: z.string().uuid(),
  artifactVersion: z.number().int().positive(),
  spec: simulationSpecSchema,
  generatedAt: z.string().datetime({ offset: true }),
  evidenceEligible: z.literal(false),
  explicitSubmissionRequired: z.literal(true)
}).strict();

export const simulationFallbackSchema = z.object({
  schemaVersion: z.literal("simulation-fallback.v1"),
  kind: z.literal("fallback"),
  reason: z.enum(["invalid_spec", "legacy_or_unknown", "renderer_failure", "provider_unavailable"]),
  title: z.string().trim().min(1).max(140),
  message: z.string().trim().min(1).max(1_000),
  semanticAlternative: z.string().trim().min(1).max(2_000),
  evidenceEligible: z.literal(false)
}).strict();

export const publicSimulationActivitySchema = z.discriminatedUnion("kind", [publicSimulationArtifactSchema, simulationFallbackSchema]);

export const simulationGenerationRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  proConfirmationNonce: z.string().uuid().optional()
}).strict();

export type SiDimensionVector = z.infer<typeof siDimensionVectorSchema>;
export type RationalConstant = z.infer<typeof rationalConstantSchema>;
export type ExpressionNode = z.infer<typeof expressionNodeSchema>;
export type SimulationExpression = z.infer<typeof simulationExpressionSchema>;
export type SimulationVariable = z.infer<typeof simulationVariableSchema>;
export type SimulationSpec = z.infer<typeof simulationSpecSchema>;
export type PublicSimulationArtifact = z.infer<typeof publicSimulationArtifactSchema>;
export type SimulationFallback = z.infer<typeof simulationFallbackSchema>;
export type PublicSimulationActivity = z.infer<typeof publicSimulationActivitySchema>;
export type SimulationGenerationRequest = z.infer<typeof simulationGenerationRequestSchema>;

function greatestCommonDivisor(left: number, right: number): number {
  let a = left;
  let b = right;
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}
