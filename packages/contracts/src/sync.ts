import { z } from "zod";
import { presentationPreferenceSchema } from "./flow.js";
import { publicStudyRecoverySchema } from "./lifecycle.js";
import { publicProviderJobSchema } from "./provider-operations.js";

export const publicSyncSnapshotSchema = z.object({
  studyId: z.string().uuid(),
  recovery: publicStudyRecoverySchema,
  jobs: z.array(publicProviderJobSchema),
  presentationPreference: presentationPreferenceSchema.nullable(),
  presentationRevision: z.number().int().nonnegative(),
  latestEventId: z.number().int().nonnegative()
}).strict();

export type PublicSyncSnapshot = z.infer<typeof publicSyncSnapshotSchema>;
