import { createHash } from "node:crypto";
import { intakeAnalysisSchema, instructionFeedbackSchema, objectiveContractSchema, type CropRegion, type EffectiveModelConfiguration, type IntakeAnalysis, type ObjectiveContract } from "@atlas/contracts";
import type { OpenAIGateway, ProviderDispatchHooks, ProviderOperationRequest, ProviderOperationResult } from "../infrastructure/ports.js";
import type { ProviderOperationKind } from "../provider/operation-registry.js";
import { assessmentItemGenerationOperationInputSchema, criterionEvaluationOperationInputSchema } from "../provider/operation-registry.js";
import { buildFreshAssessmentCandidate } from "../assessment/assessment-fixtures.js";
import { fixtureEvaluation } from "../assessment/criterion-evaluator.js";
import { privateAssessmentItemBatchSchema } from "../assessment/private-contracts.js";
import { buildInstructionFixture } from "../instruction/instruction-fixtures.js";
import { differentExampleProposalSchema, instructionEpisodeProposalSchema, remediationProposalSchema, sourceSolutionProposalSchema } from "../instruction/private-contracts.js";
import { resourceSearchProviderOutputSchema, resourceSynthesisProviderOutputSchema } from "../resources/private-contracts.js";
import { reviewedSimulationFixture } from "@atlas/interactive-runtime";

export type IntakeFixtureInput = {
  studyId?: string;
  attachmentId?: string | null;
  sourceRevisionId: string;
  sourceKind: "text" | "screenshot";
  text: string | null;
  sourceAttempt: string | null;
  crop: CropRegion | null;
  fixtureVariant?: "clean_image" | "rotated_image" | "cropped_image" | "multiple_questions" | "ambiguous" | "flawed" | "unsupported";
};

export type IntakeProviderInput = IntakeFixtureInput & {
  studyId: string;
  attachmentId: string | null;
  operationKey: string;
  sourceVersion: number;
};

export type IntakeAnalysisExecution = { analysis: IntakeAnalysis; jobId: string | null };

export type IntakeAnalyzerSnapshot = {
  operationKind: ProviderOperationKind;
  effectiveConfig: EffectiveModelConfiguration;
  promptVersion: string;
  schemaVersion: string;
  credentialFingerprint?: string | null;
};

export interface IntakeAnalyzer {
  snapshot(): IntakeAnalyzerSnapshot;
  analyze(input: IntakeProviderInput, signal: AbortSignal, snapshot: IntakeAnalyzerSnapshot, confirmationNonce?: string): Promise<IntakeAnalysisExecution | IntakeAnalysis>;
}

export class FixtureBackedOpenAIGateway implements OpenAIGateway {
  readonly dispatches: ProviderOperationRequest[] = [];
  readonly deletions: string[] = [];

  async dispatch(request: ProviderOperationRequest, signal: AbortSignal, hooks?: ProviderDispatchHooks): Promise<ProviderOperationResult> {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    this.dispatches.push(request);
    hooks?.onInferenceBoundary?.();
    if (request.operationKind === "intake_analysis") return { receiptId: `fixture-${this.dispatches.length}`, output: buildIntakeFixture(request.payload as IntakeFixtureInput) };
    if (request.operationKind === "objective_proposal") {
      const input = request.payload as { draftObjective: ObjectiveContract; confirmedQuestion: string; learnerGoal: string };
      return { receiptId: `fixture-${this.dispatches.length}`, output: objectiveContractSchema.parse({ ...input.draftObjective, sourceQuestionAlignment: input.confirmedQuestion, confidenceBasis: `${input.draftObjective.confidenceBasis} Learner goal: ${input.learnerGoal}` }) };
    }
    if (request.operationKind === "diagnostic_probe") {
      const input = request.payload as { proposedProbeId: string; sequence: number; priorResponses: string[] };
      return { receiptId: `fixture-${this.dispatches.length}`, output: { id: input.proposedProbeId, sequence: input.sequence, prompt: diagnosticFixturePrompt(input.sequence, input.priorResponses), response: null, responseKind: null } };
    }
    if (request.operationKind === "instruction_episode") {
      const input = request.payload as { route: Parameters<typeof buildInstructionFixture>[0]["route"]; objective: ObjectiveContract; sourceQuestion: string; diagnosticSummary: string; diagnosticWasSkipped: boolean };
      const steps = buildInstructionFixture({ route: input.route, objective: input.objective, confirmedQuestion: input.sourceQuestion, diagnosticWasSkipped: input.diagnosticWasSkipped });
      return { receiptId: `fixture-${this.dispatches.length}`, output: instructionEpisodeProposalSchema.parse({ schemaVersion: "instruction-episode.v2", title: fixturePlanTitle(input.route, input.objective.discipline), routeBasis: input.diagnosticSummary, steps }) };
    }
    if (request.operationKind === "guided_practice") {
      const input = request.payload as { response: string; prompt: string; assistanceLevel: string; attemptCount: number; solutionExposed: boolean };
      const complete = input.response.trim().length >= 18;
      return { receiptId: `fixture-${this.dispatches.length}`, output: instructionFeedbackSchema.parse({ preserved: complete ? "Your response supplies a usable line of reasoning." : "You began a response without exposing a complete answer.", exactMismatch: complete ? null : "There is not yet enough reasoning to evaluate the practice response.", smallestUsefulCue: "Name the governing relationship, then connect one operation or observation to it.", revisionInvitation: complete ? "Continue when ready." : "Revise the response or request one level of support.", practiceResult: complete ? "ready_to_continue" : "unscorable", eligibleForIndependentEvidence: complete && input.assistanceLevel === "independent" && input.attemptCount === 0 && !input.solutionExposed, learnerStatusClaim: null }) };
    }
    if (request.operationKind === "different_example") {
      const input = request.payload as { objective: ObjectiveContract; priorExampleTitles: string[] };
      const n = input.priorExampleTitles.length + 1;
      return { receiptId: `fixture-${this.dispatches.length}`, output: differentExampleProposalSchema.parse(differentExampleFixture(input.objective, n)) };
    }
    if (request.operationKind === "source_solution") {
      const input = request.payload as { sourceQuestion: string; objective: ObjectiveContract };
      return { receiptId: `fixture-${this.dispatches.length}`, output: sourceSolutionProposalSchema.parse(sourceSolutionFixture(input.objective.discipline, input.sourceQuestion)) };
    }
    if (request.operationKind === "assessment_item_generation") {
      const input = assessmentItemGenerationOperationInputSchema.parse(request.payload);
      const output = privateAssessmentItemBatchSchema.parse({
        items: Array.from({ length: input.requiredItemCount }, (_, index) => {
          const prerequisiteCheck = input.objective.role === "prerequisite_candidate";
          const candidate = buildFreshAssessmentCandidate({
            objective: input.objective,
            unresolvedFacetIds: [input.itemFacetSchedule[index]!],
            roundNumber: input.roundNumber,
            position: index + (prerequisiteCheck ? 3 : 1) + (input.roundNumber - 1) * 3,
            variant: 0
          });
          if (!prerequisiteCheck || input.objective.acceptableTaskModels.includes(candidate.taskModel)) return candidate;
          return { ...candidate, taskModel: "constructed_response" as const, demonstratesTransfer: false, demandsReasoning: true };
        })
      });
      return { receiptId: `fixture-${this.dispatches.length}`, output };
    }
    if (request.operationKind === "criterion_evaluation") {
      const input = criterionEvaluationOperationInputSchema.parse(request.payload);
      const configuration = request.effectiveConfig ?? { provider: "fixture", model: "fixture-v1", effort: "none", mode: "standard", catalogRevision: "fixture-v1" };
      return { receiptId: `fixture-${this.dispatches.length}`, output: fixtureEvaluation({ ...input }, configuration).proposal };
    }
    if (request.operationKind === "remediation_generation") {
      const input = request.payload as { objective: ObjectiveContract; unresolvedFacetIds: string[] };
      return { receiptId: `fixture-${this.dispatches.length}`, output: remediationProposalSchema.parse({ schemaVersion: "remediation.v1", title: "Focused fresh reconstruction", whyThisTask: "This task isolates the unresolved construct facet in a new surface context before another independent check.", task: { prompt: remediationPrompt(input.objective), inputMode: input.objective.discipline === "mathematics" ? "math_text" : "plain_text", taskModel: input.objective.acceptableTaskModels.includes("constructed_response") ? "constructed_response" : input.objective.acceptableTaskModels[0], sourceQuestion: false, solutionAvailable: false, solutionRevealed: false }, privateSecret: { expectedTerms: input.objective.discipline === "physics" ? ["unit", "direction"] : input.objective.discipline === "chemistry" ? ["mole", "unit"] : input.objective.discipline === "biology" ? ["mechanism", "evidence"] : ["because", "check"], minimumLength: 20, constructCriteria: input.objective.constructRelevantScoringCriteria.map((criterion) => criterion.learnerFacingDescription) }, sourceSolution: "Server-private fixture solution: apply the target relationship in the stated fresh context, show justified steps, and check units and boundary conditions." }) };
    }
    if (request.operationKind === "contextual_coaching") {
      const input = request.payload as { learnerQuestion: string; node: { title: string; purpose: string; alreadyVisibleContent: string[] } };
      const question = input.learnerQuestion.toLowerCase();
      const solution = /\b(answer|complete solution|solve it|do it for me)\b/.test(question);
      const worked = !solution && /\b(worked step|show a step|next step)\b/.test(question);
      const strategy = !solution && !worked && /\b(strategy|approach|hint|how should)\b/.test(question);
      const assistanceLevel = solution ? "solution_exposed" : worked ? "worked_step" : strategy ? "strategy_hint" : "independent";
      const exposure = { strategyExposed: strategy || worked || solution, workedStepExposed: worked || solution, solutionExposed: solution };
      const focusedAnswer = solution
        ? `This request would expose the current task's answer path. Treat the current task as practice and use a fresh task before any independent evidence. The visible node is ${input.node.title}: ${input.node.purpose}`
        : worked
          ? `For this visible node, write one justified transformation or causal step, then check it against the stated purpose: ${input.node.purpose}`
          : strategy
            ? `Use the visible prompt to name the governing relationship or mechanism first, then connect it to one observable step. Stay within ${input.node.title}.`
            : `This node is asking you to focus on ${input.node.purpose} The already-visible material is the full context for this answer; no later task or hidden answer was used.`;
      return { receiptId: `fixture-${this.dispatches.length}`, output: { focusedAnswer, assistanceLevel, exposure, suggestedNextAction: worked || solution ? "fresh_task" : "continue" } };
    }
    if (request.operationKind === "resource_search") {
      const input = request.payload as { discipline: string; normalizedTopic: string };
      const slug = encodeURIComponent(input.normalizedTopic.toLowerCase().replace(/\s+/gu, "-"));
      return {
        receiptId: `fixture-${this.dispatches.length}`,
        output: resourceSearchProviderOutputSchema.parse({
          candidates: [
            { title: `${input.discipline} concept guide`, url: `https://openstax.org/books/${slug}`, sourceLabel: "OpenStax", kind: "reference", description: "A concise open educational reference for the confirmed objective." },
            { title: `${input.discipline} worked overview`, url: `https://www.khanacademy.org/science/${slug}`, sourceLabel: "Khan Academy", kind: "video", description: "A linked overview discovered through search; playback review is not implied." }
          ],
          consultedSources: [
            { url: `https://openstax.org/books/${slug}`, title: `${input.discipline} concept guide` },
            { url: `https://www.khanacademy.org/science/${slug}`, title: `${input.discipline} worked overview` }
          ]
        })
      };
    }
    if (request.operationKind === "resource_synthesis") {
      const input = request.payload as { candidates: Array<{ citationId: string }> };
      const recommendation = input.candidates[0]?.citationId ?? null;
      const alternatives = input.candidates.slice(1, 3).map((candidate) => candidate.citationId);
      return {
        receiptId: `fixture-${this.dispatches.length}`,
        output: resourceSynthesisProviderOutputSchema.parse({
          recommendationCitationId: recommendation,
          alternativeCitationIds: alternatives
        })
      };
    }
    if (request.operationKind === "simulation_spec_generation") {
      const input = request.payload as { objective: ObjectiveContract };
      return {
        receiptId: `fixture-${this.dispatches.length}`,
        output: reviewedSimulationFixture(input.objective.discipline, input.objective.id, input.objective.studentFriendlyGoal)
      };
    }
    throw new Error(`No fixture for operation ${request.operationKind}`);
  }

  async deleteFile(providerFileId: string): Promise<"deleted"> {
    this.deletions.push(providerFileId);
    return "deleted";
  }
}

function diagnosticFixturePrompt(sequence: number, prior: string[]): string {
  if (sequence === 1) return "What is the question asking you to find?";
  if (sequence === 2) return prior.some((response) => /unit|check/i.test(response)) ? "Which unit should your answer use?" : "Which number or fact from the question looks most useful?";
  return "What would you try first?";
}

function fixturePlanTitle(route: string, discipline: string): string {
  if (route === "advanced_transfer") return `${discipline} transfer-first route`;
  if (route === "conceptual_causal") return `${discipline} causal-model route`;
  if (route === "data_inquiry") return `${discipline} inquiry route`;
  if (route === "spatial_structural") return `${discipline} structural route`;
  return `${discipline} relationship route`;
}

function differentExampleFixture(objective: ObjectiveContract, version: number) {
  const alternate = version % 2 === 0;
  if (objective.discipline === "physics") return { schemaVersion: "different-example.v1", title: `Analogous force example ${version}`, purpose: "Apply the same net-force construct in a different system.", content: alternate ? [{ kind: "paragraph", text: "A 2.0 kg drone experiences 14 N east and 4 N west. Find the net force and acceleration with direction and units." }, { kind: "math", expression: "F_net = 14 N - 4 N = 10 N east; a = 5.0 m/s^2 east", spokenLabel: "Combine signed forces, then divide by mass." }] : [{ kind: "paragraph", text: "A 3.0 kg sled experiences 15 N north and 6 N south. Find the net force and acceleration with direction and units." }, { kind: "math", expression: "F_net = 15 N - 6 N = 9 N north; a = 3.0 m/s^2 north", spokenLabel: "Combine signed forces, then divide by mass." }], privateSecret: { expectedTerms: alternate ? ["10", "5", "east"] : ["9", "3", "north"], minimumLength: 18, constructCriteria: ["Combines forces before using F net equals m a and preserves direction and units."] } };
  if (objective.discipline === "chemistry") return { schemaVersion: "different-example.v1", title: `Analogous mole example ${version}`, purpose: "Apply the same mole-ratio construct to a different reaction.", content: alternate ? [{ kind: "paragraph", text: "For N2 + 3 H2 -> 2 NH3, determine moles NH3 from 6.0 mol H2 with excess N2." }, { kind: "math", expression: "6.0 mol H2 x 2 mol NH3 / 3 mol H2 = 4.0 mol NH3", spokenLabel: "Use balanced coefficients as a mole ratio." }] : [{ kind: "paragraph", text: "For 2 CO + O2 -> 2 CO2, determine moles CO2 from 1.5 mol O2 with excess CO." }, { kind: "math", expression: "1.5 mol O2 x 2 mol CO2 / 1 mol O2 = 3.0 mol CO2", spokenLabel: "Use balanced coefficients as a mole ratio." }], privateSecret: { expectedTerms: alternate ? ["4.0", "mol"] : ["3.0", "mol"], minimumLength: 18, constructCriteria: ["Uses a balanced mole ratio with units and states the excess-reactant assumption."] } };
  if (objective.discipline === "biology") return { schemaVersion: "different-example.v1", title: `Analogous biological rate example ${version}`, purpose: "Apply the same bounded rate interpretation to a new sample.", content: [{ kind: "paragraph", text: alternate ? "A culture rises from 120 to 210 cells over 6 hours. Compute the average observed change rate and state one sampling limit." : "A population rises from 80 to 140 organisms over 5 days. Compute the average change rate and state one sampling limit." }], privateSecret: { expectedTerms: alternate ? ["15", "hour", "sample"] : ["12", "day", "sample"], minimumLength: 18, constructCriteria: ["Computes the rate with units and does not infer an unmeasured cause."] } };
  return { schemaVersion: "different-example.v1", title: `Analogous equality example ${version}`, purpose: "Apply the equality-preserving construct to a new equation.", content: alternate ? [{ kind: "paragraph", text: "Solve 8n - 4 = 28 while naming why each operation preserves equality." }, { kind: "math", expression: "8n - 4 + 4 = 28 + 4; n = 4", spokenLabel: "Add four to both sides, then divide both sides by eight." }] : [{ kind: "paragraph", text: "Solve 7m + 2 = 30 while naming why each operation preserves equality." }, { kind: "math", expression: "7m + 2 - 2 = 30 - 2; m = 4", spokenLabel: "Subtract two from both sides, then divide both sides by seven." }], privateSecret: { expectedTerms: [alternate ? "add" : "subtract", "divide", "4"], minimumLength: 18, constructCriteria: ["Applies the same reversible operation to both sides and checks the result."] } };
}

function sourceSolutionFixture(discipline: ObjectiveContract["discipline"], question: string) {
  const normalized = question.replace(/\s+/g, " ");
  const base = discipline === "mathematics" && /2\s*x\s*\+\s*5\s*=\s*17/i.test(normalized)
    ? `For the explicitly requested source question (${question}), subtract 5 from both sides to preserve equality: 2x = 12. Divide both sides by 2: x = 6. Check: 2(6) + 5 = 17, so the original equality is satisfied.`
    : `For the explicitly requested source question (${question}), apply the confirmed ${discipline} relationship to the stated quantities, carry every unit or symbolic condition through the calculation, and verify the result against the original conditions.`;
  return { schemaVersion: "source-solution.v1", solution: base, assumptions: ["Only conditions stated in the source or explicitly named here are used."], boundaryChecks: ["Substitute the conclusion back into the governing relationship and check limiting or sign behavior."], unitsCheck: discipline === "mathematics" ? "Check that every transformation preserves the same solution set." : "Track units through every conversion and confirm the final unit matches the requested quantity." };
}

function remediationPrompt(objective: ObjectiveContract): string {
  return objective.discipline === "physics" ? "In a fresh force scenario, choose a direction, combine forces, calculate the requested motion quantity, and check units."
    : objective.discipline === "chemistry" ? "In a fresh reaction, show the balanced-equation mole conversion and state the limiting assumption."
      : objective.discipline === "biology" ? "In a fresh biological case, connect one observation to a bounded mechanism claim and state a limitation."
        : "Solve a fresh relationship problem, justify each transformation, and check the result.";
}

export class FixtureIntakeAnalyzer implements IntakeAnalyzer {
  constructor(private readonly gateway: OpenAIGateway) {}

  snapshot(): IntakeAnalyzerSnapshot {
    return {
      operationKind: "intake_analysis",
      effectiveConfig: { provider: "fixture", model: "fixture-v1", effort: "none", mode: "standard", catalogRevision: "fixture-v1" },
      promptVersion: "intake-fixture-v1",
      schemaVersion: "intake-analysis.v1"
    };
  }

  async analyze(input: IntakeProviderInput, signal: AbortSignal, snapshot: IntakeAnalyzerSnapshot): Promise<IntakeAnalysisExecution> {
    const result = await this.gateway.dispatch({
      operationKey: input.operationKey,
      operationKind: snapshot.operationKind,
      studyId: input.studyId,
      effectiveConfig: snapshot.effectiveConfig,
      payload: input
    }, signal);
    return { analysis: intakeAnalysisSchema.parse(result.output), jobId: null };
  }
}

export function buildIntakeFixture(input: IntakeFixtureInput): IntakeAnalysis {
  const raw = input.text?.trim() ?? "A projectile is launched from level ground. Determine the requested motion quantity from the values shown.";
  const normalized = raw.toLowerCase();
  const variant = input.fixtureVariant ?? inferVariant(input, normalized);
  const multiple = variant === "multiple_questions";
  const ambiguous = variant === "ambiguous";
  const flawed = variant === "flawed";
  const unsupported = variant === "unsupported";
  const discipline = inferDiscipline(normalized, input.sourceKind);
  const target = targetFor(discipline, flawed);
  const candidates = multiple
    ? [
        candidate(input.sourceRevisionId, "Question A", "Determine the acceleration from the motion data.", "Learner can determine acceleration from a motion representation."),
        candidate(input.sourceRevisionId, "Question B", "Explain how the net force changes the object's motion.", "Learner can explain how net force changes motion using a causal model.")
      ]
    : [candidate(input.sourceRevisionId, "Question", raw, target)];
  const attempt = input.sourceAttempt?.trim() ?? "";
  const advanced = /\[advanced\]|transfer-ready|checked units and boundary/i.test(attempt);
  const scorable = advanced || (/=|because|therefore|units?/i.test(attempt) && attempt.length >= 24);

  return intakeAnalysisSchema.parse({
    schemaVersion: "intake-analysis.v1",
    sourceRevisionId: input.sourceRevisionId,
    supported: !unsupported,
    unsupportedReason: unsupported ? "This fixture does not contain a readable mathematics or science question." : null,
    transcription: transcriptionFor(variant, raw),
    questionCandidates: candidates,
    discipline,
    estimatedCourseLevel: discipline === "biology" ? "introductory college biology" : "high-school or introductory college",
    ambiguity: {
      requiresClarification: ambiguous || flawed,
      reason: ambiguous ? "The notation can refer to more than one course context." : flawed ? "A necessary value or condition is missing." : null,
      prompt: ambiguous ? "Which course context matches this question?" : flawed ? "How should the missing condition be treated?" : null,
      options: ambiguous ? ["Algebra / functions", "Physics / motion"] : flawed ? ["Use the condition provided by my instructor", "Keep the condition symbolic"] : []
    },
    missingInformation: flawed ? ["A boundary condition or numerical value is not specified."] : [],
    requiredRepresentations: representationsFor(discipline),
    targetCapability: target,
    prerequisiteCandidates: prerequisitesFor(discipline),
    adjacentOptional: discipline === "physics" ? ["Learner can compare the same relationship in a graph and an equation."] : [],
    provisionalErrorHypotheses: /add|plus|\+/i.test(attempt) ? ["The source attempt may be treating a relationship as additive when it may be proportional."] : [],
    sourceAttemptAssessment: {
      independentlyScorable: scorable,
      routingSignal: advanced ? "advanced" : scorable ? "developing" : null,
      rationale: advanced
        ? "The attempt includes an independent method, units or boundary checks, and a defensible conclusion."
        : scorable
          ? "The attempt contains enough reasoning to inform routing, but it does not settle every required facet."
          : "The attempt is absent or too incomplete to score independently, so one discriminating probe is economical."
    }
  });
}

function inferVariant(input: IntakeFixtureInput, normalized: string): NonNullable<IntakeFixtureInput["fixtureVariant"]> {
  if (/\[fixture:unsupported\]|not a question|shopping list/.test(normalized)) return "unsupported";
  if (/\[fixture:multiple\]|question\s*1.+question\s*2|\b1\).+\b2\)/s.test(normalized)) return "multiple_questions";
  if (/\[fixture:ambiguous\]|ambiguous context|what is the rate\??$/.test(normalized)) return "ambiguous";
  if (/\[fixture:flawed\]|underspecified|missing condition/.test(normalized)) return "flawed";
  if (input.sourceKind === "screenshot" && input.crop && Object.values(input.crop).some((value) => value > 0)) return "cropped_image";
  return input.sourceKind === "screenshot" ? "clean_image" : "clean_image";
}

function transcriptionFor(variant: NonNullable<IntakeFixtureInput["fixtureVariant"]>, raw: string): string {
  if (variant === "rotated_image") return "A rotated but readable question asking for the relationship between force and acceleration.";
  if (variant === "cropped_image") return "Cropped focus: determine the requested quantity from the visible equation and units.";
  if (variant === "multiple_questions") return "Question 1 asks for acceleration. Question 2 asks for a causal explanation of net force and motion.";
  if (variant === "unsupported") return "No supported mathematics or science question was detected.";
  return raw;
}

function inferDiscipline(normalized: string, sourceKind: IntakeFixtureInput["sourceKind"]): "mathematics" | "physics" | "chemistry" | "biology" {
  if (/mole|reaction|acid|equilibrium|electron/.test(normalized)) return "chemistry";
  if (/cell|gene|enzyme|ecosystem|photosynth/.test(normalized)) return "biology";
  if (/force|motion|velocity|projectile|energy/.test(normalized) || sourceKind === "screenshot") return "physics";
  return "mathematics";
}

function targetFor(discipline: ReturnType<typeof inferDiscipline>, flawed: boolean): string {
  if (flawed) return "Learner can identify missing conditions and express a valid solution conditionally.";
  if (discipline === "physics") return "Learner can connect a physical relationship to a justified quantitative result.";
  if (discipline === "chemistry") return "Learner can use chemical relationships and units to justify a quantitative conclusion.";
  if (discipline === "biology") return "Learner can explain a biological mechanism with an evidence-linked causal model.";
  return "Learner can represent the relationship and justify each step in a solution.";
}

function prerequisitesFor(discipline: ReturnType<typeof inferDiscipline>): string[] {
  if (discipline === "physics") return ["Learner can distinguish known quantities from the quantity being sought.", "Learner can maintain consistent units in a calculation."];
  if (discipline === "chemistry") return ["Learner can identify quantities and units in a chemical relationship."];
  if (discipline === "biology") return ["Learner can distinguish a causal mechanism from a descriptive association."];
  return ["Learner can isolate a quantity using equivalent operations."];
}

function representationsFor(discipline: ReturnType<typeof inferDiscipline>): Array<"symbolic" | "numeric" | "verbal" | "diagram" | "graph" | "table" | "spatial_model"> {
  if (discipline === "biology") return ["verbal", "diagram"];
  if (discipline === "physics") return ["diagram", "symbolic", "numeric"];
  return ["symbolic", "numeric"];
}

function candidate(sourceRevisionId: string, label: string, question: string, targetCapability: string) {
  return { id: stableUuid(`${sourceRevisionId}:${label}`), label, question, targetCapability };
}

function stableUuid(value: string): string {
  const hex = createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = ((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const joined = hex.join("");
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20)}`;
}
