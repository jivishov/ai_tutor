import { z } from "zod";
import { presentationPreferenceSchema } from "./flow.js";

const commandBase = z.object({
  commandId: z.string().uuid(),
  studyId: z.string().uuid(),
  expectedStudyVersion: z.number().int().nonnegative()
}).strict();

const cropRegion = z.object({ top: z.number().int().min(0).max(45), right: z.number().int().min(0).max(45), bottom: z.number().int().min(0).max(45), left: z.number().int().min(0).max(45) }).strict();

export const studyCommandSchema = z.discriminatedUnion("kind", [
  commandBase.extend({ kind: z.literal("submit_source"), payload: z.object({ sourceKind: z.enum(["text", "screenshot"]), text: z.string().max(20_000).nullable(), attachmentRef: z.string().uuid().nullable(), sourceAttempt: z.string().max(10_000).nullable(), crop: cropRegion.nullable() }).strict() }),
  commandBase.extend({ kind: z.literal("confirm_source"), payload: z.object({ sourceRevisionId: z.string().uuid(), confirmedTranscription: z.string().min(1), confirmedQuestion: z.string().min(1), learnerGoal: z.string().min(1), selectedCandidateId: z.string().uuid().nullable(), courseContext: z.string().min(1).nullable() }).strict() }),
  commandBase.extend({ kind: z.literal("generate_diagnostic_probe"), payload: z.object({ diagnosticId: z.string().uuid(), probeId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("answer_diagnostic_probe"), payload: z.object({ diagnosticId: z.string().uuid(), responseKind: z.enum(["response", "not_sure", "skip"]), response: z.string().max(10_000).nullable() }).strict() }),
  commandBase.extend({ kind: z.literal("cancel_analysis"), payload: z.object({ sourceRevisionId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("remove_source"), payload: z.object({ sourceRevisionId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("start_instruction"), payload: z.object({ diagnosticId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("complete_instruction_step"), payload: z.object({ planId: z.string().uuid(), stepId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("submit_instruction_response"), payload: z.object({ planId: z.string().uuid(), stepId: z.string().uuid(), response: z.string().max(20_000) }).strict() }),
  commandBase.extend({ kind: z.literal("adjust_instruction_support"), payload: z.object({ planId: z.string().uuid(), stepId: z.string().uuid(), direction: z.enum(["more", "less"]) }).strict() }),
  commandBase.extend({ kind: z.literal("request_different_example"), payload: z.object({ planId: z.string().uuid(), stepId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("challenge_me"), payload: z.object({ planId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("reveal_source_solution"), payload: z.object({ planId: z.string().uuid(), stepId: z.string().uuid(), explicitlyRequested: z.literal(true) }).strict() }),
  commandBase.extend({ kind: z.literal("enough_for_now"), payload: z.object({ planId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("start_assessment"), payload: z.object({ instructionPlanId: z.string().uuid() }).strict() }),
  commandBase.extend({ kind: z.literal("submit_attempt"), payload: z.object({ taskId: z.string().uuid(), response: z.string().max(20_000) }).strict() }),
  commandBase.extend({ kind: z.literal("request_hint"), payload: z.object({ taskId: z.string().uuid(), requestedLevel: z.enum(["prompt_only", "strategy_hint", "worked_step"]) }).strict() }),
  commandBase.extend({ kind: z.literal("challenge_evaluation"), payload: z.object({ evidenceId: z.string().uuid(), learnerReason: z.string().min(1).max(5_000), resolution: z.enum(["reevaluate", "replace"]) }).strict() }),
  commandBase.extend({ kind: z.literal("submit_remediation_response"), payload: z.object({ assessmentId: z.string().uuid(), remediationId: z.string().uuid(), response: z.string().max(20_000) }).strict() }),
  commandBase.extend({ kind: z.literal("choose_remediation_path"), payload: z.object({ assessmentId: z.string().uuid(), choice: z.enum(["prerequisite_reset", "alternate_representation", "pause", "enough_for_now", "human_help"]) }).strict() }),
  commandBase.extend({ kind: z.literal("pause_study"), payload: z.object({}).strict() }),
  commandBase.extend({ kind: z.literal("resume_study"), payload: z.object({}).strict() }),
  commandBase.extend({ kind: z.literal("start_review"), payload: z.object({ objectiveId: z.string().uuid(), reviewNumber: z.union([z.literal(1), z.literal(2)]) }).strict() }),
  commandBase.extend({ kind: z.literal("record_confidence_judgment"), payload: z.object({ assessmentId: z.string().uuid(), choice: z.enum(["not_confident", "slightly_confident", "fairly_confident", "very_confident"]) }).strict() }),
  commandBase.extend({ kind: z.literal("request_contextual_coaching"), payload: z.object({ exchangeId: z.string().uuid(), objectiveId: z.string().uuid(), ownerEntityId: z.string().min(1), taskId: z.string().uuid().nullable() }).strict() }),
  commandBase.extend({ kind: z.literal("update_layout_preferences"), payload: z.object({ nodePositions: z.record(z.string().min(1), z.object({ x: z.number().finite(), y: z.number().finite() }).strict()), collapsedNodeIds: z.array(z.string().min(1)), selectedView: z.enum(["guided", "atlas", "outline"]), viewport: z.object({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().positive().max(4) }).strict() }).strict() }),
  commandBase.extend({ kind: z.literal("update_presentation_preference"), payload: presentationPreferenceSchema }),
  commandBase.extend({ kind: z.literal("reset_study"), payload: z.object({}).strict() }),
  commandBase.extend({ kind: z.literal("delete_study"), payload: z.object({}).strict() })
]);

export type StudyCommand = z.infer<typeof studyCommandSchema>;
export type StudyCommandKind = StudyCommand["kind"];
