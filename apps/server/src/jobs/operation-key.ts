import { createHash } from "node:crypto";

export function semanticOperationKey(parts: {
  studyId: string;
  revision: number;
  operationKind: string;
  modelConfigurationRevision: string;
  inputIdentity: string;
}): string {
  const canonical = [parts.studyId, parts.revision, parts.operationKind, parts.modelConfigurationRevision, parts.inputIdentity].join("\u001f");
  return createHash("sha256").update(canonical).digest("hex");
}
