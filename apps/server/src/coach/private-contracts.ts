import { z } from "zod";
import { assistanceLevelSchema, coachExposureSchema, coachOwnerSchema } from "@atlas/contracts";

export const privateCoachContextSchema = z.object({
  objective: z.object({
    id: z.string().uuid(),
    learnerFacingGoal: z.string().min(1).max(2_000),
    discipline: z.enum(["mathematics", "physics", "chemistry", "biology"]),
    courseLevel: z.string().min(1).max(200),
    knowledgeType: z.enum(["quantitative_procedural", "conceptual_causal", "data_inquiry", "spatial_structural"])
  }).strict(),
  node: z.object({
    owner: coachOwnerSchema,
    title: z.string().min(1).max(300),
    purpose: z.string().min(1).max(2_000),
    alreadyVisibleContent: z.array(z.string().min(1).max(8_000)).max(20),
    currentSubmittedResponse: z.string().max(20_000).nullable()
  }).strict(),
  learnerQuestion: z.string().min(1).max(5_000),
  assistanceHistory: z.object({
    maximumLevel: assistanceLevelSchema,
    exposure: coachExposureSchema
  }).strict()
}).strict();

export const coachProviderOutputSchema = z.object({
  focusedAnswer: z.string().min(1).max(8_000),
  assistanceLevel: assistanceLevelSchema,
  exposure: coachExposureSchema,
  suggestedNextAction: z.enum(["revise", "continue", "request_less_support", "request_more_support", "fresh_task"])
}).strict().superRefine((output, context) => {
  const required = output.assistanceLevel === "solution_exposed"
    ? "solutionExposed"
    : output.assistanceLevel === "worked_step"
      ? "workedStepExposed"
      : output.assistanceLevel === "strategy_hint"
        ? "strategyExposed"
        : null;
  if (required && !output.exposure[required]) context.addIssue({ code: "custom", path: ["exposure", required], message: "Assistance classifications require matching exposure provenance" });
  if (output.exposure.solutionExposed && output.assistanceLevel !== "solution_exposed") context.addIssue({ code: "custom", path: ["assistanceLevel"], message: "Solution exposure requires solution-exposed assistance" });
  if (output.exposure.workedStepExposed && !["worked_step", "solution_exposed"].includes(output.assistanceLevel)) context.addIssue({ code: "custom", path: ["assistanceLevel"], message: "Worked-step exposure requires worked-step assistance" });
  if (output.exposure.strategyExposed && !["strategy_hint", "worked_step", "solution_exposed"].includes(output.assistanceLevel)) context.addIssue({ code: "custom", path: ["assistanceLevel"], message: "Strategy exposure requires strategy assistance" });
  if ((output.exposure.workedStepExposed || output.exposure.solutionExposed) && output.suggestedNextAction !== "fresh_task") context.addIssue({ code: "custom", path: ["suggestedNextAction"], message: "Worked-step or solution exposure requires a fresh task" });
});

export type PrivateCoachContext = z.infer<typeof privateCoachContextSchema>;
export type CoachProviderOutput = z.infer<typeof coachProviderOutputSchema>;
