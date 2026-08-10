import { hookSpecSchema, publicReviewedMediaSchema, type HookSpec, type ObjectiveContract, type PublicReviewedMedia } from "@atlas/contracts";

type HookTemplate = Pick<HookSpec, "phenomenon" | "learnerPrompt" | "accessibilityEquivalent" | "expectedStudentAction">;

const localHookTemplates: Record<ObjectiveContract["knowledgeType"], HookTemplate> = {
  quantitative_procedural: {
    phenomenon: "A balanced relationship is shown twice. In the second view, the same change has been made to both linked quantities, but the final value is still covered.",
    learnerPrompt: "Before calculating, predict what must stay true after the matched change. Not sure is a valid starting point.",
    accessibilityEquivalent: "Text alternative: two initially equivalent quantities receive the same change. The outcome is intentionally withheld.",
    expectedStudentAction: "predict"
  },
  conceptual_causal: {
    phenomenon: "Two matched systems begin in the same state. One condition changes in only one system, and the resulting difference is shown without a causal explanation.",
    learnerPrompt: "Notice the changed condition and predict one outcome you would compare. You may answer Not sure.",
    accessibilityEquivalent: "Text alternative: a controlled before-and-after comparison shows one changed condition and an unexplained difference in outcome.",
    expectedStudentAction: "predict"
  },
  data_inquiry: {
    phenomenon: "Two trials use the same setup except for one named variable. A small table shows the raw observations, but no trend line or conclusion is supplied.",
    learnerPrompt: "Identify what you would compare first and estimate the direction of the pattern. Do not explain the mechanism yet.",
    accessibilityEquivalent: "Text alternative: matched trials differ in one variable and provide un-interpreted observations for comparison.",
    expectedStudentAction: "estimate"
  },
  spatial_structural: {
    phenomenon: "The same labeled structure is shown from two orientations. One relationship is preserved while the apparent direction changes.",
    learnerPrompt: "Notice which relationship appears invariant and predict where one labeled part will appear after the turn.",
    accessibilityEquivalent: "Text alternative: two views of one labeled structure preserve adjacency while changing apparent orientation.",
    expectedStudentAction: "notice"
  }
};

export function deriveReviewedLocalHookFixture(studyId: string, objective: ObjectiveContract, rawReview: PublicReviewedMedia): HookSpec {
  const template = localHookTemplates[objective.knowledgeType];
  const review = publicReviewedMediaSchema.parse(rawReview);
  const assetKey = `flow-hook-${objective.knowledgeType}-v1`;
  if (review.identity.provider !== "trusted_local" || review.identity.assetKey !== assetKey || !review.hookEligible || review.targetExplanationClassification !== "non_explanatory") {
    throw new Error("The local Hook is not authorized by the reviewed-media registry.");
  }
  return hookSpecSchema.parse({
    id: deterministicFixtureUuid(`${studyId}:${objective.id}:${objective.knowledgeType}:hook:v1`),
    studyId,
    objectiveId: objective.id,
    artifactVersion: 1,
    ...template,
    learnerPrompt: `${template.learnerPrompt} Keep the confirmed target in view: ${objective.studentFriendlyGoal}`,
    media: {
      kind: "trusted_scenario",
      provenance: "trusted_local",
      localAssetKey: assetKey,
      url: null,
      review,
      containsTargetExplanation: false
    },
    instructionalExposure: "non_explanatory",
    evidenceEligible: false
  });
}

function deterministicFixtureUuid(value: string): string {
  const left = fnv1a64(value, 0xcbf29ce484222325n);
  const right = fnv1a64(value, 0x84222325cbf29ce4n);
  const raw = `${left.toString(16).padStart(16, "0")}${right.toString(16).padStart(16, "0")}`.split("");
  raw[12] = "4";
  raw[16] = ((Number.parseInt(raw[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const hex = raw.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function fnv1a64(value: string, seed: bigint): bigint {
  let hash = seed;
  for (const character of value) {
    hash ^= BigInt(character.codePointAt(0) ?? 0);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash;
}
