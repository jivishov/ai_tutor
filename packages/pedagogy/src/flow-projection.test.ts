import { describe, expect, it } from "vitest";
import { createDefaultPresentationPreference, type ObjectiveContract, type PublicStudyRecovery } from "@atlas/contracts";
import { deriveFlowProjection } from "./flow-projection.js";
import { deriveReviewedLocalHookFixture } from "./hook-fixtures.js";

const studyId = "00000000-0000-4000-8000-000000000101";
const sourceId = "00000000-0000-4000-8000-000000000102";
const objectiveId = "00000000-0000-4000-8000-000000000103";
const diagnosticId = "00000000-0000-4000-8000-000000000104";
const planId = "00000000-0000-4000-8000-000000000105";
const activeStepId = "00000000-0000-4000-8000-000000000106";
const futureStepId = "00000000-0000-4000-8000-000000000107";
const assessmentId = "00000000-0000-4000-8000-000000000108";
const itemId = "00000000-0000-4000-8000-000000000109";
const prerequisiteId = "00000000-0000-4000-8000-000000000110";

describe("educational Flow projection", () => {
  it("is deterministic and exposes only the active node plus safe next-purpose metadata", () => {
    const recovery = instructionRecovery();
    const preference = createDefaultPresentationPreference("flow");
    const objective = recovery.objectives[0]!.contract;
    const review = { schemaVersion: "reviewed-media.v1" as const, identity: { provider: "trusted_local" as const, assetKey: `flow-hook-${objective.knowledgeType}-v1` }, reviewStatus: "reviewed" as const, reviewedAt: "2026-07-15T01:52:24.000Z", captionStatus: "not_applicable" as const, semanticAlternative: "Equivalent non-explanatory text.", targetExplanationClassification: "non_explanatory" as const, hookEligible: true, embedEligible: false, evidenceEligible: false as const };
    const hook = deriveReviewedLocalHookFixture(recovery.studyId, objective, review);
    const first = deriveFlowProjection(recovery, preference, null, hook);
    const second = deriveFlowProjection(structuredClone(recovery), structuredClone(preference), null, structuredClone(hook));

    expect(second).toEqual(first);
    expect(first.activeNodeId).toBe(`instruction:${activeStepId}`);
    expect(first.sourceContext).toEqual({
      visibility: "visible",
      confirmedQuestion: "Solve 3x + 2 = 20.",
      learnerGoal: "I want to justify equivalent operations.",
      screenshotRendition: null
    });
    expect(first.safePreview).toEqual({
      id: `instruction:${futureStepId}`,
      phase: "independent_demonstration",
      learningFunction: "independent_evidence",
      title: "Apply in a fresh context",
      purpose: "Transfer the model without a worked step."
    });
    expect(JSON.stringify(first)).not.toContain("FUTURE_TASK_SECRET");
    expect(first.nodes.filter((node) => node.status === "active")).toHaveLength(1);
    expect(first.nodes.find((node) => node.kind === "elicitation")?.hook).toMatchObject({
      media: { kind: "trusted_scenario", provenance: "trusted_local", url: null, containsTargetExplanation: false },
      instructionalExposure: "non_explanatory",
      evidenceEligible: false
    });
  });

  it("binds detour products to the active prerequisite and restores target Hook authority after return", () => {
    const detour = instructionRecovery();
    const sharedTarget = detour.objectives[0]!;
    const prerequisite = prerequisiteObjective(sharedTarget.contract);
    detour.objectives.push({
      contract: prerequisite,
      evidenceState: "learning",
      retentionStage: "not_scheduled",
      supportedFacetIds: [],
      unresolvedFacetIds: ["variables"]
    });
    detour.instructionPlan = {
      ...detour.instructionPlan!,
      objectiveId: prerequisite.id,
      route: "data_inquiry",
      routeBasis: "A demonstrated blocking prerequisite requires a bounded detour.",
      title: "Prerequisite variable-identification route",
      currentStepId: futureStepId,
      steps: detour.instructionPlan!.steps.map((step) => step.id === activeStepId
        ? { ...step, status: "complete" as const }
        : { ...step, kind: "prediction" as const, status: "ready" as const })
    };

    const detourProjection = deriveFlowProjection(
      detour,
      createDefaultPresentationPreference("flow"),
      null,
      reviewedHookFor(detour.studyId, prerequisite)
    );
    const detourActive = detourProjection.nodes.find((node) => node.id === detourProjection.activeNodeId)!;

    expect(detourProjection.objectiveContext).toMatchObject({
      objectiveId: sharedTarget.contract.id,
      targetCapability: sharedTarget.contract.studentFriendlyGoal
    });
    expect(detourActive.studentProduct?.objectiveId).toBe(prerequisite.id);
    expect(detourProjection.nodes.every((node) => node.hook === null)).toBe(true);

    const returned = structuredClone(detour);
    returned.phase = "assessment";
    returned.studyVersion += 1;
    returned.instructionPlan = {
      ...returned.instructionPlan!,
      status: "complete",
      currentStepId: null,
      steps: returned.instructionPlan!.steps.map((step) => ({ ...step, status: "complete" as const }))
    };
    returned.assessment = targetAssessment(sharedTarget.contract.id);

    const returnedProjection = deriveFlowProjection(
      returned,
      createDefaultPresentationPreference("flow"),
      null,
      reviewedHookFor(returned.studyId, sharedTarget.contract)
    );
    const returnedActive = returnedProjection.nodes.find((node) => node.id === returnedProjection.activeNodeId)!;
    const completedDetourProducts = returnedProjection.nodes
      .filter((node) => node.id.startsWith("instruction:") && node.studentProduct)
      .map((node) => node.studentProduct!.objectiveId);

    expect(returnedActive.studentProduct?.objectiveId).toBe(sharedTarget.contract.id);
    expect(completedDetourProducts).toEqual([prerequisite.id]);
    expect(returnedProjection.nodes.find((node) => node.hook)?.hook?.objectiveId).toBe(sharedTarget.contract.id);
    expect(returnedProjection.objectiveContext.objectiveId).toBe(sharedTarget.contract.id);
  });

  it("starts delayed review with uncued retrieval and omits prior instructional content", () => {
    const recovery = instructionRecovery();
    recovery.coachExchanges = [coachExchange(1)];
    recovery.phase = "assessment";
    recovery.assessment = {
      id: assessmentId,
      studyId,
      studyVersion: 12,
      objectiveId: null,
      instructionPlanId: null,
      reviewNumber: 1,
      delayedRetrievalStage: "awaiting_confidence",
      confidenceJudgment: null,
      status: "active",
      selectedView: "guided",
      roundNumber: 2,
      minimumItems: 3,
      maximumItems: 6,
      itemsAnsweredThisRound: 0,
      currentItemId: itemId,
      items: [{
        id: itemId,
        sequence: 1,
        roundNumber: 2,
        objectiveId: null,
        facetIds: [],
        taskModel: "transfer",
        contextFamily: "delayed-linear-balance",
        prompt: "Without notes, explain why the same change must be made to both sides.",
        responseFormat: "plain_text",
        options: [],
        inputLabel: "Retrieved explanation",
        inputHelp: "Use your own words.",
        representation: "Fresh balance context",
        accessibleAlternative: "A balance remains level when equal changes are made on both sides.",
        status: "ready",
        assistanceLevel: "independent",
        hintAvailable: false,
        revealedHint: null,
        attemptCount: 0,
        eligibleForIndependentEvidence: true
      }],
      feedback: [],
      remediationCycleCount: 0,
      remediation: null,
      decision: {
        evidenceState: "demonstrated_now",
        statusLabel: "Demonstrated now",
        supportedFacets: [],
        unresolvedFacets: [],
        assistanceHistory: [],
        evidenceProvenance: [],
        delayedReviewScheduled: true,
        explanation: "A delayed independent check is due."
      },
      learnerStatusClaim: null,
      retentionOutcome: null,
      updatedAt: "2026-07-14T12:00:00.000Z"
    };

    const projection = deriveFlowProjection(recovery, createDefaultPresentationPreference("flow"));
    const serialized = JSON.stringify(projection);
    expect(projection.nodes.map((node) => node.kind)).toEqual(["trailhead", "retrieval"]);
    expect(projection.nodes.at(-1)).toMatchObject({ phase: "delayed_retrieval", learningFunction: "retrieval", status: "active" });
    expect(projection.sourceContext).toEqual({ visibility: "withheld_for_retrieval" });
    expect(projection.objectiveContext).toMatchObject({ learnerGoal: null, targetCapability: null, supportedFacetIds: [], unresolvedFacetIds: [] });
    expect(serialized).not.toContain("ACTIVE_INSTRUCTION");
    expect(serialized).not.toContain("FUTURE_TASK_SECRET");
    expect(serialized).not.toContain("Solve 3x + 2 = 20.");
    expect(serialized).not.toContain("I want to justify equivalent operations.");
    expect(projection.nodes.some((node) => node.kind === "instruction" || node.kind === "practice")).toBe(false);
    expect(projection.coachChildren).toEqual([]);
  });

  it("projects only the newest exchange as a derived support child outside the canonical spine", () => {
    const recovery = instructionRecovery();
    recovery.coachExchanges = [coachExchange(1), coachExchange(2)];
    const projection = deriveFlowProjection(recovery, createDefaultPresentationPreference("flow"));
    expect(projection.coachChildren).toHaveLength(1);
    expect(projection.coachChildren[0]).toMatchObject({ ownerNodeId: `instruction:${activeStepId}`, olderExchangeCount: 1, canonical: false, persistedLayout: false, exchange: { exchangeVersion: 2, evidenceEligible: false } });
    expect(projection.nodes.some((node) => node.id.startsWith("coach:"))).toBe(false);
    expect(projection.edges).toContainEqual(expect.objectContaining({ from: `instruction:${activeStepId}`, to: projection.coachChildren[0]!.id, relationship: "supports" }));
  });

  it("publishes only an opaque confirmed-crop rendition reference for screenshot sources", () => {
    const recovery = instructionRecovery();
    recovery.sourceRevision = {
      ...recovery.sourceRevision!,
      sourceKind: "screenshot",
      sourceText: null,
      attachment: { id: "00000000-0000-4000-8000-000000000120", mediaKind: "question_screenshot", state: "staged", width: 1200, height: 800 },
      crop: { top: 10, right: 10, bottom: 10, left: 10 }
    };
    const rendition = {
      ref: `/api/studies/${studyId}/sources/${sourceId}/rendition`,
      width: 960,
      height: 640
    };
    const projection = deriveFlowProjection(recovery, createDefaultPresentationPreference("flow"), rendition);
    expect(projection.sourceContext).toMatchObject({ visibility: "visible", screenshotRendition: rendition });
    expect(JSON.stringify(projection)).not.toMatch(/localPath|sha256|providerFileId|uncropped|00000000-0000-4000-8000-000000000120/);
  });

  it("keeps the trailhead complete when a downstream canonical plan exists without a diagnostic DTO", () => {
    const recovery = instructionRecovery();
    recovery.diagnostic = null;
    const projection = deriveFlowProjection(recovery, createDefaultPresentationPreference("flow"));
    expect(projection.nodes[0]).toMatchObject({ kind: "trailhead", status: "complete" });
    expect(projection.nodes.find((node) => node.id === `instruction:${activeStepId}`)).toMatchObject({ status: "active" });
  });
});

function instructionRecovery(): PublicStudyRecovery {
  return {
    studyId,
    studyVersion: 11,
    phase: "instruction",
    presentationPreference: createDefaultPresentationPreference("flow"),
    presentationRevision: 1,
    coachExchanges: [],
    sourceRevision: {
      id: sourceId,
      revisionNumber: 1,
      sourceKind: "text",
      sourceText: "Solve 3x + 2 = 20.",
      attachment: null,
      sourceAttempt: null,
      crop: null,
      analysisStatus: "ready",
      analysis: null,
      analysisError: null,
      selectedQuestion: "Solve 3x + 2 = 20.",
      learnerGoal: "I want to justify equivalent operations.",
      confirmedAt: "2026-07-14T10:00:00.000Z",
      createdAt: "2026-07-14T09:55:00.000Z"
    },
    diagnostic: {
      id: diagnosticId,
      status: "routed",
      route: "target_instruction",
      certainty: "moderate",
      probesUsed: 1,
      maximumProbes: 3,
      currentProbe: null,
      contentOrigin: "fixture",
      whyThisPath: "The response shows the target relationship but not yet a complete justification.",
      evidenceRemaining: ["Explain why equivalent operations preserve equality."],
      learnerStatusClaim: null
    },
    instructionPlan: {
      id: planId,
      studyId,
      studyVersion: 11,
      objectiveId,
      route: "quantitative_procedural",
      routeBasis: "Use explicit modeling before fresh transfer.",
      title: "Equivalent relationships field route",
      status: "active",
      currentStepId: activeStepId,
      steps: [{
        id: activeStepId,
        sequence: 1,
        kind: "concept_model",
        title: "Model equivalent operations",
        purpose: "Connect a balance representation to equation transformations.",
        whyNext: "The model supports the first guided application.",
        status: "ready",
        content: [{ kind: "paragraph", text: "ACTIVE_INSTRUCTION: equal changes preserve equality." }],
        task: null,
        assistanceLevel: "independent",
        availableSupport: [],
        attemptCount: 0,
        eligibleForIndependentEvidence: false,
        lastFeedback: null,
        differentExamples: []
      }, {
        id: futureStepId,
        sequence: 2,
        kind: "transfer_destination",
        title: "Apply in a fresh context",
        purpose: "Transfer the model without a worked step.",
        whyNext: "Fresh transfer checks whether the model can be selected independently.",
        status: "locked",
        content: [{ kind: "paragraph", text: "FUTURE_TASK_SECRET" }],
        task: {
          prompt: "FUTURE_TASK_SECRET",
          inputMode: "plain_text",
          taskModel: "transfer",
          sourceQuestion: false,
          solutionAvailable: false,
          solutionRevealed: false
        },
        assistanceLevel: "independent",
        availableSupport: [],
        attemptCount: 0,
        eligibleForIndependentEvidence: true,
        lastFeedback: null,
        differentExamples: []
      }],
      selectedView: "guided",
      sourceSolutionBoundary: { attempted: false, explicitlyRequested: false, subsequentWorkIndependent: true },
      learnerStatusClaim: null,
      updatedAt: "2026-07-14T11:00:00.000Z"
    },
    assessment: null,
    objectives: [{
      contract: {
        id: objectiveId,
        studentFriendlyGoal: "Learner can justify equivalent operations in linear equations.",
        discipline: "mathematics",
        courseLevel: "high school",
        knowledgeType: "quantitative_procedural",
        sourceQuestionAlignment: "Solve and justify the equation.",
        role: "target",
        requiredStatus: "required",
        prerequisites: [],
        requiredEvidenceFacets: [{ id: "equivalence", claim: "Explain equivalent operations.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
        acceptableTaskModels: ["transfer"],
        constructRelevantScoringCriteria: [{ id: "reason", learnerFacingDescription: "Justify the invariant.", facetIds: ["equivalence"] }],
        boundaryCases: [],
        commonErrorHypotheses: [],
        confidenceBasis: "Confirmed target.",
        learnerConfirmedAt: "2026-07-14T10:00:00.000Z"
      },
      evidenceState: "learning",
      retentionStage: "not_scheduled",
      supportedFacetIds: [],
      unresolvedFacetIds: ["equivalence"]
    }],
    dueReview: null,
    recovery: {
      sourceRevisionCount: 1,
      episodeCount: 1,
      attemptCount: 0,
      evidenceCount: 0,
      jobStatuses: [],
      jobs: [],
      generatedArtifactCount: 0,
      layoutPreferences: null,
      unknownProviderOutcomeRequiresAction: false
    }
  };
}

function coachExchange(exchangeVersion: number): PublicStudyRecovery["coachExchanges"][number] {
  const id = exchangeVersion === 1 ? "00000000-0000-4000-8000-000000000131" : "00000000-0000-4000-8000-000000000132";
  return {
    schemaVersion: "coach-exchange.v1",
    id,
    exchangeVersion,
    studyId,
    objectiveId,
    owner: { visibleNodeId: `instruction:${activeStepId}`, canonicalEntityId: activeStepId, kind: "instruction_step", taskId: activeStepId, taskVersion: 1 },
    sourceStudyVersion: 10 + exchangeVersion,
    providerJobId: exchangeVersion === 1 ? "00000000-0000-4000-8000-000000000133" : "00000000-0000-4000-8000-000000000134",
    learnerQuestion: "Why is this transformation valid?",
    focusedAnswer: "Apply the same reversible operation to the complete relation.",
    assistanceLevel: "strategy_hint",
    exposure: { strategyExposed: true, workedStepExposed: false, solutionExposed: false },
    suggestedNextAction: "fresh_task",
    evidenceEligible: false,
    createdAt: `2026-07-15T12:00:0${exchangeVersion}.000Z`
  };
}

function prerequisiteObjective(sharedTarget: ObjectiveContract): ObjectiveContract {
  return {
    ...structuredClone(sharedTarget),
    id: prerequisiteId,
    studentFriendlyGoal: "Learner can identify variables and controls in a bounded comparison.",
    knowledgeType: "data_inquiry",
    sourceQuestionAlignment: "Identify the variables needed before evaluating the target relationship.",
    role: "prerequisite_candidate",
    requiredStatus: "required",
    prerequisites: [],
    requiredEvidenceFacets: [{ id: "variables", claim: "Identify variables and controls.", minimumIndependentTasks: 2, requiresTransfer: true, requiresReasoning: true }],
    acceptableTaskModels: ["investigation", "constructed_response"],
    constructRelevantScoringCriteria: [{ id: "variables", learnerFacingDescription: "Names the changed, measured, and controlled variables.", facetIds: ["variables"] }],
    confidenceBasis: "Blocking evidence established this prerequisite."
  };
}

function reviewedHookFor(study: string, objective: ObjectiveContract) {
  return deriveReviewedLocalHookFixture(study, objective, {
    schemaVersion: "reviewed-media.v1",
    identity: { provider: "trusted_local", assetKey: `flow-hook-${objective.knowledgeType}-v1` },
    reviewStatus: "reviewed",
    reviewedAt: "2026-07-15T01:52:24.000Z",
    captionStatus: "not_applicable",
    semanticAlternative: "Equivalent non-explanatory text.",
    targetExplanationClassification: "non_explanatory",
    hookEligible: true,
    embedEligible: false,
    evidenceEligible: false
  });
}

function targetAssessment(targetObjectiveId: string): NonNullable<PublicStudyRecovery["assessment"]> {
  return {
    id: assessmentId,
    studyId,
    studyVersion: 12,
    objectiveId: targetObjectiveId,
    instructionPlanId: planId,
    reviewNumber: null,
    delayedRetrievalStage: null,
    confidenceJudgment: null,
    status: "active",
    selectedView: "guided",
    roundNumber: 1,
    minimumItems: 3,
    maximumItems: 6,
    itemsAnsweredThisRound: 0,
    currentItemId: itemId,
    items: [{
      id: itemId,
      sequence: 1,
      roundNumber: 1,
      objectiveId: targetObjectiveId,
      facetIds: ["equivalence"],
      taskModel: "transfer",
      contextFamily: "returned-target-balance",
      prompt: "In a fresh equation, explain why matched reversible operations preserve the solution set.",
      responseFormat: "plain_text",
      options: [],
      inputLabel: "Fresh target explanation",
      inputHelp: "Explain the invariant in your own words.",
      representation: "Fresh target transfer",
      accessibleAlternative: "A new equation requires an explanation of equivalent operations.",
      status: "ready",
      assistanceLevel: "independent",
      hintAvailable: true,
      revealedHint: null,
      attemptCount: 0,
      eligibleForIndependentEvidence: true
    }],
    feedback: [],
    remediationCycleCount: 0,
    remediation: null,
    decision: {
      evidenceState: "learning",
      statusLabel: "Evidence still developing",
      supportedFacets: [],
      unresolvedFacets: [{ id: "equivalence", claim: "Explain equivalent operations.", reasons: ["Fresh target evidence is still required."] }],
      assistanceHistory: [],
      evidenceProvenance: [],
      delayedReviewScheduled: false,
      explanation: "The prerequisite detour is complete; return to unresolved target evidence."
    },
    learnerStatusClaim: null,
    retentionOutcome: null,
    updatedAt: "2026-07-16T12:00:00.000Z"
  };
}
