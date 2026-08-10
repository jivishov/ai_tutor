import {
  publicFlowProjectionSchema,
  type FlowPhase,
  type LearningFunction,
  type ObjectiveContract,
  type PresentationPreference,
  type HookSpec,
  type PublicAssessmentItem,
  type PublicFlowEdge,
  type PublicFlowNode,
  type PublicInstructionStep,
  type PublicStudyRecovery,
  type SafeFlowPreview,
  type StudentProduct
} from "@atlas/contracts";

export type FlowSourceRenditionDescriptor = {
  ref: string;
  width: number;
  height: number;
};

type FlowObjectiveRecovery = {
  objectives: PublicStudyRecovery["objectives"];
  instructionPlan: Pick<NonNullable<PublicStudyRecovery["instructionPlan"]>, "objectiveId"> | null;
  assessment: Pick<NonNullable<PublicStudyRecovery["assessment"]>, "objectiveId"> | null;
};

export function resolveActiveFlowObjective(
  recovery: FlowObjectiveRecovery
): PublicStudyRecovery["objectives"][number] | null {
  const sharedTarget = recovery.objectives.find((objective) => objective.contract.role === "target") ?? recovery.objectives[0] ?? null;
  const activeObjectiveId = recovery.assessment?.objectiveId ?? recovery.instructionPlan?.objectiveId ?? null;
  if (activeObjectiveId) return recovery.objectives.find((objective) => objective.contract.id === activeObjectiveId) ?? null;
  return sharedTarget;
}

export function deriveFlowProjection(
  recovery: PublicStudyRecovery,
  preference: PresentationPreference,
  screenshotRendition: FlowSourceRenditionDescriptor | null = null,
  reviewedHook: HookSpec | null = null
) {
  const sharedTarget = recovery.objectives.find((objective) => objective.contract.role === "target") ?? recovery.objectives[0];
  const activeObjective = resolveActiveFlowObjective(recovery);
  if (!sharedTarget || !activeObjective || !recovery.sourceRevision?.selectedQuestion || !recovery.sourceRevision.learnerGoal) throw new Error("A confirmed target is required before deriving Flow.");

  const nodes: PublicFlowNode[] = [];
  let safePreview: SafeFlowPreview | null = null;
  const delayedRetrieval = recovery.assessment?.reviewNumber !== null && recovery.assessment !== null;
  const sourceWithheld = delayedRetrieval
    && recovery.assessment !== null
    && !["demonstrated_now", "review_failed"].includes(recovery.assessment.status);
  const sourceNodeEntityId = sourceWithheld ? `review-context:${recovery.assessment!.id}` : recovery.sourceRevision.id;
  const sourceNode = node({
    id: sourceWithheld ? "trailhead:withheld" : `trailhead:${recovery.sourceRevision.id}`,
    canonicalEntityId: sourceNodeEntityId,
    kind: "trailhead",
    phase: "trailhead",
    learningFunction: "engagement",
    status: delayedRetrieval || recovery.diagnostic || recovery.instructionPlan || recovery.assessment ? "complete" : "active",
    title: sourceWithheld ? "Source context withheld" : "Confirmed learning target",
    purpose: sourceWithheld ? "Retrieve before the original question, goal, target, notes, media, examples, answers, or hints return." : "Keep the source question, learner goal, and evidence claim distinct.",
    sequence: 0
  });
  nodes.push(sourceNode);

  if (delayedRetrieval && recovery.assessment) {
    const reviewItems = recovery.assessment.items.filter((item) => item.roundNumber === recovery.assessment?.roundNumber);
    const current = reviewItems.find((item) => item.id === recovery.assessment?.currentItemId) ?? null;
    for (const item of reviewItems.filter((candidate) => candidate.status === "complete")) {
      nodes.push(assessmentNode(item, recovery.assessment.objectiveId, "complete", true, true));
    }
    if (current) {
      nodes.push(assessmentNode(current, recovery.assessment.objectiveId ?? sharedTarget.contract.id, "active", true, sourceWithheld));
      safePreview = {
        id: `review:${recovery.assessment.id}:transfer-preview`,
        phase: "delayed_retrieval",
        learningFunction: "retrieval",
        title: "Fresh transfer after feedback",
        purpose: "Check whether the retrieved idea carries into a new surface context."
      };
    } else {
      nodes.push(node({
        id: `review:${recovery.assessment.id}:decision`,
        canonicalEntityId: recovery.assessment.id,
        kind: "reflection",
        phase: "consolidate",
        learningFunction: "reflection",
        status: "active",
        title: recovery.assessment.status === "review_failed" ? "Needs revisit" : "Delayed evidence decision",
        purpose: "Keep earlier evidence while updating only the affected objective.",
        sequence: reviewItems.length + 1
      }));
    }
  } else {
    const applicableHook = activeObjective.contract.id === sharedTarget.contract.id
      && reviewedHook?.objectiveId === activeObjective.contract.id
      ? reviewedHook
      : null;
    appendCurrentJourney(recovery, activeObjective.contract, nodes, (preview) => { safePreview = preview; }, applicableHook);
  }

  const active = nodes.find((candidate) => candidate.status === "active");
  if (!active) throw new Error("The canonical state did not identify an active Flow node.");
  const edges: PublicFlowEdge[] = nodes.slice(1).map((current, index) => ({
    id: `flow:${nodes[index]!.id}:${current.id}`,
    from: nodes[index]!.id,
    to: current.id,
    relationship: "continues" as const
  }));
  const ownedExchanges = sourceWithheld ? [] : recovery.coachExchanges
    .filter((exchange) => exchange.owner.visibleNodeId === active.id && exchange.owner.canonicalEntityId === active.canonicalEntityId)
    .sort((left, right) => left.exchangeVersion - right.exchangeVersion);
  const newestExchange = ownedExchanges.at(-1) ?? null;
  const coachChildren = newestExchange ? [{
    id: `coach:${newestExchange.id}`,
    ownerNodeId: active.id,
    exchange: newestExchange,
    olderExchangeCount: Math.max(0, ownedExchanges.length - 1),
    canonical: false as const,
    persistedLayout: false as const
  }] : [];
  if (newestExchange) edges.push({ id: `flow:${active.id}:coach:${newestExchange.id}`, from: active.id, to: `coach:${newestExchange.id}`, relationship: "supports" as const });

  return publicFlowProjectionSchema.parse({
    studyId: recovery.studyId,
    studyVersion: recovery.studyVersion,
    presentationRoute: preference.selectedRoute,
    canonicalEpisodePhase: episodePhase(recovery),
    sourceContext: sourceWithheld ? {
      visibility: "withheld_for_retrieval"
    } : {
      visibility: "visible",
      confirmedQuestion: recovery.sourceRevision.selectedQuestion,
      learnerGoal: recovery.sourceRevision.learnerGoal,
      screenshotRendition: recovery.sourceRevision.sourceKind === "screenshot" ? screenshotRendition : null
    },
    objectiveContext: {
      learnerGoal: sourceWithheld ? null : recovery.sourceRevision.learnerGoal,
      targetCapability: sourceWithheld ? null : sharedTarget.contract.studentFriendlyGoal,
      objectiveId: sourceWithheld ? null : sharedTarget.contract.id,
      supportedFacetIds: sourceWithheld ? [] : sharedTarget.supportedFacetIds,
      unresolvedFacetIds: sourceWithheld ? [] : sharedTarget.unresolvedFacetIds
    },
    routeRationale: sourceWithheld
      ? "The original route context is temporarily withheld until this uncued retrieval attempt is complete."
      : recovery.instructionPlan?.routeBasis ?? recovery.diagnostic?.whyThisPath ?? "The confirmed target remains the shared destination in every presentation route.",
    nodes,
    coachChildren,
    edges,
    activeNodeId: active.id,
    safePreview
  });
}

function appendCurrentJourney(
  recovery: PublicStudyRecovery,
  objective: ObjectiveContract,
  nodes: PublicFlowNode[],
  setPreview: (preview: SafeFlowPreview | null) => void,
  reviewedHook: HookSpec | null
): void {
  const activeObjectiveId = objective.id;
  const diagnostic = recovery.diagnostic;
  const plan = recovery.instructionPlan;
  const assessment = recovery.assessment;
  const planObjectiveId = plan?.objectiveId ?? activeObjectiveId;
  const assessmentObjectiveId = assessment?.objectiveId ?? activeObjectiveId;

  if (diagnostic) {
    nodes.push(node({
      id: `elicitation:${diagnostic.id}`,
      canonicalEntityId: diagnostic.id,
      kind: "elicitation",
      phase: "engage_elicit",
      learningFunction: "diagnostic",
      status: plan || assessment ? "complete" : "active",
      title: diagnostic.status === "awaiting_response" ? "Find the useful starting point" : "Starting point identified",
      purpose: diagnostic.whyThisPath,
      sequence: 1,
      hook: diagnostic.route === "transfer_challenge" ? null : reviewedHook
    }));
    if (!plan && !assessment) {
      setPreview({
        id: `diagnostic:${diagnostic.id}:next`,
        phase: "explain_model",
        learningFunction: "instruction",
        title: "Turn the picture into a rule",
        purpose: "Use what you notice to understand the main idea."
      });
      return;
    }
  }

  if (plan) {
    const completed = plan.steps.filter((step) => step.status === "complete");
    for (const step of completed) nodes.push(instructionNode(step, planObjectiveId, "complete"));
    const current = plan.steps.find((step) => step.id === plan.currentStepId) ?? null;
    if (current && !assessment) {
      nodes.push(instructionNode(current, planObjectiveId, "active"));
      const next = plan.steps.find((step) => step.status === "locked" && step.sequence > current.sequence) ?? null;
      setPreview(next ? previewFromStep(next) : {
        id: `plan:${plan.id}:checkpoint-preview`,
        phase: "independent_demonstration",
        learningFunction: "independent_evidence",
        title: "Show it in a fresh context",
        purpose: "Move from supported practice to sequential independent evidence."
      });
      return;
    }
    if (!assessment) {
      nodes.push(node({
        id: `plan:${plan.id}:complete`,
        canonicalEntityId: plan.id,
        kind: "reflection",
        phase: "consolidate",
        learningFunction: "reflection",
        status: "active",
        title: "Instructional route complete",
        purpose: "Open a fresh evidence checkpoint without turning practice into a status claim.",
        sequence: completed.length + 2
      }));
      setPreview({
        id: `plan:${plan.id}:evidence-preview`,
        phase: "independent_demonstration",
        learningFunction: "independent_evidence",
        title: "Begin independent demonstration",
        purpose: "Generate one fresh task from an unresolved evidence facet."
      });
      return;
    }
  }

  if (assessment) {
    const currentRound = assessment.items.filter((item) => item.roundNumber === assessment.roundNumber);
    for (const item of currentRound.filter((candidate) => candidate.status === "complete")) {
      nodes.push(assessmentNode(item, assessment.objectiveId, "complete", false));
    }
    const current = currentRound.find((item) => item.id === assessment.currentItemId) ?? null;
    if (current) {
      nodes.push(assessmentNode(current, assessment.objectiveId, "active", false));
      setPreview({
        id: `assessment:${assessment.id}:next`,
        phase: "independent_demonstration",
        learningFunction: "independent_evidence",
        title: "Resolve the next evidence facet",
        purpose: "Reveal another fresh task only after the current response is evaluated."
      });
      return;
    }
    if (assessment.remediation?.status === "ready") {
      nodes.push(node({
        id: `remediation:${assessment.remediation.id}`,
        canonicalEntityId: assessment.remediation.id,
        kind: "practice",
        phase: "guided_application",
        learningFunction: "guided_practice",
        status: "active",
        title: assessment.remediation.representation,
        purpose: assessment.remediation.rationale,
        sequence: nodes.length,
        studentProduct: {
          id: `remediation-product:${assessment.remediation.id}`,
          objectiveId: assessmentObjectiveId,
          kind: "explanation",
          prompt: assessment.remediation.freshTaskPrompt,
          responseFormat: "plain_text",
          requiredElements: assessment.remediation.unresolvedFacetIds,
          evidenceRole: "practice"
        }
      }));
      return;
    }
    nodes.push(node({
      id: `assessment:${assessment.id}:decision`,
      canonicalEntityId: assessment.id,
      kind: "reflection",
      phase: "consolidate",
      learningFunction: "reflection",
      status: "active",
      title: assessment.decision.statusLabel,
      purpose: assessment.decision.explanation,
      sequence: nodes.length
    }));
  }
}

function instructionNode(step: PublicInstructionStep, objectiveId: string, status: "complete" | "active"): PublicFlowNode {
  const semantics = instructionSemantics(step);
  return node({
    id: `instruction:${step.id}`,
    canonicalEntityId: step.id,
    kind: semantics.kind,
    phase: semantics.phase,
    learningFunction: semantics.learningFunction,
    status,
    title: step.title,
    purpose: step.purpose,
    sequence: step.sequence + 1,
    content: step.content,
    studentProduct: step.task ? {
      id: `instruction-product:${step.id}`,
      objectiveId,
      kind: productKind(step.kind, step.task.taskModel),
      prompt: step.task.prompt,
      responseFormat: step.task.inputMode === "math_text" ? "math_text" : "plain_text",
      requiredElements: [],
      evidenceRole: step.eligibleForIndependentEvidence ? "independent_candidate" : "practice"
    } : null,
    assistanceLevel: step.task ? step.assistanceLevel : null
  });
}

function assessmentNode(item: PublicAssessmentItem, objectiveId: string | null, status: "complete" | "active", retrieval: boolean, redactIdentifiers = false): PublicFlowNode {
  return node({
    id: `${retrieval ? "retrieval" : "checkpoint"}:${item.id}`,
    canonicalEntityId: item.id,
    kind: retrieval ? "retrieval" : "checkpoint",
    phase: retrieval ? "delayed_retrieval" : "independent_demonstration",
    learningFunction: retrieval ? "retrieval" : "independent_evidence",
    status,
    title: item.representation,
    purpose: retrieval ? "Retrieve before seeing prior notes, media, worked examples, answers, or hints." : "Produce fresh evidence for one unresolved facet.",
    sequence: item.sequence,
    studentProduct: {
      id: `assessment-product:${item.id}`,
      objectiveId: redactIdentifiers ? null : objectiveId,
      kind: productKind("assessment", item.taskModel),
      prompt: item.prompt,
      responseFormat: item.responseFormat,
      requiredElements: redactIdentifiers ? [] : item.facetIds,
      evidenceRole: retrieval ? "retrieval_candidate" : "independent_candidate"
    },
    assistanceLevel: item.assistanceLevel
  });
}

function previewFromStep(step: PublicInstructionStep): SafeFlowPreview {
  const semantics = instructionSemantics(step);
  return {
    id: `instruction:${step.id}`,
    phase: semantics.phase,
    learningFunction: semantics.learningFunction,
    title: step.title,
    purpose: step.purpose
  };
}

function instructionSemantics(step: Pick<PublicInstructionStep, "kind">): { phase: FlowPhase; learningFunction: LearningFunction; kind: PublicFlowNode["kind"] } {
  if (step.kind === "prediction") return { phase: "engage_elicit", learningFunction: "diagnostic", kind: "elicitation" };
  if (["orientation", "concept_model", "worked_example"].includes(step.kind)) return { phase: "explain_model", learningFunction: "instruction", kind: "instruction" };
  if (["independent_practice", "transfer_destination"].includes(step.kind)) return { phase: "independent_demonstration", learningFunction: "independent_evidence", kind: "checkpoint" };
  if (["self_explanation", "error_hypothesis_check"].includes(step.kind)) return { phase: "consolidate", learningFunction: "reflection", kind: "reflection" };
  return { phase: "guided_application", learningFunction: "guided_practice", kind: "practice" };
}

function productKind(stepKind: string, taskModel: string): StudentProduct["kind"] {
  if (stepKind === "prediction") return "prediction";
  if (stepKind === "claim_evidence_reasoning" || taskModel === "investigation") return "claim_evidence_reasoning";
  if (stepKind === "annotated_representation") return "annotated_model";
  if (taskModel === "closed_response" || taskModel === "worked_completion") return "calculation";
  if (taskModel === "discrimination") return "comparison";
  return "explanation";
}

function node(input: Omit<PublicFlowNode, "hook" | "content" | "studentProduct" | "assistanceLevel"> & Partial<Pick<PublicFlowNode, "hook" | "content" | "studentProduct" | "assistanceLevel">>): PublicFlowNode {
  return {
    ...input,
    hook: input.hook ?? null,
    content: input.content ?? [],
    studentProduct: input.studentProduct ?? null,
    assistanceLevel: input.assistanceLevel ?? null
  };
}

function episodePhase(recovery: PublicStudyRecovery): "drafting" | "diagnosing" | "teaching" | "checking" | "remediating" | "complete" | "paused" {
  if (recovery.assessment) {
    if (recovery.assessment.status === "remediating") return "remediating";
    if (["demonstrated_now", "review_failed"].includes(recovery.assessment.status)) return "complete";
    if (["paused", "enough_for_now", "human_help", "prerequisite_reset"].includes(recovery.assessment.status)) return "paused";
    return "checking";
  }
  if (recovery.instructionPlan) return recovery.instructionPlan.status === "active" ? "teaching" : recovery.instructionPlan.status === "complete" ? "checking" : "paused";
  if (recovery.diagnostic) return "diagnosing";
  return "drafting";
}
