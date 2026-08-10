import { describe, expect, it } from "vitest";
import { issueCitationId, validateSynthesisCitations } from "./citation-policy.js";
import { resourceSynthesisProviderOutputSchema } from "./private-contracts.js";

describe("resource citation policy", () => {
  it("issues stable server-owned opaque citation IDs", () => {
    expect(issueCitationId("exploration-1", "https://example.edu/resource")).toMatch(/^cite_[a-f0-9]{32}$/);
    expect(issueCitationId("exploration-1", "https://example.edu/resource")).toBe(issueCitationId("exploration-1", "https://example.edu/resource"));
  });

  it("rejects invented citations before canonical commit", () => {
    expect(() => validateSynthesisCitations({
      recommendationCitationId: "cite_deadbeefdeadbeefdeadbeefdeadbeef",
      alternativeCitationIds: []
    }, ["cite_1234abcd1234abcd1234abcd1234abcd"])).toThrow(/outside the server allowlist/i);
  });

  it("rejects provider-authored learner-facing claims instead of publishing them as a basis", () => {
    expect(resourceSynthesisProviderOutputSchema.safeParse({
      recommendationCitationId: "cite_1234abcd1234abcd1234abcd1234abcd",
      alternativeCitationIds: [],
      recommendationBasis: "Proven to improve mastery and engagement."
    }).success).toBe(false);
  });
});
