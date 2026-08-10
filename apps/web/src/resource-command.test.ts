import { describe, expect, it, vi } from "vitest";
import type { PublicResourceCollection } from "@atlas/contracts";
import { resourceCommandForCollection, resourceCommandMatchesCollection } from "./resource-command.js";

const commandId = "00000000-0000-4000-8000-000000000104";
const objectiveId = "00000000-0000-4000-8000-000000000103";

describe("resource command recovery", () => {
  it.each(["awaiting_confirmation", "unknown_outcome"] as const)(
    "rehydrates the exact %s operation identity after reload",
    (status) => {
      const issueCommandId = vi.fn(() => "00000000-0000-4000-8000-000000000999");
      expect(resourceCommandForCollection(collection(status, {
        commandId,
        expectedStudyVersion: 4
      }), 9, issueCommandId)).toEqual({ commandId, expectedStudyVersion: 4, objectiveId });
      expect(issueCommandId).not.toHaveBeenCalled();
    }
  );

  it("issues a fresh identity for terminal state instead of replaying stale work", () => {
    expect(resourceCommandForCollection(
      collection("complete", null),
      9,
      () => "00000000-0000-4000-8000-000000000999"
    )).toEqual({
      commandId: "00000000-0000-4000-8000-000000000999",
      expectedStudyVersion: 9,
      objectiveId
    });
  });

  it("rejects stale, terminal, and cross-objective in-memory commands before a click can reuse them", () => {
    const resumed = collection("awaiting_confirmation", { commandId, expectedStudyVersion: 4 });
    const exact = { commandId, expectedStudyVersion: 4, objectiveId };
    expect(resourceCommandMatchesCollection(exact, resumed, 9)).toBe(true);
    expect(resourceCommandMatchesCollection({ ...exact, expectedStudyVersion: 9 }, resumed, 9)).toBe(false);
    expect(resourceCommandMatchesCollection({ ...exact, objectiveId: "00000000-0000-4000-8000-000000000999" }, resumed, 9)).toBe(false);
    expect(resourceCommandMatchesCollection(exact, collection("complete", null), 4)).toBe(false);
    expect(resourceCommandMatchesCollection(exact, {
      ...collection("not_requested", null),
      collectionId: null
    }, 4)).toBe(true);
  });
});

function collection(
  status: PublicResourceCollection["status"],
  resumeBinding: PublicResourceCollection["resumeBinding"]
): PublicResourceCollection {
  return {
    schemaVersion: "resource-collection.v1",
    collectionId: "00000000-0000-4000-8000-000000000101",
    resumeBinding,
    studyId: "00000000-0000-4000-8000-000000000102",
    objectiveId,
    status,
    unavailableReason: null,
    recommendation: null,
    alternatives: [],
    updatedAt: "2026-07-16T12:00:00.000Z",
    evidenceEligible: false
  };
}
