import { z } from "zod";
import { assistanceLevelSchema } from "./domain.js";

export const coachExposureSchema = z.object({
  strategyExposed: z.boolean(),
  workedStepExposed: z.boolean(),
  solutionExposed: z.boolean()
}).strict().superRefine((exposure, context) => {
  if (exposure.solutionExposed && (!exposure.workedStepExposed || !exposure.strategyExposed)) context.addIssue({ code: "custom", path: ["solutionExposed"], message: "Solution exposure includes worked-step and strategy exposure" });
  if (exposure.workedStepExposed && !exposure.strategyExposed) context.addIssue({ code: "custom", path: ["workedStepExposed"], message: "Worked-step exposure includes strategy exposure" });
});

export const coachOwnerSchema = z.object({
  visibleNodeId: z.string().min(1).max(240),
  canonicalEntityId: z.string().min(1).max(240),
  kind: z.enum(["diagnostic", "instruction_step", "assessment_item", "remediation", "decision"]),
  taskId: z.string().uuid().nullable(),
  taskVersion: z.number().int().positive().nullable()
}).strict().superRefine((owner, context) => {
  if ((owner.taskId === null) !== (owner.taskVersion === null)) {
    context.addIssue({ code: "custom", path: ["taskVersion"], message: "Task identity and version must be supplied together" });
  }
});

export const coachExchangeSchema = z.object({
  schemaVersion: z.literal("coach-exchange.v1"),
  id: z.string().uuid(),
  exchangeVersion: z.number().int().positive(),
  studyId: z.string().uuid(),
  objectiveId: z.string().uuid(),
  owner: coachOwnerSchema,
  sourceStudyVersion: z.number().int().nonnegative(),
  providerJobId: z.string().uuid(),
  learnerQuestion: z.string().min(1).max(5_000),
  focusedAnswer: z.string().min(1).max(8_000),
  assistanceLevel: assistanceLevelSchema,
  exposure: coachExposureSchema,
  suggestedNextAction: z.enum(["revise", "continue", "request_less_support", "request_more_support", "fresh_task"]),
  evidenceEligible: z.literal(false),
  createdAt: z.string().datetime({ offset: true })
}).strict().superRefine((exchange, context) => {
  if (exchange.exposure.solutionExposed && exchange.assistanceLevel !== "solution_exposed") {
    context.addIssue({ code: "custom", path: ["assistanceLevel"], message: "Solution exposure must use the solution-exposed assistance level" });
  }
  if (exchange.exposure.workedStepExposed && !["worked_step", "solution_exposed"].includes(exchange.assistanceLevel)) {
    context.addIssue({ code: "custom", path: ["assistanceLevel"], message: "Worked-step exposure must be represented in assistance provenance" });
  }
  if (exchange.exposure.strategyExposed && ["independent", "prompt_only"].includes(exchange.assistanceLevel)) {
    context.addIssue({ code: "custom", path: ["assistanceLevel"], message: "Strategy exposure cannot remain independent or prompt-only" });
  }
});

export const contextualCoachingRequestSchema = z.object({
  commandId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative(),
  objectiveId: z.string().uuid(),
  owner: coachOwnerSchema,
  learnerQuestion: z.string().trim().min(1).max(5_000),
  proConfirmationNonce: z.string().uuid().nullable().optional()
}).strict();

export const contextualCoachingResponseSchema = z.object({
  studyVersion: z.number().int().nonnegative(),
  exchange: coachExchangeSchema
}).strict();

export type CoachExposure = z.infer<typeof coachExposureSchema>;
export type CoachOwner = z.infer<typeof coachOwnerSchema>;
export type CoachExchange = z.infer<typeof coachExchangeSchema>;
export type ContextualCoachingRequest = z.infer<typeof contextualCoachingRequestSchema>;
export type ContextualCoachingResponse = z.infer<typeof contextualCoachingResponseSchema>;
