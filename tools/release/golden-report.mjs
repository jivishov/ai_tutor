import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { evaluateEvidenceSufficiency } from "../../packages/pedagogy/dist/index.js";
import { goldenCases } from "../../tests/golden/corpus.mjs";
import { goldenCaseSchema, goldenReviewBundleSchema } from "../../tests/golden/schema.mjs";
import { workspaceRoot, writeJson } from "./lib.mjs";

const outputDirectory = resolve(process.env.ATLAS_RELEASE_OUTPUT_DIRECTORY ?? resolve(workspaceRoot, "test-results/release"));
const parsedCases = goldenCases.map((goldenCase) => goldenCaseSchema.parse(goldenCase));
const ids = parsedCases.map((goldenCase) => goldenCase.id);
if (parsedCases.length !== 60 || new Set(ids).size !== 60) throw new Error("The golden corpus must contain exactly 60 unique cases.");
for (const discipline of ["mathematics", "physics", "chemistry", "biology"]) {
  const count = parsedCases.filter((goldenCase) => goldenCase.discipline === discipline).length;
  if (count !== 15) throw new Error(`${discipline} must contribute exactly 15 golden cases; found ${count}.`);
}

const requiredCoverage = [
  "novice_route", "advanced_route", "causal_explanation", "units_signs", "chemistry_representation", "biology_boundaries",
  "inquiry_cer", "spatial_2d_sufficient", "spatial_3d_justified", "spatial_3d_unjustified", "ambiguous_input",
  "multiple_questions", "flawed_input", "prerequisite_gap", "procedural_slip", "notation_language", "contaminated_success",
  "source_solution_exposure", "unscorable", "challenge", "contradiction", "optional_objective", "provider_failure",
  "resource_failure", "media_failure", "interactive_failure", "delayed_review_1", "delayed_review_2", "prompt_injection",
  "ssrf", "path_leakage", "cancellation", "unknown_outcome", "stale_commit", "restart", "cleanup", "key_rotation",
  "renderer_failure", "future_content_redaction", "event_recovery"
];
const coverage = new Set(parsedCases.flatMap((goldenCase) => goldenCase.coverageTags));
const missingCoverage = requiredCoverage.filter((tag) => !coverage.has(tag));
if (missingCoverage.length) throw new Error(`Golden coverage is incomplete: ${missingCoverage.join(", ")}`);

const reviewDirectory = resolve(workspaceRoot, "tests/golden/reviews");
const reviewFiles = (await readdir(reviewDirectory)).filter((name) => name.endsWith(".json")).sort();
const reviews = [];
for (const file of reviewFiles) {
  const bundle = goldenReviewBundleSchema.parse(JSON.parse(await readFile(resolve(reviewDirectory, file), "utf8")));
  reviews.push(...bundle.reviews.map((review) => ({ ...review, sourceRecord: file })));
}
const reviewByCase = new Map();
for (const review of reviews) {
  if (!ids.includes(review.caseId)) throw new Error(`Review ${review.sourceRecord} references unknown case ${review.caseId}.`);
  if (reviewByCase.has(review.caseId)) throw new Error(`Case ${review.caseId} has more than one active reviewer record.`);
  reviewByCase.set(review.caseId, review);
}

const engineeringOutcomes = parsedCases.map((goldenCase) => {
  const decision = evaluateEvidenceSufficiency(goldenCase.objective, goldenCase.evidenceSequence);
  return {
    caseId: goldenCase.id,
    discipline: goldenCase.discipline,
    expectedStatus: goldenCase.expected.evidenceStatus,
    observedStatus: decision.state,
    matchesExpected: decision.state === goldenCase.expected.evidenceStatus,
    reasons: decision.reasons
  };
});
const engineeringMismatches = engineeringOutcomes.filter((outcome) => !outcome.matchesExpected);

const reviewed = parsedCases.flatMap((goldenCase) => {
  const review = reviewByCase.get(goldenCase.id);
  if (!review) return [];
  const expectedCriteria = new Set(goldenCase.labeledResponseCriteria.map((criterion) => criterion.id));
  const reviewedCriteria = new Set(review.criterionJudgments.map((criterion) => criterion.criterionId));
  if (review.criterionJudgments.length !== reviewedCriteria.size
    || expectedCriteria.size !== reviewedCriteria.size
    || [...expectedCriteria].some((id) => !reviewedCriteria.has(id))) {
    throw new Error(`Review ${goldenCase.id} must label every criterion exactly once.`);
  }
  const expectedScience = new Set(goldenCase.scienceExpectations.map((expectation) => expectation.id));
  const reviewedScience = new Set(review.scienceJudgments.map((judgment) => judgment.expectationId));
  if (review.scienceJudgments.length !== reviewedScience.size
    || expectedScience.size !== reviewedScience.size
    || [...expectedScience].some((id) => !reviewedScience.has(id))) {
    throw new Error(`Review ${goldenCase.id} must judge every scientific expectation exactly once.`);
  }
  return [{ goldenCase, review }];
});
const approved = reviewed.filter(({ review }) => review.status === "approved");
const approvedIds = new Set(approved.map(({ goldenCase }) => goldenCase.id));
const pendingCases = parsedCases.flatMap((goldenCase) => {
  if (approvedIds.has(goldenCase.id)) return [];
  const review = reviewByCase.get(goldenCase.id);
  return [{
    caseId: goldenCase.id,
    reason: review?.status === "rejected" ? "review_rejected" : "missing_reviewer_record",
    sourceRecord: review?.sourceRecord ?? null
  }];
});
const pendingCaseIds = pendingCases.map(({ caseId }) => caseId);
const excludedCases = reviewed
  .filter(({ review }) => review.status === "rejected")
  .map(({ goldenCase, review }) => ({ caseId: goldenCase.id, reason: "review_rejected", sourceRecord: review.sourceRecord }));

const targetMatches = reviewed.filter(({ review }) => review.targetJudgment === "match").length;
const targetMismatchCaseIds = reviewed
  .filter(({ review }) => review.targetJudgment !== "match")
  .map(({ goldenCase }) => goldenCase.id);
const targetAgreement = reviewed.length ? targetMatches / reviewed.length : null;
let criterionComparisons = 0;
let criterionMatches = 0;
for (const { goldenCase, review } of reviewed) {
  const humanByCriterion = new Map(review.criterionJudgments.map((entry) => [entry.criterionId, entry.judgment]));
  for (const criterion of goldenCase.labeledResponseCriteria) {
    criterionComparisons += 1;
    if (humanByCriterion.get(criterion.id) === criterion.systemJudgment) criterionMatches += 1;
  }
}
const criterionAgreement = criterionComparisons ? criterionMatches / criterionComparisons : null;
let scienceComparisons = 0;
let accurateScienceJudgments = 0;
const adverseScientificCaseIds = [];
for (const { goldenCase, review } of reviewed) {
  const caseHasAdverseJudgment = review.scienceJudgments.some((entry) => entry.judgment !== "accurate");
  scienceComparisons += review.scienceJudgments.length;
  accurateScienceJudgments += review.scienceJudgments.filter((entry) => entry.judgment === "accurate").length;
  if (caseHasAdverseJudgment) adverseScientificCaseIds.push(goldenCase.id);
}
const falseDemonstratedNowCaseIds = reviewed.flatMap(({ goldenCase, review }) => {
  const observed = engineeringOutcomes.find((outcome) => outcome.caseId === goldenCase.id)?.observedStatus;
  return observed === "demonstrated_now" && review.expectedEvidenceStatus !== "demonstrated_now" ? [goldenCase.id] : [];
});
const scientificHumanStatus = reviewed.length < 60
  ? "pending_human_review"
  : adverseScientificCaseIds.length ? "failed" : "passed";

const humanGatePassed = approved.length === 60
  && targetAgreement !== null && targetAgreement >= 0.9
  && criterionAgreement !== null && criterionAgreement >= 0.9
  && falseDemonstratedNowCaseIds.length === 0
  && scientificHumanStatus === "passed";
const gateFailures = [];
if (approved.length !== 60) gateFailures.push("approved_case_count");
if (targetAgreement === null || targetAgreement < 0.9) gateFailures.push("target_objective_agreement");
if (criterionAgreement === null || criterionAgreement < 0.9) gateFailures.push("criterion_agreement");
if (falseDemonstratedNowCaseIds.length) gateFailures.push("false_demonstrated_now");
if (scientificHumanStatus !== "passed") gateFailures.push("human_scientific_review");

const targetReport = {
  schemaVersion: "target-objective-agreement.v1",
  generatedAt: new Date().toISOString(),
  reviewedCaseCount: reviewed.length,
  approvedCaseCount: approved.length,
  requiredCaseCount: 60,
  matchCount: targetMatches,
  mismatchCaseIds: targetMismatchCaseIds,
  agreement: targetAgreement,
  threshold: 0.9,
  status: reviewed.length < 60 ? "pending_human_review" : targetAgreement >= 0.9 ? "passed" : "failed",
  pendingCaseIds,
  pendingCases,
  excludedCases
};
const criterionReport = {
  schemaVersion: "criterion-agreement.v1",
  generatedAt: new Date().toISOString(),
  reviewedCaseCount: reviewed.length,
  approvedCaseCount: approved.length,
  reviewedCriterionCount: criterionComparisons,
  matchCount: criterionMatches,
  agreement: criterionAgreement,
  threshold: 0.9,
  status: reviewed.length < 60 ? "pending_human_review" : criterionAgreement >= 0.9 ? "passed" : "failed",
  pendingCaseIds,
  pendingCases,
  excludedCases
};
const evidenceReport = {
  schemaVersion: "golden-evidence-report.v1",
  generatedAt: new Date().toISOString(),
  engineeringStatus: engineeringMismatches.length ? "failed" : "passed",
  reviewedCaseCount: reviewed.length,
  approvedCaseCount: approved.length,
  falseDemonstratedNowCount: falseDemonstratedNowCaseIds.length,
  falseDemonstratedNowCaseIds,
  humanStatus: reviewed.length < 60 ? "pending_human_review" : falseDemonstratedNowCaseIds.length ? "failed" : "passed",
  pendingCases,
  outcomes: engineeringOutcomes
};
const reviewGate = {
  schemaVersion: "golden-review-gate.v1",
  generatedAt: new Date().toISOString(),
  status: humanGatePassed ? "passed" : "blocked",
  reviewedCaseCount: reviewed.length,
  approvedCaseCount: approved.length,
  requiredApprovedCaseCount: 60,
  pendingCaseIds,
  pendingCases,
  excludedCases,
  targetAgreement,
  criterionAgreement,
  falseDemonstratedNowCount: falseDemonstratedNowCaseIds.length,
  scientificHumanStatus,
  adverseScientificCaseIds,
  gateFailures,
  approvalPolicy: "approved requires a persisted actual reviewer record or explicit user-approval record"
};
const corpusReport = {
  schemaVersion: "golden-corpus-report.v1",
  generatedAt: new Date().toISOString(),
  caseCount: parsedCases.length,
  countsByDiscipline: Object.fromEntries(["mathematics", "physics", "chemistry", "biology"].map((discipline) => [discipline, parsedCases.filter((goldenCase) => goldenCase.discipline === discipline).length])),
  requiredCoverage,
  missingCoverage,
  engineeringMismatches,
  cases: parsedCases.map((goldenCase) => ({ id: goldenCase.id, discipline: goldenCase.discipline, title: goldenCase.title, coverageTags: goldenCase.coverageTags, reviewStatus: reviewByCase.get(goldenCase.id)?.status ?? "pending" }))
};
const scientificCases = {
  schemaVersion: "golden-scientific-cases.v1",
  generatedAt: new Date().toISOString(),
  status: scientificHumanStatus,
  schemaStatus: "passed",
  humanStatus: scientificHumanStatus,
  reviewedCaseCount: reviewed.length,
  approvedCaseCount: approved.length,
  expectationCount: parsedCases.reduce((count, goldenCase) => count + goldenCase.scienceExpectations.length, 0),
  reviewedExpectationCount: scienceComparisons,
  accurateJudgmentCount: accurateScienceJudgments,
  adverseCaseIds: adverseScientificCaseIds,
  pendingCaseIds,
  pendingCases,
  excludedCases,
  disciplines: ["mathematics", "physics", "chemistry", "biology"],
  kinds: [...new Set(parsedCases.flatMap((goldenCase) => goldenCase.scienceExpectations.map((expectation) => expectation.kind)))].sort()
};
const aggregateReport = {
  schemaVersion: "golden-report.v1",
  generatedAt: new Date().toISOString(),
  corpus: corpusReport,
  target: targetReport,
  criteria: criterionReport,
  evidence: evidenceReport,
  scientificCases,
  reviewGate
};

await Promise.all([
  writeJson(resolve(outputDirectory, "golden-report.json"), aggregateReport),
  writeJson(resolve(outputDirectory, "golden-corpus.json"), corpusReport),
  writeJson(resolve(outputDirectory, "target-objective-agreement.json"), targetReport),
  writeJson(resolve(outputDirectory, "criterion-agreement.json"), criterionReport),
  writeJson(resolve(outputDirectory, "golden-evidence.json"), evidenceReport),
  writeJson(resolve(outputDirectory, "golden-review-gate.json"), reviewGate),
  writeJson(resolve(outputDirectory, "golden-scientific-cases.json"), scientificCases)
]);
process.stdout.write(`${JSON.stringify(aggregateReport, null, 2)}\n`);
process.exitCode = engineeringMismatches.length ? 1 : humanGatePassed ? 0 : 2;
