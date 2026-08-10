import type { InstructionContentBlock, InstructionRoute, InstructionStepKind, ObjectiveContract, PublicInstructionTask } from "@atlas/contracts";

export type InstructionStepFixture = {
  kind: InstructionStepKind;
  title: string;
  purpose: string;
  whyNext: string;
  content: InstructionContentBlock[];
  task: PublicInstructionTask | null;
  privateSecret: { expectedTerms: string[]; minimumLength: number; constructCriteria: string[] } | null;
};

export function buildInstructionFixture(input: { route: InstructionRoute; objective: ObjectiveContract; confirmedQuestion: string; diagnosticWasSkipped?: boolean }): InstructionStepFixture[] {
  const steps = input.route === "advanced_transfer" ? advancedFixture(input)
    : input.route === "conceptual_causal" ? conceptualFixture(input)
      : input.route === "data_inquiry" ? inquiryFixture(input)
        : input.route === "spatial_structural" ? spatialFixture(input)
          : input.objective.discipline === "physics" ? physicsFixture(input)
            : input.objective.discipline === "chemistry" && isIsotopeMassObjective(input) ? isotopeMassFixture(input)
              : input.objective.discipline === "chemistry" ? chemistryFixture(input)
                : input.objective.discipline === "biology" ? biologyQuantitativeFixture(input)
                  : mathematicsFixture(input);
  if (!input.diagnosticWasSkipped || input.route === "advanced_transfer") return steps;
  return [steps[0]!, beginnerOpening(input), ...steps.slice(1)];
}

function beginnerOpening(input: FixtureInput): InstructionStepFixture {
  if (isIsotopeMassObjective(input)) {
    return reading("concept_model", "Start with two baskets of apples", "See why the bigger group pulls the average closer.", "Turn the picture into a weighted average.", [
      analogy("Two baskets, one average", "Picture 60 apples at 69 g each and 40 apples at 71 g each. The bigger group pulls the average toward 69 g.", "Apple count works like isotope abundance. Apple weight works like isotope mass.", "Unlike apples, atoms of one isotope have a fixed mass."),
      diagram("The bigger group pulls harder", [
        { label: "60 apples", detail: "69 g each", visual: { subject: "fruit", container: "vessel", feature: "mass", relationToNext: "plus", quantity: 6 } },
        { label: "40 apples", detail: "71 g each", visual: { subject: "fruit", container: "vessel", feature: "mass", relationToNext: "arrow", quantity: 4 } },
        { label: "Mixed basket", detail: "Average nearer 69 g", visual: { subject: "fruit", container: "vessel", feature: "mass", relationToNext: "none", quantity: 6 } }
      ], "More light apples pull the average toward 69 g.", "Sixty 69-gram apples and forty 71-gram apples combine into one hundred apples whose average weight lies closer to 69 grams.")
    ]);
  }
  return reading("concept_model", "Start with a familiar picture", "Connect one everyday situation to the new idea before using formal language.", "The picture can now be translated into the lesson model.", [
    analogy("A map before the journey", "Think of a new idea like a place you have not visited. A simple map shows the few landmarks that matter before you follow detailed directions.", `The landmarks are the important parts of this goal: ${input.objective.studentFriendlyGoal}`, "A map helps organize the idea, but the scientific or mathematical model decides what is actually true."),
    diagram("The idea in three moves", [
      { label: "Notice", detail: "What is given?", visual: { subject: "table", container: "none", feature: "none", relationToNext: "arrow", quantity: 3 } },
      { label: "Connect", detail: "What relationship joins it?", visual: { subject: "graph", container: "none", feature: "none", relationToNext: "arrow", quantity: 3 } },
      { label: "Use", detail: "What does the goal ask for?", visual: { subject: "object", container: "none", feature: "none", relationToNext: "none", quantity: 1 } }
    ], "Move from what you know to the relationship, then to the goal.", "A three-part path moves from noticing what is given, to connecting it with a relationship, to using that relationship for the goal.")
  ]);
}

function isotopeMassFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    reading("concept_model", "Let each isotope contribute its share", "Build a weighted average from isotope mass and fractional abundance.", "A fresh isotope pair can show the calculation one piece at a time.", [paragraph("Each isotope contributes its mass multiplied by its share of the sample."), math("relative atomic mass = (mass 1 x fraction 1) + (mass 2 x fraction 2)", "Relative atomic mass equals the sum of each isotope mass times its fractional abundance.")]),
    reading("worked_example", "Mix two isotope groups", "See a weighted mean in a different isotope mixture.", "The next step leaves one contribution for you.", [paragraph("A sample is 75% isotope-24 and 25% isotope-26."), math("(24 x 0.75) + (26 x 0.25) = 24.5", "Eighteen plus six point five gives a relative atomic mass of twenty-four point five.")]),
    task("guided_completion", "Find two contributions", "Change each percentage to a fraction and multiply.", "The next case removes the named steps.", "A sample is 80% isotope-10 and 20% isotope-11. Find each weighted contribution and the relative atomic mass.", "math_text", "worked_completion", ["0.80", "0.20", "10.2"], 18),
    task("faded_practice", "Try a new isotope mixture", "Choose and apply the weighted-mean steps.", "A fresh case checks the complete method.", "An element is 30% isotope-62 and 70% isotope-64. Calculate its relative atomic mass.", "math_text", "constructed_response", ["0.30", "0.70", "63.4"], 18),
    task("independent_practice", "Solve a fresh weighted mean", "Coordinate fractions, products, and a reasonableness check.", "A short explanation makes the weighting visible.", "An element is 55% isotope-84 and 45% isotope-86. Calculate its relative atomic mass and explain why the result is closer to one isotope mass.", "math_text", "transfer", ["84.9", "84"], 24),
    task("self_explanation", "Explain the pull of abundance", "Connect the arithmetic to why the larger group matters more.", "The source can now serve as transfer.", "Why does the more abundant isotope pull the relative atomic mass closer to its own mass?", "plain_text", "self_explanation", ["more", "contribution"], 20)
  ]);
}

function isIsotopeMassObjective(input: FixtureInput): boolean {
  const text = `${input.objective.studentFriendlyGoal} ${input.confirmedQuestion}`.toLowerCase();
  return text.includes("isotope") && (text.includes("atomic mass") || text.includes("abundance"));
}

function mathematicsFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    reading("concept_model", "Name the invariant", "Use equivalent operations to preserve equality.", "An analogous case can now attach a reason to every move.", [paragraph("An equation states that two expressions name the same value. Applying the same reversible operation to both sides preserves equality."), math("a = b implies a + c = b + c", "If a equals b, adding the same c to both sides preserves equality.")]),
    reading("worked_example", "Study an analogous equation", "See the invariant applied in a different equation.", "Guided completion removes one worked step.", [paragraph("Analogous example: solve 3y - 4 = 11."), math("3y - 4 + 4 = 11 + 4", "Add four to both sides."), math("3y = 15; y = 5", "Divide both sides by three, then check.")]),
    task("guided_completion", "Complete one justified step", "Finish a parallel case with the first operation explicit.", "The next case fades the named operation.", "For 4z + 3 = 19, state the first equality-preserving operation and explain why it is valid.", "math_text", "worked_completion", ["subtract", "both sides"], 18),
    task("faded_practice", "Use the model with less support", "Choose and justify operations in a less-cued case.", "A fresh case checks whether the relationship is carrying the work.", "Solve 5p - 7 = 18. Give one reason for each operation.", "math_text", "constructed_response", ["add", "divide"], 20),
    task("independent_practice", "Try a fresh independent case", "Apply the relationship before any strategy hint.", "A self-explanation makes the invariant observable.", "Solve 6q + 1 = 25 and check the result in the original equation.", "math_text", "constructed_response", ["4", "check"], 18),
    task("self_explanation", "Explain what stays true", "Connect the procedure to the invariant.", "A contrast checks a provisional error without labeling the learner.", "Why does the same reversible operation on both sides preserve the solution set?", "plain_text", "self_explanation", ["equal", "same"], 24),
    task("error_hypothesis_check", "Discriminate between two moves", "Check a possible error without treating it as a learner trait.", "The source can now serve as transfer.", "A learner changes 2r + 5 = 17 to 2r = 12. Is this valid? Explain the equality-preserving operation.", "plain_text", "discrimination", ["valid", "subtract"], 20)
  ]);
}

function physicsFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    reading("concept_model", "Connect the physical model and units", "Relate net force, mass, acceleration, direction, and units.", "An analogous case demonstrates selection and checks.", [math("F_net = ma", "Net force equals mass times acceleration."), list(["Choose a positive direction.", "Combine forces before substitution.", "Check kilograms times metres per second squared gives newtons."])]),
    reading("worked_example", "Study an analogous force case", "Apply the relationship to a fresh system.", "Guided completion removes the substitution.", [paragraph("A 4.0 kg cart has a net force of 12 N east."), math("a = 12 N / 4.0 kg = 3.0 m/s^2 east", "Acceleration is net force divided by mass, retaining direction.")]),
    task("guided_completion", "Complete a unit-aware case", "Select the relationship and keep direction explicit.", "The next case fades the named relationship.", "A 5.0 kg object experiences 20 N west net force. Find acceleration and justify sign and units.", "math_text", "worked_completion", ["4", "m/s", "west"], 20),
    task("faded_practice", "Choose the physical relationship", "Use a fresh context with less scaffolding.", "Independent practice removes the surface match.", "A 2.5 kg cart changes velocity by 6.0 m/s in 3.0 s. Determine acceleration and net force with units.", "math_text", "constructed_response", ["2", "5", "newton"], 24),
    task("independent_practice", "Solve a fresh physical case", "Coordinate calculation, direction, and a reasonableness check.", "A model-boundary explanation follows.", "A 1200 kg car slows from 18 m/s to 12 m/s in 3.0 s. Find acceleration and net force, then interpret the sign.", "math_text", "transfer", ["-2", "-2400", "opposite"], 30),
    task("self_explanation", "State the model boundary", "Distinguish net force from a single force.", "The source can now serve as transfer.", "Why must forces be combined before using F_net = ma, and what system assumption is required?", "plain_text", "self_explanation", ["net", "system"], 26)
  ]);
}

function chemistryFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    reading("concept_model", "Track amount through units", "Use balanced coefficients only after converting measured quantities to moles.", "An analogous reaction can expose each conversion.", [list(["Balance the equation.", "Convert the given quantity to moles.", "Use the coefficient ratio.", "Convert to the requested unit and check assumptions."])]),
    reading("worked_example", "Study an analogous stoichiometry case", "Apply a mole ratio with units attached.", "Guided completion removes the final conversion.", [paragraph("For 2 H2 + O2 -> 2 H2O, 3.0 mol O2 requires 6.0 mol H2 if H2 is available."), math("3.0 mol O2 x 2 mol H2 / 1 mol O2 = 6.0 mol H2", "Moles of oxygen cancel, leaving moles of hydrogen.")]),
    task("guided_completion", "Complete a mole-ratio case", "Use coefficients as a unit-bearing ratio.", "The next case adds a mass conversion.", "For N2 + 3 H2 -> 2 NH3, how many moles NH3 form from 4.5 mol H2 with excess N2?", "math_text", "worked_completion", ["3.0", "mol"], 20),
    task("faded_practice", "Convert mass and amount", "Choose the conversion sequence with less support.", "Independent practice changes the substance.", "How many moles CO2 are in 44.0 g CO2? State the molar-mass assumption and units.", "math_text", "constructed_response", ["1.00", "mol"], 22),
    task("independent_practice", "Solve a fresh chemical case", "Coordinate balancing, amount conversion, and a limiting assumption.", "A boundary explanation follows.", "For 2 KClO3 -> 2 KCl + 3 O2, find moles O2 from 0.80 mol KClO3 at complete conversion.", "math_text", "transfer", ["1.2", "mol"], 24),
    task("self_explanation", "Explain the chemical boundary", "Distinguish a coefficient ratio from a mass ratio.", "The source can now serve as transfer.", "Why must a balanced-equation coefficient ratio be applied to moles rather than directly to grams?", "plain_text", "self_explanation", ["mole", "particle"], 24)
  ]);
}

function biologyQuantitativeFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    reading("concept_model", "Define numerator, denominator, and interval", "Tie each rate to a population and time boundary.", "An analogous dataset can show interpretation.", [math("rate = change / time", "Rate equals measured change divided by the observation interval."), list(["Name the measured population.", "State the time interval.", "Keep sampling limits explicit."])]),
    reading("worked_example", "Study an analogous growth case", "Calculate and interpret a fresh rate without implying causation.", "Guided completion changes the interval.", [paragraph("A culture rises from 200 to 320 cells in 4 h."), math("(320 - 200) / 4 h = 30 cells/h", "The average observed increase is thirty cells per hour.")]),
    task("guided_completion", "Complete a bounded rate", "Calculate a rate and attach population and interval.", "The next case reduces the cue.", "A culture changes from 150 to 270 cells in 6 h. Compute the average change rate with units.", "math_text", "worked_completion", ["20", "cells", "hour"], 20),
    task("faded_practice", "Interpret a proportion", "Choose an appropriate denominator.", "Independent practice adds a comparison boundary.", "18 of 60 sampled plants show a trait. Report the sample proportion and one sampling limitation.", "plain_text", "constructed_response", ["0.3", "sample"], 22),
    task("independent_practice", "Compare fresh biological rates", "Calculate without claiming an unmeasured mechanism.", "A causal-boundary explanation follows.", "Population A rises by 90 cells in 3 h; B rises by 100 cells in 5 h. Compare rates and state what this cannot establish.", "plain_text", "transfer", ["30", "20", "cause"], 28),
    task("self_explanation", "Separate measure from mechanism", "State why association does not establish mechanism.", "The source can now serve as transfer.", "What control is needed before explaining the rate difference causally?", "plain_text", "self_explanation", ["control", "comparison"], 24)
  ]);
}

function conceptualFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    task("prediction", "Make a prediction", "Commit to a directional prediction before explanation.", "The causal model can address the relationship.", "What would change first if the driving factor increased? State a direction and reason.", "plain_text", "constructed_response", ["because"], 20),
    reading("concept_model", "Trace the causal chain", "Connect cause, mechanism, and observable outcome.", "Contrasting cases test necessary links.", [paragraph("A causal explanation names the change, the mechanism that transmits it, and the observable consequence."), representation("Causal chain", "cause -> mechanism -> observable outcome", "A text chain from cause through mechanism to outcome.")]),
    task("contrasting_cases", "Compare two cases", "Distinguish causal from associated features.", "The decisive difference makes the mechanism observable.", "Two cases share an outcome, but only one contains the proposed mechanism. What observation distinguishes them?", "plain_text", "discrimination", ["observe", "mechanism"], 24),
    task("self_explanation", "Explain the mechanism", "State why each causal link is needed.", "A fresh application checks transfer.", "Explain the causal chain and name one boundary condition.", "plain_text", "self_explanation", ["because", "condition"], 28),
    task("independent_practice", "Apply the causal model", "Use the model in a fresh context without hints.", "The source can now serve as transfer.", "Apply the same causal model to a different context and predict one observable consequence.", "plain_text", "transfer", ["mechanism", "predict"], 24)
  ]);
}

function inquiryFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    task("prediction", "Predict before measuring", "State a directional prediction and a reason.", "Variables and controls can now test it.", "State how the dependent variable will respond and why.", "plain_text", "constructed_response", ["increase", "decrease"], 16),
    reading("investigation", "Define the investigation", "Identify variables, controls, units, range, and comparison.", "A plan can now make those boundaries operational.", [list(["Independent variable: deliberately changed", "Dependent variable: measured with units", "Controls: held consistent", "Range: safe and construct-relevant", "Comparison: baseline condition"])]),
    task("investigation", "Plan a fair comparison", "Choose variables, controls, units, range, and repeats.", "Evidence can then support a bounded claim.", "Name both variables, one control, measurement units, a safe range, and repeats.", "plain_text", "investigation", ["independent", "dependent", "unit"], 30),
    task("claim_evidence_reasoning", "Build claim-evidence-reasoning", "Connect a pattern to a bounded claim.", "A limitation keeps the conclusion within the design.", "Write one claim, one observation, and the reasoning that connects them.", "plain_text", "self_explanation", ["claim", "evidence", "because"], 32),
    task("independent_practice", "Name a limitation", "Identify what the design cannot establish.", "The source can now serve as transfer.", "Name one confound and one design change that reduces it.", "plain_text", "transfer", ["control", "repeat"], 22)
  ]);
}

function spatialFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    reading("annotated_representation", "Read the annotated view", "Use a text-equivalent representation before transformation.", "A task can now track invariants.", [representation("Annotated 2D view", "Reference axis, labeled parts, adjacency, and direction arrows.", "A labeled reference axis with named parts, adjacency statements, and direction arrows in text.")]),
    task("guided_completion", "Track one transformation", "Describe orientation while structural relationships stay explicit.", "A less-cued transformation follows.", "After a quarter-turn clockwise, which direction aligns with the original upward axis? Explain the frame.", "plain_text", "constructed_response", ["clockwise", "axis"], 20),
    task("independent_practice", "Transform a fresh structure", "Apply the reference frame without a cue.", "A self-explanation makes the invariant observable.", "Describe a reflection across a vertical axis and name one preserved relationship.", "plain_text", "transfer", ["reflection", "preserved"], 22),
    task("self_explanation", "Explain the invariant", "Distinguish change in view from change in structure.", "The source can now serve as transfer.", "Why can orientation change while adjacency remains the same?", "plain_text", "self_explanation", ["orientation", "relationship"], 22)
  ]);
}

function advancedFixture(input: FixtureInput): InstructionStepFixture[] {
  return completeRoute(input, [
    task("independent_practice", "Take a fresh transfer challenge", "Apply the construct in a changed context without hints.", "A self-explanation can reveal a gap without replaying a lesson.", "Construct a fresh example using the same relationship, solve or explain it, and identify one boundary check.", "plain_text", "transfer", ["boundary", "because"], 30),
    task("self_explanation", "Defend the method", "Make the governing reason and boundary condition explicit.", "The source can now serve as transfer.", "Why does the method apply, and when would it stop applying?", "plain_text", "self_explanation", ["because", "when"], 24)
  ]);
}

function completeRoute(input: FixtureInput, middle: InstructionStepFixture[]): InstructionStepFixture[] {
  return [reading("orientation", "Mark the destination", "Keep the confirmed capability and source visible without solving it.", "The route now develops the construct in fresh contexts.", [paragraph(input.objective.studentFriendlyGoal), paragraph(`Source transfer destination: ${input.confirmedQuestion}`)]), ...middle, sourceTask(input.confirmedQuestion)];
}

function reading(kind: InstructionStepKind, title: string, purpose: string, whyNext: string, content: InstructionContentBlock[]): InstructionStepFixture {
  return { kind, title, purpose, whyNext, content, task: null, privateSecret: null };
}
function task(kind: InstructionStepKind, title: string, purpose: string, whyNext: string, prompt: string, inputMode: "plain_text" | "math_text", taskModel: PublicInstructionTask["taskModel"], expectedTerms: string[], minimumLength: number): InstructionStepFixture {
  return { kind, title, purpose, whyNext, content: [paragraph(purpose)], task: { prompt, inputMode, taskModel, sourceQuestion: false, solutionAvailable: false, solutionRevealed: false }, privateSecret: { expectedTerms, minimumLength, constructCriteria: ["The response addresses the supplied construct and gives a relevant justification."] } };
}
function sourceTask(question: string): InstructionStepFixture {
  return { kind: "transfer_destination", title: "Return to the source", purpose: "Use the original question after analogous and fresh work.", whyNext: "A fresh assessment task follows before any decisive evidence decision.", content: [paragraph("The original question is unchanged. A complete solution is generated only after an explicit request.")], task: { prompt: question, inputMode: "math_text", taskModel: "transfer", sourceQuestion: true, solutionAvailable: true, solutionRevealed: false }, privateSecret: { expectedTerms: [], minimumLength: 12, constructCriteria: ["The response applies the target construct without relying on a revealed solution."] } };
}
function paragraph(text: string): InstructionContentBlock { return { kind: "paragraph", text }; }
function math(expression: string, spokenLabel: string): InstructionContentBlock { return { kind: "math", expression, spokenLabel }; }
function list(items: string[]): InstructionContentBlock { return { kind: "list", items }; }
function representation(title: string, description: string, textAlternative: string): InstructionContentBlock { return { kind: "representation", title, description, textAlternative }; }
function analogy(title: string, familiarSituation: string, conceptConnection: string, boundary: string): InstructionContentBlock { return { kind: "analogy", title, familiarSituation, conceptConnection, boundary }; }
type DiagramItem = Extract<InstructionContentBlock, { kind: "diagram" }>["items"][number];

function diagram(title: string, items: Array<DiagramItem & { visual: NonNullable<DiagramItem["visual"]> }>, caption: string, textAlternative: string): InstructionContentBlock {
  return { kind: "diagram", title, items, caption, textAlternative };
}
type FixtureInput = { objective: ObjectiveContract; confirmedQuestion: string; diagnosticWasSkipped?: boolean };
