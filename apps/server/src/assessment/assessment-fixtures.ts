import type { ObjectiveContract } from "@atlas/contracts";
import { privateAssessmentItemCandidateSchema, type PrivateAssessmentItemCandidate } from "./private-contracts.js";

export function buildFreshAssessmentCandidate(input: {
  objective: ObjectiveContract;
  unresolvedFacetIds: string[];
  roundNumber: number;
  position: number;
  variant: number;
}): PrivateAssessmentItemCandidate {
  const fixture = input.objective.knowledgeType === "conceptual_causal"
    ? conceptualCandidate(input)
    : input.objective.knowledgeType === "data_inquiry"
      ? inquiryCandidate(input)
      : input.objective.knowledgeType === "spatial_structural"
        ? spatialCandidate(input)
        : quantitativeCandidate(input);
  return privateAssessmentItemCandidateSchema.parse(fixture);
}

export function buildRemediationFixture(input: {
  objective: ObjectiveContract;
  unresolvedFacetIds: string[];
  cycleNumber: number;
  previousRepresentation: string;
}): {
  representation: string;
  rationale: string;
  instruction: string;
  freshTaskPrompt: string;
  responseLabel: string;
  expectedTerms: string[];
} {
  const representations = remediationRepresentations(input.objective);
  let representation = representations[(input.cycleNumber - 1) % representations.length]!;
  if (representation === input.previousRepresentation) representation = representations[input.cycleNumber % representations.length]!;
  return remediationFixtureForRepresentation(input, representation);
}

export function buildLearnerSelectedRemediationFixture(input: {
  objective: ObjectiveContract;
  unresolvedFacetIds: string[];
  previousRepresentation: string;
}): ReturnType<typeof buildRemediationFixture> {
  const representations = remediationRepresentations(input.objective);
  const previousIndex = representations.indexOf(input.previousRepresentation);
  const representation = representations[(previousIndex + 1 + representations.length) % representations.length]!;
  return remediationFixtureForRepresentation({ ...input, cycleNumber: 4 }, representation);
}

function remediationFixtureForRepresentation(input: {
  objective: ObjectiveContract;
  unresolvedFacetIds: string[];
  cycleNumber: number;
  previousRepresentation: string;
}, representation: string): ReturnType<typeof buildRemediationFixture> {
  const target = input.objective.studentFriendlyGoal.replace(/^Learner can /, "");
  const unresolvedClaims = input.objective.requiredEvidenceFacets
    .filter((facet) => input.unresolvedFacetIds.includes(facet.id))
    .map((facet) => facet.claim);
  const focus = unresolvedClaims.join("; ") || target;

  return {
    representation,
    rationale: `Only ${input.unresolvedFacetIds.length} required evidence facet${input.unresolvedFacetIds.length === 1 ? " remains" : "s remain"}. Focus: ${focus}. This cycle changes the representation instead of replaying the failed item.`,
    instruction: remediationInstruction(input.objective, representation),
    freshTaskPrompt: `Using the ${representation}, create and work through a new example that shows how to ${target}. Keep the work focused on this unresolved evidence: ${focus}. Name the check that would catch a mismatch.`,
    responseLabel: "Work through the fresh remediation task",
    expectedTerms: remediationTerms(input.objective)
  };
}

function remediationRepresentations(objective: ObjectiveContract): string[] {
  return objective.knowledgeType === "conceptual_causal"
    ? ["cause-mechanism-outcome chain", "contrasting cases", "boundary-condition map", "intervention table", "counterexample audit"]
    : objective.knowledgeType === "data_inquiry"
      ? ["variable table", "claim-evidence-reasoning frame", "confound comparison", "measurement protocol", "uncertainty audit"]
      : objective.knowledgeType === "spatial_structural"
        ? ["annotated reference frame", "verbal transformation trace", "invariant comparison", "coordinate mapping", "transformation composition"]
        : ["balance model", "annotated reversible steps", "error-analysis contrast", "input-output machine", "verbal invariant proof"];
}

function quantitativeCandidate(input: FixtureInput): PrivateAssessmentItemCandidate {
  const base = common(input);
  const offset = input.roundNumber + input.variant;
  if (input.position === 1) {
    return {
      ...base,
      taskModel: "closed_response",
      contextFamily: `quantitative-operation-choice-r${input.roundNumber}-v${input.variant}`,
      prompt: `For the fresh equation ${3 + offset}x + ${5 + offset} = ${20 + 2 * offset}, which first move preserves equality while beginning to isolate x?`,
      responseFormat: "single_select",
      options: [
        { id: "both-subtract", label: `Subtract ${5 + offset} from both sides.` },
        { id: "left-subtract", label: `Subtract ${5 + offset} from the left side only.` },
        { id: "left-divide", label: `Divide only the left side by ${3 + offset}.` },
        { id: "both-add", label: `Add ${5 + offset} to both sides.` }
      ],
      inputLabel: "Choose the equality-preserving move",
      inputHelp: "Select one option. A later item will ask for your reasoning.",
      representation: "symbolic relationship",
      accessibleAlternative: "The equation and every operation are written in plain text; no diagram is required.",
      hint: "Check whether the same reversible operation is applied to each side of the equality.",
      answerKey: { kind: "single_select", correctOptionId: "both-subtract" },
      solutionText: `Subtract ${5 + offset} from both sides before dividing both sides by ${3 + offset}.`,
      demonstratesTransfer: false,
      demandsReasoning: false
    };
  }
  if (input.position === 2) {
    return constructed(base, {
      taskModel: "transfer",
      contextFamily: `quantitative-calibration-r${input.roundNumber}-v${input.variant}`,
      prompt: `A sensor uses the calibration relationship R = ${4 + offset}q + ${2 + offset}. Rearrange it to express q in terms of R, and justify each reversible operation.`,
      representation: "calibration formula",
      hint: "Undo the additive change before undoing the multiplicative change, applying each operation to the entire equality.",
      solutionText: `q = (R - ${2 + offset}) / ${4 + offset}, justified by subtracting then dividing on both sides.`,
      expectedTerms: ["subtract", "divide", "both"],
      minimumLength: 28,
      demonstratesTransfer: true,
      demandsReasoning: true
    });
  }
  if (input.position === 3) {
    return constructed(base, {
      taskModel: "self_explanation",
      contextFamily: `quantitative-check-r${input.roundNumber}-v${input.variant}`,
      prompt: "A classmate isolates a variable and gets a value. Explain how substitution into the original relationship checks both the arithmetic and whether the transformations preserved the same solution.",
      representation: "verbal verification protocol",
      hint: "Name what must be equal after the proposed value is substituted into both sides of the original relationship.",
      solutionText: "Substitute the value in the original equation and verify that the left and right sides are equal.",
      expectedTerms: ["substitute", "original", "equal"],
      minimumLength: 32,
      demonstratesTransfer: false,
      demandsReasoning: true
    });
  }
  const extensions = [
    { model: "discrimination" as const, prompt: `Compare two moves for ${2 + offset}y - ${7 + offset} = ${11 + offset}: adding ${7 + offset} to both sides, or moving the term without naming an operation. Identify the valid move and explain the invariant.`, representation: "error-analysis contrast", hint: "Describe an operation that can be written on both sides of the equality.", solution: `Adding ${7 + offset} to both sides is valid because it preserves equality.`, terms: ["both", "add", "equal"] },
    { model: "transfer" as const, prompt: `Create a fresh one-variable equation with solution ${3 + offset}, solve it using reversible operations, and verify the value in the equation you created.`, representation: "learner-authored transfer", hint: "Choose the solution first, then build both sides so the verification is visible.", solution: "A valid created equation is solved with reversible operations and checked by substitution.", terms: ["both", "solve", "check"] },
    { model: "discrimination" as const, prompt: "Two solution paths reach the same value. One applies every operation to both sides; the other cancels terms across addition without an operation. Explain which path preserves the solution set and why.", representation: "paired solution paths", hint: "Look for the path whose steps can each be written as an equivalent equation.", solution: "Only the path applying reversible operations to both sides preserves the solution set.", terms: ["both", "equivalent", "because"] },
    { model: "transfer" as const, prompt: `A rate model is P = ${3 + offset}t - ${4 + offset}. Isolate t and state a substitution check using a new value of P.`, representation: "rate-model transfer", hint: "Undo the offset, undo the multiplier, then test the rearranged relationship.", solution: `t = (P + ${4 + offset}) / ${3 + offset}, followed by substitution in the original model.`, terms: ["add", "divide", "substitute"] },
    { model: "self_explanation" as const, prompt: "Explain why dividing both sides by zero is not a reversible equality-preserving step, even though dividing by a nonzero number is reversible.", representation: "boundary-case explanation", hint: "Name what information is lost when division by zero is attempted.", solution: "Division by zero is undefined and cannot be reversed, so it cannot preserve an equivalent solution set.", terms: ["zero", "undefined", "reversible"] },
    { model: "discrimination" as const, prompt: `A learner changes -${2 + offset}k = ${8 + offset} to k = ${8 + offset}. Identify the sign error and describe the operation that should be applied to the full equality.`, representation: "sign-error audit", hint: "Track the negative coefficient as part of the number dividing both sides.", solution: "Divide both sides by the negative coefficient, preserving the sign in the quotient.", terms: ["negative", "divide", "both"] },
    { model: "transfer" as const, prompt: "A table follows a linear relationship. Describe how two rows can be used to test a proposed equation, then explain how you would isolate its input variable.", representation: "table-to-equation transfer", hint: "Use substitution for the table check before rearranging the symbolic relationship.", solution: "Substitute two row pairs to test the model, then use reversible operations to isolate the input.", terms: ["substitute", "both", "isolate"] },
    { model: "self_explanation" as const, prompt: "Explain why checking only the last arithmetic line is weaker than substituting the result into the original relationship. Name one error the original check can reveal.", representation: "verification comparison", hint: "The original relationship tests every transformation at once.", solution: "Substitution in the original relationship can reveal sign, distribution, or inverse-operation errors.", terms: ["original", "substitute", "error"] },
    { model: "transfer" as const, prompt: `A conversion rule is U = (${5 + offset}v + ${3 + offset}) / 2. Rearrange for v and justify the order of inverse operations.`, representation: "multi-step conversion", hint: "Undo the outer division before undoing the addition and multiplication.", solution: `v = (2U - ${3 + offset}) / ${5 + offset}, using reversible operations on both sides.`, terms: ["multiply", "subtract", "divide"] },
    { model: "discrimination" as const, prompt: "Compare subtracting the same expression from both sides with subtracting unequal expressions that happen to have the same value in one case. Explain which rule guarantees equivalence for every allowed value.", representation: "operation-rule contrast", hint: "Distinguish a universally reversible operation from an accidental equality at one value.", solution: "Applying the same defined operation to both sides preserves equivalence for every allowed value.", terms: ["same", "both", "equivalent"] },
    { model: "self_explanation" as const, prompt: "Explain how an excluded value can make an algebraic rearrangement invalid, and describe where the restriction must be recorded before checking a proposed solution.", representation: "domain-restriction audit", hint: "Track values that make a denominator zero before applying inverse operations.", solution: "Record excluded values before rearranging and reject any proposed solution outside the original domain.", terms: ["excluded", "original", "check"] }
  ];
  const extension = extensions[(input.position - 4) % extensions.length]!;
  return constructed(base, {
    taskModel: extension.model,
    contextFamily: `quantitative-extension-${input.position}-r${input.roundNumber}-v${input.variant}`,
    prompt: extension.prompt,
    representation: extension.representation,
    hint: extension.hint,
    solutionText: extension.solution,
    expectedTerms: extension.terms,
    minimumLength: 28,
    demonstratesTransfer: extension.model === "transfer",
    demandsReasoning: true
  });
}

function conceptualCandidate(input: FixtureInput): PrivateAssessmentItemCandidate {
  const base = common(input);
  if (input.position === 1) {
    return {
      ...base,
      taskModel: "closed_response",
      contextFamily: `causal-discrimination-r${input.roundNumber}-v${input.variant}`,
      prompt: "Which observation most directly supports a proposed causal mechanism rather than a simple association?",
      responseFormat: "single_select",
      options: [
        { id: "mechanism-change", label: "Changing the proposed mechanism changes the predicted outcome while comparison conditions stay fixed." },
        { id: "co-occurrence", label: "The two variables are often observed at the same time." },
        { id: "popularity", label: "Many people expect the variables to be related." },
        { id: "single-case", label: "One case shows both variables at high values." }
      ],
      inputLabel: "Choose the mechanism-relevant observation",
      inputHelp: "Select one option; later items require an explanation and transfer.",
      representation: "contrasting observations",
      accessibleAlternative: "All four observations are written as plain-text options and require no color or image.",
      hint: "Look for a comparison that changes the mechanism while holding other conditions steady.",
      answerKey: { kind: "single_select", correctOptionId: "mechanism-change" },
      solutionText: "Intervening on the mechanism while controlling comparison conditions provides the direct causal test.",
      demonstratesTransfer: false,
      demandsReasoning: false
    };
  }
  if (input.position === 2) {
    return constructed(base, {
      taskModel: "transfer",
      contextFamily: `causal-ecosystem-r${input.roundNumber}-v${input.variant}`,
      prompt: "In a new ecosystem, a resource becomes scarce. Predict one observable population change and explain the mechanism linking scarcity to that outcome.",
      representation: "cause-mechanism-outcome chain",
      hint: "Connect the changed resource to a process first, then connect that process to an observable population outcome.",
      solutionText: "Scarcity changes access or survival/reproduction through a mechanism, which changes an observable population outcome.",
      expectedTerms: ["because", "resource", "population"],
      minimumLength: 34,
      demonstratesTransfer: true,
      demandsReasoning: true
    });
  }
  const conceptualExtensions = [
    { model: "self_explanation" as const, prompt: "Explain why a causal claim needs both a transmitting mechanism and a boundary condition. Give one condition under which the prediction would stop applying.", representation: "boundary-condition map", terms: ["mechanism", "condition", "because"] },
    { model: "discrimination" as const, prompt: "Two cases have the same outcome, but only one contains the proposed mechanism. State one observation that would discriminate between the explanations and why.", representation: "contrasting cases", terms: ["observe", "mechanism", "because"] },
    { model: "transfer" as const, prompt: "Apply the cause-mechanism-outcome chain to a new biological system and identify one measurable consequence and one limiting condition.", representation: "new-system causal chain", terms: ["mechanism", "measure", "condition"] },
    { model: "discrimination" as const, prompt: "A correlation remains after the proposed mechanism is blocked. Explain what that observation does and does not support about the original causal explanation.", representation: "blocked-mechanism contrast", terms: ["blocked", "mechanism", "support"] },
    { model: "self_explanation" as const, prompt: "Explain how a feedback loop can amplify or dampen an initial change, and name the observation that would distinguish the two cases.", representation: "feedback-loop trace", terms: ["feedback", "change", "observe"] },
    { model: "transfer" as const, prompt: "Predict how removing one link from a causal chain changes the outcome in a fresh context, and justify the prediction.", representation: "missing-link transfer", terms: ["link", "outcome", "because"] },
    { model: "discrimination" as const, prompt: "An intervention changes a proposed mediator but the outcome stays fixed. Explain which part of the causal chain this result challenges and what alternative remains possible.", representation: "intervention-result table", terms: ["mediator", "outcome", "alternative"] },
    { model: "self_explanation" as const, prompt: "Explain why temporal order is necessary but not sufficient for a causal mechanism, and identify one additional comparison that would strengthen the claim.", representation: "temporal-order audit", terms: ["before", "mechanism", "comparison"] },
    { model: "transfer" as const, prompt: "Transfer the mechanism to a new environmental setting where one boundary condition is absent. Predict whether the outcome should occur and justify the limit.", representation: "boundary transfer", terms: ["condition", "outcome", "because"] },
    { model: "discrimination" as const, prompt: "Two mechanisms predict the same average outcome but different intermediate observations. Name the observation that separates them and explain why it is diagnostic.", representation: "alternative-mechanism matrix", terms: ["observation", "mechanism", "because"] },
    { model: "self_explanation" as const, prompt: "A mediator is removed and the effect disappears only in one subgroup. Explain what this supports about the pathway and its boundary condition.", representation: "mediator-removal trace", terms: ["mediator", "effect", "condition"] },
    { model: "transfer" as const, prompt: "Build a small causal graph for a fresh system, identify one possible confound, and state an intervention that tests the proposed mechanism.", representation: "causal-graph transfer", terms: ["confound", "intervention", "mechanism"] }
  ];
  const extension = conceptualExtensions[(input.position - 3) % conceptualExtensions.length]!;
  return constructed(base, {
    taskModel: extension.model,
    contextFamily: `causal-boundary-${input.position}-r${input.roundNumber}-v${input.variant}`,
    prompt: extension.prompt,
    representation: extension.representation,
    hint: "Separate what transmits the change from the condition that limits when the chain operates.",
    solutionText: "A mechanism explains transmission; a boundary condition defines when that mechanism can operate.",
    expectedTerms: extension.terms,
    minimumLength: 36,
    demonstratesTransfer: extension.model === "transfer",
    demandsReasoning: true
  });
}

function inquiryCandidate(input: FixtureInput): PrivateAssessmentItemCandidate {
  const base = common(input);
  if (input.position === 1) {
    return {
      ...base,
      taskModel: "closed_response",
      contextFamily: `inquiry-variable-choice-r${input.roundNumber}-v${input.variant}`,
      prompt: "In a fair test of how light level affects plant growth, which quantity is the dependent variable?",
      responseFormat: "single_select",
      options: [
        { id: "growth", label: "Measured change in plant height in centimeters." },
        { id: "light", label: "The light level deliberately assigned to each group." },
        { id: "soil", label: "The soil type held the same across groups." },
        { id: "time", label: "The observation schedule held the same across groups." }
      ],
      inputLabel: "Choose the measured outcome",
      inputHelp: "Select one option; later items ask for design reasoning.",
      representation: "variable table",
      accessibleAlternative: "The independent, dependent, and controlled quantities are available as complete text options.",
      hint: "The dependent variable is the outcome measured after the deliberate change.",
      answerKey: { kind: "single_select", correctOptionId: "growth" },
      solutionText: "Measured plant growth is the dependent variable.",
      demonstratesTransfer: false,
      demandsReasoning: false
    };
  }
  const inquiryExtensions = [
    { model: "investigation" as const, prompt: "Design a fresh comparison for how water temperature from 20 C to 60 C affects dissolving time. Name the independent variable, dependent variable with units, one control, and repeated measurements.", representation: "variable-control table", terms: ["independent", "dependent", "unit"] },
    { model: "self_explanation" as const, prompt: "Write a bounded claim from a hypothetical pattern, identify matching evidence, and explain one limitation that keeps the claim from becoming causal certainty.", representation: "claim-evidence-reasoning frame", terms: ["claim", "evidence", "limitation"] },
    { model: "transfer" as const, prompt: "Transfer a fair-test design to a new insulating material. State what changes, what is measured with units, and which comparison keeps the test fair.", representation: "new-material transfer table", terms: ["measure", "unit", "control"] },
    { model: "self_explanation" as const, prompt: "A result changes when measurement timing changes. Explain whether timing is a confound, a control, or part of the intended independent variable.", representation: "confound decision record", terms: ["timing", "control", "because"] },
    { model: "investigation" as const, prompt: "Design a pendulum comparison for how string length from 20 cm to 100 cm affects period. Include operational variables, seconds as units, a controlled release angle, and repeated trials.", representation: "repeated-measures protocol", terms: ["length", "seconds", "repeat"] },
    { model: "self_explanation" as const, prompt: "A graph shows a strong trend but one group used a different sensor. Explain how that sensor difference limits the claim and what evidence would resolve it.", representation: "measurement-bias audit", terms: ["sensor", "evidence", "limitation"] },
    { model: "transfer" as const, prompt: "Transfer a plant-growth design to microbial growth. Define the changed condition, measurable outcome with units, and one matched comparison.", representation: "cross-system design transfer", terms: ["measure", "unit", "comparison"] },
    { model: "investigation" as const, prompt: "Plan a cooling-rate investigation across three safe container materials while holding liquid volume constant. State the measurement interval, temperature unit, controls, and repeats.", representation: "factor-control matrix", terms: ["temperature", "control", "repeat"] },
    { model: "self_explanation" as const, prompt: "Two groups have different means but wide overlapping uncertainty intervals. Explain what conclusion is supported and which stronger conclusion is not yet warranted.", representation: "uncertainty-interval comparison", terms: ["uncertainty", "evidence", "claim"] },
    { model: "transfer" as const, prompt: "Adapt a laboratory sampling plan to a field quadrat survey. Identify the sampling unit, measured outcome, replication, and one source of bias.", representation: "field-sampling transfer", terms: ["sample", "measure", "bias"] },
    { model: "investigation" as const, prompt: "Design a reaction-rate test using gas volume over time. Name concentration as the deliberate change, measurement units, two controls, and a safe repeat plan.", representation: "rate-data protocol", terms: ["concentration", "unit", "control"] },
    { model: "self_explanation" as const, prompt: "A proposed causal claim comes from an observational survey. Explain one plausible confound and rewrite the conclusion as a bounded association claim.", representation: "causal-claim boundary", terms: ["confound", "association", "claim"] },
    { model: "transfer" as const, prompt: "Transfer a distance-effect study from sound level to light intensity. State the changed distance, measured outcome with units, controls, and expected pattern.", representation: "analogous-investigation transfer", terms: ["distance", "unit", "control"] }
  ];
  const extension = inquiryExtensions[(input.position - 2) % inquiryExtensions.length]!;
  return constructed(base, {
    taskModel: extension.model,
    contextFamily: `inquiry-design-${input.position}-r${input.roundNumber}-v${input.variant}`,
    prompt: extension.prompt,
    representation: extension.representation,
    hint: "Keep the deliberately changed quantity separate from the measured outcome, then state what remains controlled.",
    solutionText: "A valid design names temperature, dissolving time with units, controls, repeats, and a bounded evidence-based claim.",
    expectedTerms: extension.terms,
    minimumLength: 42,
    demonstratesTransfer: extension.model === "transfer",
    demandsReasoning: true
  });
}

function spatialCandidate(input: FixtureInput): PrivateAssessmentItemCandidate {
  const base = common(input);
  if (input.position === 1) {
    return {
      ...base,
      taskModel: "closed_response",
      contextFamily: `spatial-orientation-choice-r${input.roundNumber}-v${input.variant}`,
      prompt: "After a quarter-turn clockwise, which original direction points upward?",
      responseFormat: "single_select",
      options: [
        { id: "left", label: "The original left direction." },
        { id: "right", label: "The original right direction." },
        { id: "up", label: "The original up direction." },
        { id: "down", label: "The original down direction." }
      ],
      inputLabel: "Choose the original direction",
      inputHelp: "The same relationship is also stated in text for screen-reader use.",
      representation: "annotated reference frame",
      accessibleAlternative: "Imagine an arrow pointing left; after the whole reference frame turns clockwise, that original left arrow points upward.",
      hint: "Track one labeled axis through the rotation instead of rotating each label independently.",
      answerKey: { kind: "single_select", correctOptionId: "left" },
      solutionText: "The original left direction points upward after a quarter-turn clockwise.",
      demonstratesTransfer: false,
      demandsReasoning: false
    };
  }
  const spatialExtensions = [
    { model: "transfer" as const, prompt: "Describe a reflection of a labeled triangle across a vertical axis. Track one vertex and name one relationship that remains invariant.", representation: "verbal transformation trace", terms: ["axis", "reflection", "preserved"] },
    { model: "self_explanation" as const, prompt: "Explain why orientation can change while adjacency remains invariant, and state the reference frame you are using.", representation: "invariant comparison", terms: ["orientation", "adjacency", "reference"] },
    { model: "transfer" as const, prompt: "Transfer the reference-frame method to a half-turn of a labeled shape. Track one direction and one preserved relationship.", representation: "half-turn reference frame", terms: ["turn", "direction", "preserved"] },
    { model: "self_explanation" as const, prompt: "Compare a rotation with a reflection: identify one feature that changes differently and one structural relationship preserved by both.", representation: "rotation-reflection contrast", terms: ["rotation", "reflection", "preserved"] },
    { model: "transfer" as const, prompt: "Translate a labeled polygon on a coordinate grid. Track one vertex with an ordered pair and state which distances and adjacencies remain unchanged.", representation: "coordinate translation map", terms: ["coordinate", "distance", "preserved"] },
    { model: "self_explanation" as const, prompt: "Explain how two quarter-turns compose into a half-turn, naming the common center and the final direction of one labeled edge.", representation: "composed-rotation trace", terms: ["center", "turn", "direction"] },
    { model: "transfer" as const, prompt: "Apply a scale change to a floor-plan shape, then distinguish the lengths that change from the angle and adjacency relationships that remain.", representation: "scale-invariant comparison", terms: ["scale", "angle", "adjacency"] },
    { model: "self_explanation" as const, prompt: "A cross-section is cut through a layered block. Explain how the cutting plane determines the visible order without changing which layers touch.", representation: "cross-section mapping", terms: ["plane", "order", "adjacency"] },
    { model: "transfer" as const, prompt: "Identify a symmetry axis for a fresh labeled figure, map one point to its partner, and name one preserved distance relationship.", representation: "symmetry correspondence", terms: ["axis", "point", "distance"] },
    { model: "self_explanation" as const, prompt: "Explain why changing viewpoint can alter apparent left-right orientation without changing the underlying connections among labeled parts.", representation: "viewpoint-structure audit", terms: ["viewpoint", "orientation", "connections"] },
    { model: "transfer" as const, prompt: "Reason from a cube net to the folded cube. Identify which labeled faces become opposite and justify the relationship through the folds.", representation: "net-folding trace", terms: ["fold", "face", "opposite"] },
    { model: "self_explanation" as const, prompt: "A navigator turns relative to a landmark instead of north. Explain how the chosen reference changes direction labels while the route order remains fixed.", representation: "landmark-reference comparison", terms: ["reference", "direction", "order"] },
    { model: "transfer" as const, prompt: "Transform a vector into a rotated coordinate basis. Track its components and state which geometric magnitude remains invariant.", representation: "basis-change map", terms: ["vector", "component", "magnitude"] }
  ];
  const extension = spatialExtensions[(input.position - 2) % spatialExtensions.length]!;
  return constructed(base, {
    taskModel: extension.model,
    contextFamily: `spatial-invariant-${input.position}-r${input.roundNumber}-v${input.variant}`,
    prompt: extension.prompt,
    representation: extension.representation,
    hint: "Name the reference axis, then distinguish coordinates that change from relationships that remain preserved.",
    solutionText: "A reflection changes horizontal orientation while preserving adjacency and relative connections among labeled vertices.",
    expectedTerms: extension.terms,
    minimumLength: 34,
    demonstratesTransfer: extension.model === "transfer",
    demandsReasoning: true
  });
}

type FixtureInput = {
  objective: ObjectiveContract;
  unresolvedFacetIds: string[];
  roundNumber: number;
  position: number;
  variant: number;
};

function common(input: FixtureInput) {
  return {
    objectiveId: input.objective.id,
    facetIds: input.unresolvedFacetIds,
    assumptions: [],
    unsupportedAssumptions: []
  };
}

function constructed(
  base: ReturnType<typeof common>,
  input: {
    taskModel: "constructed_response" | "self_explanation" | "transfer" | "discrimination" | "investigation";
    contextFamily: string;
    prompt: string;
    representation: string;
    hint: string;
    solutionText: string;
    expectedTerms: string[];
    minimumLength: number;
    demonstratesTransfer: boolean;
    demandsReasoning: boolean;
  }
): PrivateAssessmentItemCandidate {
  const criterionId = `${base.objectiveId}:checkpoint-criterion`;
  const needsBoundary = input.demonstratesTransfer && !/check|boundary|condition|limit|assumption|when|valid/i.test(`${input.prompt} ${input.solutionText}`);
  const prompt = needsBoundary ? `${input.prompt} State one condition or check that keeps the result valid.` : input.prompt;
  const solutionText = needsBoundary ? `${input.solutionText} A valid response also states a relevant condition or checks the result in the governing relationship.` : input.solutionText;
  return {
    ...base,
    taskModel: input.taskModel,
    contextFamily: input.contextFamily,
    prompt,
    responseFormat: input.taskModel === "transfer" && /equation|relationship|formula|calibration/i.test(prompt) ? "math_text" : "plain_text",
    options: [],
    inputLabel: input.taskModel === "self_explanation" ? "Explain your reasoning" : "Work the fresh task",
    inputHelp: "Plain text is accepted. Make the governing relationship or mechanism visible.",
    representation: input.representation,
    accessibleAlternative: `The ${input.representation} is fully described in the prompt and can be answered using plain text only.`,
    hint: input.hint,
    answerKey: {
      kind: "constructed",
      criteria: [{ id: criterionId, description: "The response applies a construct-relevant relationship and makes the reason observable.", facetIds: base.facetIds, expectedTerms: input.expectedTerms, minimumLength: input.minimumLength }]
    },
    solutionText,
    assumptions: [],
    unsupportedAssumptions: [],
    demonstratesTransfer: input.demonstratesTransfer,
    demandsReasoning: input.demandsReasoning
  };
}

function remediationInstruction(objective: ObjectiveContract, representation: string): string {
  if (objective.knowledgeType === "conceptual_causal") return `Use a ${representation} to separate the initiating change, the transmitting mechanism, the observable outcome, and the condition that limits the claim.`;
  if (objective.knowledgeType === "data_inquiry") return `Use a ${representation} to keep the deliberate change, measured outcome with units, controls, evidence, and limitation distinct.`;
  if (objective.knowledgeType === "spatial_structural") return `Use a ${representation} to anchor a reference frame and separate changed orientation from preserved structure.`;
  return `Use a ${representation} to show the relationship before the procedure: apply each reversible operation to the whole equality and check the result in the original relationship.`;
}

function remediationTerms(objective: ObjectiveContract): string[] {
  if (objective.knowledgeType === "conceptual_causal") return ["mechanism", "because", "condition"];
  if (objective.knowledgeType === "data_inquiry") return ["variable", "evidence", "control"];
  if (objective.knowledgeType === "spatial_structural") return ["reference", "preserved", "orientation"];
  return ["both", "check", "equal"];
}
