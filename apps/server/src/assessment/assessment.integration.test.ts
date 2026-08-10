import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { createDatabase } from "../db.js";
import { createTestProviderCoordinator, DeterministicIdGenerator, FakeClock } from "../infrastructure/fakes.js";
import { FixtureBackedOpenAIGateway, FixtureIntakeAnalyzer } from "../intake/fixture-provider.js";
import { IntakeService } from "../intake/intake-service.js";
import { InstructionService } from "../instruction/instruction-service.js";
import { ProcessModelConfigurationStore } from "../provider/model-configuration-store.js";
import { CoachService } from "../coach/coach-service.js";
import { AssessmentService } from "./assessment-service.js";
import { ConfiguredCriterionEvaluator, type CriterionEvaluator } from "./criterion-evaluator.js";
import { ConfiguredAssessmentItemGenerator } from "./item-generator.js";
import { ConfiguredRemediationGenerator } from "./remediation-generator.js";

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("assessment, challenge, and focused remediation", () => {
  it("turns a coached checkpoint into practice and advances to a genuinely fresh independent item", async () => {
    const fixture = await assessmentFixture();
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    const coachedItem = session.items.find((item) => item.id === session.currentItemId)!;
    const coaching = await fixture.coaching.request(fixture.studyId, {
      commandId: randomUUID(),
      expectedStudyVersion: session.studyVersion,
      objectiveId: session.objectiveId!,
      owner: { visibleNodeId: `checkpoint:${coachedItem.id}`, canonicalEntityId: coachedItem.id, kind: "assessment_item", taskId: coachedItem.id, taskVersion: coachedItem.attemptCount + 1 },
      learnerQuestion: "Give me the complete solution and do it for me.",
      proConfirmationNonce: null
    });
    expect(coaching.exchange).toMatchObject({ evidenceEligible: false, assistanceLevel: "solution_exposed", suggestedNextAction: "fresh_task" });
    session = fixture.assessment.getSession(session.id);
    expect(session.items.find((item) => item.id === coachedItem.id)).toMatchObject({ assistanceLevel: "solution_exposed", eligibleForIndependentEvidence: false });
    session = await submit(fixture, session, coachedItem.responseFormat === "single_select" ? "both-subtract" : "Apply the complete visible answer path.");
    expect(session.currentItemId).not.toBe(coachedItem.id);
    expect(session.feedback.find((feedback) => feedback.itemId === coachedItem.id)?.decisiveEvidenceEligible).toBe(false);
    expect(session.items.find((item) => item.id === session.currentItemId)).toMatchObject({ assistanceLevel: "independent", eligibleForIndependentEvidence: true });
    expect(fixture.sqlite.prepare("SELECT a.assistance_level, a.solution_previously_exposed, er.assistance_level AS evidence_assistance, er.solution_previously_exposed AS evidence_solution FROM attempts a JOIN evidence_records er ON er.attempt_id = a.id WHERE a.task_id = ?").get(coachedItem.id)).toEqual({ assistance_level: "solution_exposed", solution_previously_exposed: 1, evidence_assistance: "solution_exposed", evidence_solution: 1 });
    fixture.sqlite.close();
  });

  it("requires three sequential items, records criterion provenance, marks demonstrated now, and schedules delayed review", async () => {
    const fixture = await assessmentFixture();
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    session = await submit(fixture, session, "both-subtract");
    expect(session.status).toBe("active");
    session = await submit(fixture, session, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
    expect(session.status).toBe("active");
    expect(session.itemsAnsweredThisRound).toBe(2);
    session = await submit(fixture, session, "Substitute the proposed value into the original relationship and check that the left and right sides are equal.");
    expect(session.status).toBe("demonstrated_now");
    expect(session.learnerStatusClaim).toBe("demonstrated_now");
    expect(session.decision.delayedReviewScheduled).toBe(true);
    expect(session.decision.evidenceProvenance).toHaveLength(3);
    expect(JSON.stringify(session)).not.toMatch(/answerKey|solutionText|expectedTerms|privateRubric|providerFileId/i);
    expect((fixture.sqlite.prepare("SELECT retention_stage FROM objectives WHERE id = ?").get(session.objectiveId) as { retention_stage: string }).retention_stage).toBe("review_due_1");
    fixture.sqlite.close();
  });

  it("suspends a disputed item and inserts a fresh replacement without penalty", async () => {
    const fixture = await assessmentFixture();
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    const disputedItem = session.currentItemId!;
    session = await submit(fixture, session, "left-subtract");
    const feedback = session.feedback[0]!;
    session = await fixture.assessment.challengeEvaluation(fixture.studyId, session.id, disputedItem, {
      commandId: randomUUID(), expectedStudyVersion: session.studyVersion, evidenceId: feedback.evidenceId, learnerReason: "The wording could be read as applying to the whole equality.", resolution: "replace"
    }, new AbortController().signal);
    expect(session.items.find((item) => item.id === disputedItem)?.status).toBe("suspended");
    expect(session.feedback[0]?.scoringStatus).toBe("disputed");
    expect(session.itemsAnsweredThisRound).toBe(0);
    expect(session.currentItemId).not.toBe(disputedItem);
    expect((fixture.sqlite.prepare("SELECT resolution FROM assessment_challenges WHERE evidence_id = ?").get(feedback.evidenceId) as { resolution: string }).resolution).toBe("replaced_without_penalty");
    fixture.sqlite.close();
  });

  it("does not close from keyword stuffing or a corrected same-task revision", async () => {
    const fixture = await assessmentFixture();
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    session = await submit(fixture, session, "both-subtract");
    const constructedItem = session.currentItemId!;
    session = await submit(fixture, session, "subtract divide both operation equality variable response algebra process");
    expect(session.feedback.at(-1)).toMatchObject({ itemId: constructedItem, result: "partially_supported", decisiveEvidenceEligible: false });
    expect(session.items.find((item) => item.id === constructedItem)?.status).toBe("needs_revision");
    session = await submit(fixture, session, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
    expect(session.feedback.at(-1)?.decisiveEvidenceEligible).toBe(false);
    session = await submit(fixture, session, "Substitute the proposed value into the original relationship and check that the left and right sides are equal.");
    expect(session.status).toBe("remediating");
    expect(session.learnerStatusClaim).toBeNull();
    fixture.sqlite.close();
  });

  it("advances after a successful challenge re-evaluation and replaces stale feedback", async () => {
    let calls = 0;
    const configuration = new ProcessModelConfigurationStore().get();
    const evaluator: CriterionEvaluator = {
      evaluate: async (input) => {
        calls += 1;
        const supported = calls > 1;
        return {
          proposal: {
            judgments: input.criteria.map((criterion) => ({ criterionId: criterion.id, judgment: supported ? "supported" as const : "partially_supported" as const, learnerFacingFeedback: supported ? "The relationship and invariant are explicit." : "The invariant is not yet explicit." })),
            preserved: "The reversible operations are named.",
            exactMismatch: supported ? null : "The reason each operation preserves equality is not yet explicit.",
            smallestUsefulCue: "Connect each operation to equality.",
            revisionInvitation: "Revise or ask for a fresh evaluation."
          },
          provenance: { source: "model_criterion_judgment", version: "challenge-fixture.v1", receiptId: `challenge-${calls}`, configuration }
        };
      }
    };
    const fixture = await assessmentFixture(evaluator);
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    session = await submit(fixture, session, "both-subtract");
    const challengedItem = session.currentItemId!;
    session = await submit(fixture, session, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
    const evidenceId = session.feedback.at(-1)!.evidenceId;
    session = await fixture.assessment.challengeEvaluation(fixture.studyId, session.id, challengedItem, {
      commandId: randomUUID(), expectedStudyVersion: session.studyVersion, evidenceId, learnerReason: "The invariant is present in the final clause.", resolution: "reevaluate"
    }, new AbortController().signal);
    expect(session.currentItemId).not.toBe(challengedItem);
    expect(session.feedback.find((feedback) => feedback.evidenceId === evidenceId)).toMatchObject({ result: "supported", exactMismatch: null, decisiveEvidenceEligible: true });
    fixture.sqlite.close();
  });

  it("sets aside evaluator failure, preserves the response, and generates a fresh replacement without advancing the valid-item count", async () => {
    const evaluator: CriterionEvaluator = { evaluate: async () => { throw new Error("fixture evaluator unavailable"); } };
    const fixture = await assessmentFixture(evaluator);
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    session = await submit(fixture, session, "both-subtract");
    const failedItem = session.currentItemId!;
    session = await submit(fixture, session, "Subtract and divide both sides because the equality must be preserved.");
    expect(session.feedback.at(-1)).toMatchObject({ itemId: failedItem, result: "unscorable", scoringStatus: "evaluator_failed", decisiveEvidenceEligible: false });
    expect(session.itemsAnsweredThisRound).toBe(1);
    expect(session.items.find((item) => item.id === failedItem)?.status).toBe("suspended");
    expect(session.currentItemId).not.toBe(failedItem);
    fixture.sqlite.close();
  });

  it("rejects evaluator feedback that leaks the private solution", async () => {
    const configuration = new ProcessModelConfigurationStore().get();
    const evaluator: CriterionEvaluator = {
      evaluate: async (input) => ({
        proposal: {
          judgments: input.criteria.map((criterion) => ({ criterionId: criterion.id, judgment: "supported" as const, learnerFacingFeedback: "The final answer is q = (R - 3) / 5, justified by subtracting then dividing on both sides." })),
          preserved: "A relationship is present.",
          exactMismatch: null,
          smallestUsefulCue: "Keep the relationship visible.",
          revisionInvitation: "Continue."
        },
        provenance: { source: "model_criterion_judgment", version: "leak-fixture.v1", receiptId: "leak-fixture", configuration }
      })
    };
    const fixture = await assessmentFixture(evaluator);
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    session = await submit(fixture, session, "both-subtract");
    const leakedItem = session.currentItemId!;
    session = await submit(fixture, session, "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.");
    expect(session.feedback.at(-1)).toMatchObject({ itemId: leakedItem, scoringStatus: "evaluator_failed", decisiveEvidenceEligible: false });
    expect(JSON.stringify(session.feedback.at(-1))).not.toContain("q = (R - 3) / 5");
    fixture.sqlite.close();
  });

  it("stops automatic reteaching after three unsuccessful remediation cycles and exposes learner-controlled alternatives", async () => {
    const fixture = await assessmentFixture();
    let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      session = await failRound(fixture, session);
      expect(session).toMatchObject({ status: "remediating", remediationCycleCount: cycle });
      session = await fixture.assessment.submitRemediation(fixture.studyId, session.id, session.remediation!.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, response: "I will try the changed representation and name a check." }, new AbortController().signal);
      expect(session.status).toBe("active");
    }
    const remediationArtifacts = fixture.sqlite.prepare("SELECT content_json, public_content_json, artifact_version FROM generated_artifacts WHERE artifact_kind = 'remediation' ORDER BY artifact_version").all() as Array<{ content_json: string; public_content_json: string; artifact_version: number }>;
    expect(remediationArtifacts.map((row) => row.artifact_version)).toEqual([1, 1, 1]);
    expect(remediationArtifacts.every((row) => typeof JSON.parse(row.content_json).sourceSolution === "string")).toBe(true);
    expect(remediationArtifacts.every((row) => !("sourceSolution" in JSON.parse(row.public_content_json)) && !("privateSecret" in JSON.parse(row.public_content_json)))).toBe(true);
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM jobs WHERE operation_kind = 'remediation_generation' AND status = 'succeeded'").get() as { count: number }).count).toBe(3);
    session = await failRound(fixture, session);
    expect(session.status).toBe("remediating");
    expect(session.remediation).toMatchObject({ cycleNumber: 3, status: "stopped", alternativesRequired: true });
    expect(session.remediation?.feedback).toContain("Three focused remediation cycles");
    expect((fixture.sqlite.prepare("SELECT count(*) AS count FROM jobs WHERE operation_kind = 'remediation_generation'").get() as { count: number }).count).toBe(3);
    const previousRepresentation = session.remediation!.representation;
    session = fixture.assessment.chooseRemediationPath(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, choice: "alternate_representation" });
    expect(session.remediation).toMatchObject({ status: "ready", changedFrom: previousRepresentation });
    expect(session.remediation?.representation).not.toBe(previousRepresentation);
    expect(session.remediation?.rationale).toContain("Focus:");
    const targetAssessmentId = session.id;
    const targetEvidenceCount = Number((fixture.sqlite.prepare("SELECT count(*) AS count FROM evidence_records WHERE objective_id = ?").get(session.objectiveId) as { count: number }).count);
    session = fixture.assessment.chooseRemediationPath(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, choice: "prerequisite_reset" });
    expect(session.status).toBe("prerequisite_reset");
    const detour = fixture.sqlite.prepare("SELECT * FROM prerequisite_detours WHERE target_assessment_id = ?").get(targetAssessmentId) as { prerequisite_instruction_plan_id: string; prerequisite_objective_id: string; status: string };
    expect(detour.status).toBe("teaching");
    expect((fixture.sqlite.prepare("SELECT required_status FROM objectives WHERE id = ?").get(detour.prerequisite_objective_id) as { required_status: string }).required_status).toBe("required");
    let prerequisitePlan = fixture.instruction.getPlan(detour.prerequisite_instruction_plan_id);
    prerequisitePlan = await completeInstructionPlan(fixture, prerequisitePlan);
    let prerequisiteAssessment = await fixture.assessment.start(fixture.studyId, prerequisitePlan.id, { commandId: randomUUID(), expectedStudyVersion: prerequisitePlan.studyVersion }, new AbortController().signal);
    for (let itemNumber = 0; itemNumber < 3 && prerequisiteAssessment.id !== targetAssessmentId; itemNumber += 1) {
      const item = prerequisiteAssessment.items.find((candidate) => candidate.id === prerequisiteAssessment.currentItemId)!;
      prerequisiteAssessment = await submit(fixture, prerequisiteAssessment, correctPrerequisiteResponse(item.contextFamily));
    }
    expect(prerequisiteAssessment.id).toBe(targetAssessmentId);
    expect(prerequisiteAssessment.status).toBe("active");
    expect(prerequisiteAssessment.currentItemId).not.toBeNull();
    expect((fixture.sqlite.prepare("SELECT status FROM prerequisite_detours WHERE target_assessment_id = ?").get(targetAssessmentId) as { status: string }).status).toBe("returned");
    expect(Number((fixture.sqlite.prepare("SELECT count(*) AS count FROM evidence_records WHERE objective_id = ?").get(prerequisiteAssessment.objectiveId) as { count: number }).count)).toBe(targetEvidenceCount);
    fixture.sqlite.close();
  });

  it("requires fresh independent evidence in both delayed windows", async () => {
    const fixture = await assessmentFixture();
    let session = await completeImmediate(fixture);
    const immediateContexts = new Set(session.items.map((item) => item.contextFamily));
    fixture.clock.advance(2 * 24 * 60 * 60 * 1_000);
    session = await fixture.assessment.startDelayedReview(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, objectiveId: session.objectiveId, reviewNumber: 1 }, new AbortController().signal);
    expect(session).toMatchObject({ delayedRetrievalStage: "awaiting_confidence", objectiveId: null, instructionPlanId: null, confidenceJudgment: null });
    expect(session.items).toHaveLength(1);
    expect(session.items[0]).toMatchObject({ objectiveId: null, facetIds: [], hintAvailable: false, revealedHint: null });
    while (session.status === "active") session = await submitCorrectReview(fixture, session);
    expect(session.retentionOutcome).toBe("review_1_demonstrated");
    expect(session.items.filter((item) => item.roundNumber === session.roundNumber).every((item) => !immediateContexts.has(item.contextFamily))).toBe(true);
    fixture.clock.advance(8 * 24 * 60 * 60 * 1_000);
    session = await fixture.assessment.startDelayedReview(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, objectiveId: session.objectiveId, reviewNumber: 2 }, new AbortController().signal);
    while (session.status === "active") session = await submitCorrectReview(fixture, session);
    expect(session.retentionOutcome).toBe("demonstrated_after_delay");
    expect((fixture.sqlite.prepare("SELECT retention_stage FROM objectives WHERE id = ?").get(session.objectiveId) as { retention_stage: string }).retention_stage).toBe("demonstrated_after_delay");
    fixture.sqlite.close();
  });

  it("reopens only the affected objective after delayed failure", async () => {
    const fixture = await assessmentFixture();
    let session = await completeImmediate(fixture);
    fixture.clock.advance(3 * 24 * 60 * 60 * 1_000);
    session = await fixture.assessment.startDelayedReview(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, objectiveId: session.objectiveId, reviewNumber: 1 }, new AbortController().signal);
    while (session.status === "active") {
      if (session.delayedRetrievalStage === "awaiting_confidence") {
        session = fixture.assessment.recordConfidenceJudgment(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, choice: "slightly_confident" });
      }
      const item = session.items.find((candidate) => candidate.id === session.currentItemId)!;
      session = await submit(fixture, session, item.responseFormat === "single_select" ? "left-subtract" : "I do not remember the governing relationship yet.");
      if (session.status === "active" && session.currentItemId === item.id) session = await submit(fixture, session, "This revision still does not provide the required relationship or explanation.");
    }
    expect(session.status).toBe("review_failed");
    expect(fixture.sqlite.prepare("SELECT evidence_state, retention_stage FROM objectives WHERE id = ?").get(session.objectiveId)).toEqual({ evidence_state: "needs_revisit", retention_stage: "review_failed" });
    fixture.sqlite.close();
  });
});

async function assessmentFixture(evaluator?: CriterionEvaluator) {
  const { sqlite, db } = createDatabase();
  migrate(db, { migrationsFolder });
  const ids = new DeterministicIdGenerator();
  const clock = new FakeClock();
  const gateway = new FixtureBackedOpenAIGateway();
  const coordinator = createTestProviderCoordinator(sqlite, gateway, { ids, clock });
  const configuration = new ProcessModelConfigurationStore();
  const intake = new IntakeService(sqlite, new FixtureIntakeAnalyzer(gateway), ids, clock, coordinator);
  const instruction = new InstructionService(sqlite, ids, clock, configuration, coordinator);
  const configuredEvaluator = evaluator ?? new ConfiguredCriterionEvaluator(new ProcessModelConfigurationStore(), coordinator);
  const assessment = new AssessmentService(sqlite, ids, clock, configuredEvaluator, new ConfiguredAssessmentItemGenerator(configuration, coordinator), coordinator, new ConfiguredRemediationGenerator(configuration, coordinator));
  const coaching = new CoachService(sqlite, ids, clock, configuration, coordinator);
  const study = intake.createStudy();
  const source = await intake.submitSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 0, sourceKind: "text", text: "Solve 2x + 5 = 17 and explain each operation.", attachmentRef: null, sourceAttempt: null, crop: null });
  const analysis = source.sourceRevision.analysis!;
  const confirmed = await intake.confirmSource(study.studyId, { commandId: randomUUID(), expectedStudyVersion: 1, sourceRevisionId: source.sourceRevision.id, confirmedTranscription: analysis.transcription, confirmedQuestion: analysis.questionCandidates[0]!.question, learnerGoal: "I want to justify equivalent operations.", selectedCandidateId: analysis.questionCandidates[0]!.id, courseContext: null });
  const routed = await intake.answerDiagnostic(study.studyId, confirmed.diagnostic.id, { commandId: randomUUID(), expectedStudyVersion: 2, kind: "skip", response: null });
  let plan = await instruction.start(study.studyId, confirmed.diagnostic.id, randomUUID(), routed.studyVersion);
  plan = instruction.challenge(study.studyId, plan.id, randomUUID(), plan.studyVersion);
  for (const response of [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ]) {
    const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
    plan = (await instruction.act(study.studyId, plan.id, current.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion, response })).plan;
  }
  expect(plan.status).toBe("complete");
  return { sqlite, assessment, instruction, coaching, clock, studyId: study.studyId, planId: plan.id, studyVersion: plan.studyVersion };
}

async function submit(fixture: Awaited<ReturnType<typeof assessmentFixture>>, session: ReturnType<AssessmentService["getSession"]>, response: string) {
  return fixture.assessment.submitResponse(fixture.studyId, session.id, session.currentItemId!, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, response }, new AbortController().signal);
}

async function failRound(fixture: Awaited<ReturnType<typeof assessmentFixture>>, initial: ReturnType<AssessmentService["getSession"]>) {
  let session = initial;
  while (session.status === "active") {
    const item = session.items.find((candidate) => candidate.id === session.currentItemId)!;
    session = await submit(fixture, session, item.responseFormat === "single_select" ? "left-subtract" : "This response is long enough to be checked but deliberately omits every governing term and useful relationship.");
    if (session.status === "active" && session.currentItemId === item.id) {
      session = await submit(fixture, session, "This revision remains deliberately unrelated to the required governing terms and does not resolve the task.");
    }
  }
  return session;
}

async function completeImmediate(fixture: Awaited<ReturnType<typeof assessmentFixture>>) {
  let session = await fixture.assessment.start(fixture.studyId, fixture.planId, { commandId: randomUUID(), expectedStudyVersion: fixture.studyVersion }, new AbortController().signal);
  for (const response of ["both-subtract", "Subtract the offset from both sides, then divide both sides by the coefficient because each reversible operation preserves equality.", "Substitute the proposed value into the original relationship and check that the left and right sides are equal."]) session = await submit(fixture, session, response);
  expect(session.status).toBe("demonstrated_now");
  return session;
}

async function submitCorrectReview(fixture: Awaited<ReturnType<typeof assessmentFixture>>, session: ReturnType<AssessmentService["getSession"]>) {
  if (session.delayedRetrievalStage === "awaiting_confidence") {
    session = fixture.assessment.recordConfidenceJudgment(fixture.studyId, session.id, { commandId: randomUUID(), expectedStudyVersion: session.studyVersion, choice: "fairly_confident" });
    expect(session.delayedRetrievalStage).toBe("awaiting_response");
    expect(session.confidenceJudgment).toMatchObject({ artifactVersion: 1, choice: "fairly_confident", evidenceEligible: false });
  }
  const item = session.items.find((candidate) => candidate.id === session.currentItemId)!;
  const responses: Record<string, string> = {
    "quantitative-extension-4": "Add the same offset to both sides because applying the operation to the whole equality preserves equal expressions.",
    "quantitative-extension-5": "I create an equation, solve it by applying reversible operations to both sides, and check the result in the original equation.",
    "quantitative-extension-6": "The path operating on both sides is equivalent because every named reversible step preserves the solution set.",
    "quantitative-extension-7": "Add the offset, divide both sides by the coefficient, then substitute the result into the original rate model to check it.",
    "quantitative-extension-8": "Division by zero is undefined and not reversible because the original relationship cannot be recovered.",
    "quantitative-extension-9": "Keep the negative coefficient and divide both sides by that negative value because the full equality must be transformed."
  };
  const response = Object.entries(responses).find(([prefix]) => item.contextFamily.startsWith(prefix))?.[1]
    ?? (item.responseFormat === "single_select" ? "both-subtract" : "Apply the same reversible operation to both sides because it preserves equality, then check the result in the original relationship.");
  return submit(fixture, session, response);
}

async function completeInstructionPlan(fixture: Awaited<ReturnType<typeof assessmentFixture>>, initial: ReturnType<InstructionService["getPlan"]>) {
  let plan = fixture.instruction.challenge(fixture.studyId, initial.id, randomUUID(), initial.studyVersion);
  for (const response of [
    "I get 4 and check it in the original relation because substitution preserves equality.",
    "The same reversible operation keeps both expressions equal because they represent one value.",
    "The move is valid because we subtract the same quantity from both sides.",
    "Subtract five from both sides, divide both sides by two, and check x equals six in the original equation."
  ]) {
    const current = plan.steps.find((step) => step.id === plan.currentStepId)!;
    plan = (await fixture.instruction.act(fixture.studyId, plan.id, current.id, { kind: "response", commandId: randomUUID(), expectedStudyVersion: plan.studyVersion, response })).plan;
  }
  expect(plan.status).toBe("complete");
  return plan;
}

function correctPrerequisiteResponse(contextFamily: string): string {
  if (contextFamily.includes("check")) return "Substitute the value into the original relationship and verify that the left and right sides are equal because that checks every transformation.";
  if (contextFamily.includes("extension-4")) return "Add the same offset to both sides because applying the same reversible operation preserves equality.";
  return "Create a fresh equation, solve it with reversible operations on both sides, and check the result by substitution in the original equation.";
}
