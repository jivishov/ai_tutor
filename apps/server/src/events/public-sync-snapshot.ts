import { publicSyncSnapshotSchema, type PresentationPreferenceEnvelope, type PublicStudyRecovery, type PublicSyncSnapshot } from "@atlas/contracts";
import type { ProviderOperationCoordinator } from "../provider/operation-coordinator.js";

export class PublicSyncSnapshotBuilder {
  constructor(
    private readonly recovery: (studyId: string) => PublicStudyRecovery,
    private readonly presentation: (studyId: string) => PresentationPreferenceEnvelope | null,
    private readonly jobs: Pick<ProviderOperationCoordinator, "listPublicJobs">,
    private readonly latestEventId: (studyId: string) => number
  ) {}

  build(studyId: string): PublicSyncSnapshot {
    const presentation = this.presentation(studyId);
    return publicSyncSnapshotSchema.parse({
      studyId,
      recovery: this.recovery(studyId),
      jobs: this.jobs.listPublicJobs(studyId),
      presentationPreference: presentation?.preference ?? null,
      presentationRevision: presentation?.presentationRevision ?? 0,
      latestEventId: this.latestEventId(studyId)
    });
  }
}
