export function shouldApplyStudySnapshot(
  snapshotStudyVersion: number,
  snapshotPresentationRevision: number,
  currentStudyVersion: number,
  currentPresentationRevision: number
): boolean {
  if (snapshotStudyVersion !== currentStudyVersion) return snapshotStudyVersion > currentStudyVersion;
  return snapshotPresentationRevision >= currentPresentationRevision;
}
