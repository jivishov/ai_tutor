import { z } from "zod";
import { instructionRouteSchema, instructionStepKindSchema, objectiveContractSchema } from "@atlas/contracts";

export const simulationGenerationOperationInputSchema = z.object({
  studyId: z.string().uuid(),
  planId: z.string().uuid(),
  ownerStepId: z.string().uuid(),
  objective: objectiveContractSchema,
  route: instructionRouteSchema,
  stepKind: instructionStepKindSchema,
  visibleStepTitle: z.string().min(1).max(160),
  visibleStepPurpose: z.string().min(1).max(500),
  visibleTaskPrompt: z.string().min(1).max(8_000)
}).strict();

export type SimulationGenerationOperationInput = z.infer<typeof simulationGenerationOperationInputSchema>;
