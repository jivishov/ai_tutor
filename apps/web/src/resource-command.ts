import type { PublicResourceCollection } from "@atlas/contracts";

export type ResourceCommand = {
  commandId: string;
  expectedStudyVersion: number;
  objectiveId: string;
};

/**
 * Rehydrates only the server-issued, privacy-safe operation identity. The
 * source study version is part of that identity and must never be silently
 * replaced with the latest version after a reload.
 */
export function resourceCommandForCollection(
  collection: PublicResourceCollection,
  currentStudyVersion: number,
  issueCommandId: () => string = () => crypto.randomUUID()
): ResourceCommand {
  return {
    commandId: collection.resumeBinding?.commandId ?? issueCommandId(),
    expectedStudyVersion: collection.resumeBinding?.expectedStudyVersion ?? currentStudyVersion,
    objectiveId: collection.objectiveId
  };
}

export function resourceCommandMatchesCollection(
  command: ResourceCommand,
  collection: PublicResourceCollection,
  currentStudyVersion: number
): boolean {
  if (command.objectiveId !== collection.objectiveId) return false;
  if (collection.resumeBinding) {
    return command.commandId === collection.resumeBinding.commandId
      && command.expectedStudyVersion === collection.resumeBinding.expectedStudyVersion;
  }
  return collection.status === "not_requested" && command.expectedStudyVersion === currentStudyVersion;
}
