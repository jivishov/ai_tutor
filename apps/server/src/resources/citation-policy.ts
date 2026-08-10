import { createHash } from "node:crypto";
import { resourceSynthesisProviderOutputSchema, type ResourceSynthesisProviderOutput } from "./private-contracts.js";

export function issueCitationId(explorationId: string, normalizedUrl: string): string {
  const suffix = createHash("sha256").update("atlas-resource-citation:v1:").update(explorationId).update("\0").update(normalizedUrl).digest("hex").slice(0, 32);
  return `cite_${suffix}`;
}

export function validateSynthesisCitations(raw: unknown, allowedCitationIds: readonly string[]): ResourceSynthesisProviderOutput {
  const output = resourceSynthesisProviderOutputSchema.parse(raw);
  const allowlist = new Set(allowedCitationIds);
  const selected = [output.recommendationCitationId, ...output.alternativeCitationIds]
    .filter((id): id is string => id !== null);
  if (selected.some((id) => !allowlist.has(id))) throw new CitationIntegrityError("unknown_citation");
  return output;
}

export class CitationIntegrityError extends Error {
  readonly code = "citation_integrity_failed";
  constructor(readonly reason: "unknown_citation") {
    super("The synthesized resource selection referenced a citation outside the server allowlist.");
    this.name = "CitationIntegrityError";
  }
}
