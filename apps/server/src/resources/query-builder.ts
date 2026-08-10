import { objectiveContractSchema, type ObjectiveContract } from "@atlas/contracts";
import { resourceSearchOperationInputSchema, type ResourceSearchOperationInput } from "./private-contracts.js";

const forbiddenQueryMaterial = [
  /(?:https?:\/\/|data:image\/[^;,\s]+;base64,)/iu,
  /[a-z]:[\\/][^\s)\]}>'"]+/iu,
  /\\\\[^\\/\s]+[\\/][^\s)\]}>'"]+/u,
  /(?:^|[\s([{'"=,:;])\.{1,2}[\\/][^\s)\]}>'"]+/u,
  /(?:^|[\s([{'"=,:;])\/(?:[^/\s)\]}>'"]+\/)+[^/\s)\]}>'"]+/u,
  /@[a-z0-9_.-]+/iu,
  /\b[a-f0-9]{32,}\b/iu,
  /\b(?:file_[a-z0-9_-]{4,}|file-[a-z0-9]{8,}|(?:provider(?:_file)?|attachment|upload|container|handle)_[a-z0-9_-]{4,})\b/iu,
  /\b(?:file|attachment|provider(?:[_ -]?file)?|upload|container|handle|sha-?256|fingerprint|hash)\s*[:=#]\s*[^\s,;)\]}]+/iu,
  /[`]/u
] as const;

const normalizedSearchCharacterSchema = /^[\p{L}\p{M}\p{N}\p{Zs}\p{Sm}\s]$/u;
const normalizedSearchPunctuation = new Set(Array.from("°.,;:!?\"'(){}[]+-–—=%^*|&/_"));

export function buildPrivacySafeResourceSearchInput(input: {
  studyId: string;
  objective: ObjectiveContract;
}): ResourceSearchOperationInput {
  const objective = objectiveContractSchema.parse(input.objective);
  return resourceSearchOperationInputSchema.parse({
    studyId: input.studyId,
    objectiveId: objective.id,
    discipline: objective.discipline,
    courseLevel: normalizeSearchField(objective.courseLevel, 120),
    normalizedTopic: normalizeObjectiveTopic(objective.studentFriendlyGoal),
    confirmedObjective: `Learner can ${normalizeSearchField(objective.studentFriendlyGoal.replace(/^Learner can\s+/iu, ""), 470)}`
  });
}

export function toProviderResourceSearchRequest(input: ResourceSearchOperationInput): Readonly<{
  discipline: ResourceSearchOperationInput["discipline"];
  courseLevel: string;
  normalizedTopic: string;
  confirmedObjective: string;
}> {
  const parsed = resourceSearchOperationInputSchema.parse(input);
  return Object.freeze({
    discipline: parsed.discipline,
    courseLevel: parsed.courseLevel,
    normalizedTopic: parsed.normalizedTopic,
    confirmedObjective: parsed.confirmedObjective
  });
}

export function normalizeSearchField(value: string, maximumLength: number): string {
  const canonical = value.normalize("NFKC");
  if (hasControlCharacter(canonical) || forbiddenQueryMaterial.some((pattern) => pattern.test(canonical))) throw new UnsafeResourceQueryError();
  const normalized = canonical
    .replace(/[`<>]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maximumLength)
    .trim();
  if (!normalized || !hasOnlyNormalizedSearchCharacters(normalized) || forbiddenQueryMaterial.some((pattern) => pattern.test(normalized))) {
    throw new UnsafeResourceQueryError();
  }
  return normalized;
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
}

function hasOnlyNormalizedSearchCharacters(value: string): boolean {
  return Array.from(value).every((character) => (
    normalizedSearchCharacterSchema.test(character) || normalizedSearchPunctuation.has(character)
  ));
}

function normalizeObjectiveTopic(goal: string): string {
  return normalizeSearchField(goal.replace(/^Learner can\s+/iu, ""), 180)
    .replace(/[.!?]+$/u, "")
    .trim();
}

export class UnsafeResourceQueryError extends Error {
  readonly code = "unsafe_resource_query";
  constructor() {
    super("The confirmed objective could not be converted into a privacy-safe resource query.");
    this.name = "UnsafeResourceQueryError";
  }
}
