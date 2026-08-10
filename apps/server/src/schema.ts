import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { foundationProbe } from "./foundation-schema.js";

export { foundationProbe };

export const studies = sqliteTable("studies", {
  id: text("id").primaryKey(),
  version: integer("version").notNull().default(0),
  lifecycle: text("lifecycle").notNull(),
  cleanupTarget: text("cleanup_target"),
  episodePhase: text("episode_phase").notNull(),
  learnerGoal: text("learner_goal"),
  confirmedQuestion: text("confirmed_question"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const attachments = sqliteTable("attachments", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  mediaKind: text("media_kind").notNull(),
  state: text("state").notNull(),
  localPath: text("local_path").notNull(),
  sha256: text("sha256").notNull(),
  detectedMime: text("detected_mime").notNull(),
  byteSize: integer("byte_size").notNull(),
  width: integer("width"),
  height: integer("height"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at")
}, (table) => [index("attachments_study_idx").on(table.studyId)]);

export const sourceRevisions = sqliteTable("source_revisions", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  revisionNumber: integer("revision_number").notNull(),
  sourceKind: text("source_kind").notNull(),
  sourceText: text("source_text"),
  attachmentId: text("attachment_id").references(() => attachments.id, { onDelete: "set null" }),
  transcription: text("transcription"),
  questionCandidatesJson: text("question_candidates_json").notNull(),
  selectedQuestion: text("selected_question"),
  learnerGoal: text("learner_goal"),
  sourceAttempt: text("source_attempt"),
  cropJson: text("crop_json"),
  analysisStatus: text("analysis_status").notNull().default("pending"),
  analysisJson: text("analysis_json"),
  courseContext: text("course_context"),
  supersededAt: text("superseded_at"),
  confirmedAt: text("confirmed_at"),
  createdAt: text("created_at").notNull()
}, (table) => [
  uniqueIndex("source_revisions_study_revision_idx").on(table.studyId, table.revisionNumber),
  index("source_revisions_attachment_idx").on(table.attachmentId)
]);

export const objectives = sqliteTable("objectives", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  sourceRevisionId: text("source_revision_id").notNull().references(() => sourceRevisions.id, { onDelete: "cascade" }),
  contractJson: text("contract_json").notNull(),
  role: text("role").notNull(),
  requiredStatus: text("required_status").notNull(),
  evidenceState: text("evidence_state").notNull(),
  retentionStage: text("retention_stage").notNull(),
  answerKeyJson: text("answer_key_json"),
  privateRubricJson: text("private_rubric_json"),
  supersededAt: text("superseded_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [index("objectives_study_idx").on(table.studyId), index("objectives_current_study_idx").on(table.studyId, table.supersededAt)]);

export const diagnosticSessions = sqliteTable("diagnostic_sessions", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  sourceRevisionId: text("source_revision_id").notNull().references(() => sourceRevisions.id, { onDelete: "cascade" }),
  targetObjectiveId: text("target_objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  unavailableReason: text("unavailable_reason"),
  route: text("route"),
  certainty: text("certainty").notNull(),
  probeCount: integer("probe_count").notNull().default(0),
  maximumProbes: integer("maximum_probes").notNull().default(3),
  whyThisPath: text("why_this_path").notNull(),
  evidenceRemainingJson: text("evidence_remaining_json").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("diagnostic_sessions_source_revision_idx").on(table.sourceRevisionId)]);

export const diagnosticProbes = sqliteTable("diagnostic_probes", {
  id: text("id").primaryKey(),
  diagnosticId: text("diagnostic_id").notNull().references(() => diagnosticSessions.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  prompt: text("prompt").notNull(),
  response: text("response"),
  responseKind: text("response_kind"),
  createdAt: text("created_at").notNull(),
  answeredAt: text("answered_at")
}, (table) => [uniqueIndex("diagnostic_probes_sequence_idx").on(table.diagnosticId, table.sequence)]);

export const episodes = sqliteTable("episodes", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  phase: text("phase").notNull(),
  sequence: integer("sequence").notNull(),
  startedAt: text("started_at").notNull(),
  completedAt: text("completed_at")
}, (table) => [uniqueIndex("episodes_study_sequence_idx").on(table.studyId, table.sequence)]);

export const instructionPlans = sqliteTable("instruction_plans", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  sourceRevisionId: text("source_revision_id").notNull().references(() => sourceRevisions.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  episodeId: text("episode_id").notNull().references(() => episodes.id, { onDelete: "cascade" }),
  route: text("route").notNull(),
  routeBasis: text("route_basis").notNull(),
  title: text("title").notNull(),
  status: text("status").notNull(),
  currentStepId: text("current_step_id"),
  selectedView: text("selected_view").notNull().default("guided"),
  sourceAttempted: integer("source_attempted", { mode: "boolean" }).notNull().default(false),
  sourceSolutionRequested: integer("source_solution_requested", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  supersededAt: text("superseded_at")
}, (table) => [uniqueIndex("instruction_plans_current_objective_idx").on(table.objectiveId, table.supersededAt)]);

export const instructionSteps = sqliteTable("instruction_steps", {
  id: text("id").primaryKey(),
  planId: text("plan_id").notNull().references(() => instructionPlans.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  purpose: text("purpose").notNull(),
  whyNext: text("why_next").notNull(),
  status: text("status").notNull(),
  publicContentJson: text("public_content_json").notNull(),
  taskJson: text("task_json"),
  assistanceLevel: text("assistance_level").notNull().default("independent"),
  maxAssistanceLevel: text("max_assistance_level").notNull().default("independent"),
  attemptCount: integer("attempt_count").notNull().default(0),
  lastFeedback: text("last_feedback"),
  solutionExposed: integer("solution_exposed", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("instruction_steps_plan_sequence_idx").on(table.planId, table.sequence)]);

export const instructionTaskSecrets = sqliteTable("instruction_task_secrets", {
  stepId: text("step_id").primaryKey().references(() => instructionSteps.id, { onDelete: "cascade" }),
  answerKeyJson: text("answer_key_json").notNull(),
  privateRubricJson: text("private_rubric_json").notNull(),
  sourceSolutionText: text("source_solution_text")
});

export const assessmentSessions = sqliteTable("assessment_sessions", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  instructionPlanId: text("instruction_plan_id").notNull().references(() => instructionPlans.id, { onDelete: "cascade" }),
  reviewNumber: integer("review_number"),
  episodeId: text("episode_id").notNull().references(() => episodes.id, { onDelete: "cascade" }),
  blueprintJson: text("blueprint_json").notNull(),
  status: text("status").notNull(),
  currentItemId: text("current_item_id"),
  roundNumber: integer("round_number").notNull().default(1),
  itemsAnsweredThisRound: integer("items_answered_this_round").notNull().default(0),
  remediationCycleCount: integer("remediation_cycle_count").notNull().default(0),
  selectedView: text("selected_view").notNull().default("guided"),
  delayedRetrievalStage: text("delayed_retrieval_stage"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  completedAt: text("completed_at")
}, (table) => [uniqueIndex("assessment_sessions_instruction_idx").on(table.instructionPlanId)]);

export const assessmentItems = sqliteTable("assessment_items", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  roundNumber: integer("round_number").notNull(),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  facetIdsJson: text("facet_ids_json").notNull(),
  taskModel: text("task_model").notNull(),
  contextFamily: text("context_family").notNull(),
  prompt: text("prompt").notNull(),
  responseFormat: text("response_format").notNull(),
  optionsJson: text("options_json").notNull(),
  inputLabel: text("input_label").notNull(),
  inputHelp: text("input_help"),
  representation: text("representation").notNull(),
  accessibleAlternative: text("accessible_alternative").notNull(),
  status: text("status").notNull(),
  assistanceLevel: text("assistance_level").notNull().default("independent"),
  hintRevealed: integer("hint_revealed", { mode: "boolean" }).notNull().default(false),
  coachSolutionExposed: integer("coach_solution_exposed", { mode: "boolean" }).notNull().default(false),
  attemptCount: integer("attempt_count").notNull().default(0),
  demonstratesTransfer: integer("demonstrates_transfer", { mode: "boolean" }).notNull(),
  demandsReasoning: integer("demands_reasoning", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull(),
  answeredAt: text("answered_at")
}, (table) => [
  uniqueIndex("assessment_items_session_sequence_idx").on(table.sessionId, table.sequence),
  index("assessment_items_round_idx").on(table.sessionId, table.roundNumber)
]);

export const assessmentItemSecrets = sqliteTable("assessment_item_secrets", {
  itemId: text("item_id").primaryKey().references(() => assessmentItems.id, { onDelete: "cascade" }),
  answerKeyJson: text("answer_key_json").notNull(),
  solutionText: text("solution_text").notNull(),
  hintText: text("hint_text").notNull(),
  assumptionsJson: text("assumptions_json").notNull(),
  preflightJson: text("preflight_json").notNull()
});

export const assessmentItemPool = sqliteTable("assessment_item_pool", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  roundNumber: integer("round_number").notNull(),
  ordinal: integer("ordinal").notNull(),
  candidateJson: text("candidate_json").notNull(),
  preflightJson: text("preflight_json").notNull(),
  generationSource: text("generation_source").notNull(),
  generationVersion: text("generation_version").notNull(),
  createdAt: text("created_at").notNull(),
  consumedAt: text("consumed_at")
}, (table) => [uniqueIndex("assessment_item_pool_round_ordinal_idx").on(table.sessionId, table.roundNumber, table.ordinal)]);

export const assessmentFeedback = sqliteTable("assessment_feedback", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  itemId: text("item_id").notNull().references(() => assessmentItems.id, { onDelete: "cascade" }),
  evidenceId: text("evidence_id").notNull().references(() => evidenceRecords.id, { onDelete: "cascade" }),
  preserved: text("preserved").notNull(),
  exactMismatch: text("exact_mismatch"),
  smallestUsefulCue: text("smallest_useful_cue").notNull(),
  revisionInvitation: text("revision_invitation").notNull(),
  criterionEvidenceJson: text("criterion_evidence_json").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [uniqueIndex("assessment_feedback_evidence_idx").on(table.evidenceId)]);

export const assessmentChallenges = sqliteTable("assessment_challenges", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  itemId: text("item_id").notNull().references(() => assessmentItems.id, { onDelete: "cascade" }),
  evidenceId: text("evidence_id").notNull().references(() => evidenceRecords.id, { onDelete: "cascade" }),
  learnerReason: text("learner_reason").notNull(),
  requestedResolution: text("requested_resolution").notNull(),
  resolution: text("resolution").notNull(),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at")
}, (table) => [index("assessment_challenges_evidence_idx").on(table.evidenceId)]);

export const remediationPlans = sqliteTable("remediation_plans", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  cycleNumber: integer("cycle_number").notNull(),
  unresolvedFacetIdsJson: text("unresolved_facet_ids_json").notNull(),
  representation: text("representation").notNull(),
  changedFrom: text("changed_from").notNull(),
  rationale: text("rationale").notNull(),
  instruction: text("instruction").notNull(),
  freshTaskPrompt: text("fresh_task_prompt").notNull(),
  responseLabel: text("response_label").notNull(),
  expectedTermsJson: text("expected_terms_json").notNull(),
  status: text("status").notNull(),
  response: text("response"),
  feedback: text("feedback"),
  assistanceLevel: text("assistance_level").notNull().default("independent"),
  solutionExposed: integer("solution_exposed", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("remediation_session_cycle_idx").on(table.sessionId, table.cycleNumber)]);

export const attempts = sqliteTable("attempts", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  episodeId: text("episode_id").notNull().references(() => episodes.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  taskId: text("task_id").notNull(),
  response: text("response").notNull(),
  assistanceLevel: text("assistance_level").notNull(),
  solutionPreviouslyExposed: integer("solution_previously_exposed", { mode: "boolean" }).notNull(),
  submittedAt: text("submitted_at").notNull()
}, (table) => [index("attempts_objective_idx").on(table.objectiveId)]);

export const evidenceRecords = sqliteTable("evidence_records", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  attemptId: text("attempt_id").notNull().references(() => attempts.id, { onDelete: "cascade" }),
  requiredFacet: text("required_facet").notNull(),
  taskModel: text("task_model").notNull(),
  contextFamily: text("context_family").notNull(),
  assistanceLevel: text("assistance_level").notNull(),
  solutionPreviouslyExposed: integer("solution_previously_exposed", { mode: "boolean" }).notNull(),
  scoringMethod: text("scoring_method").notNull(),
  rubricEvidenceJson: text("rubric_evidence_json").notNull(),
  result: text("result").notNull(),
  scoringStatus: text("scoring_status").notNull(),
  evaluatorProvenanceJson: text("evaluator_provenance_json").notNull(),
  revisionHistoryJson: text("revision_history_json").notNull(),
  demonstratesTransfer: integer("demonstrates_transfer", { mode: "boolean" }).notNull(),
  demonstratesReasoning: integer("demonstrates_reasoning", { mode: "boolean" }).notNull(),
  contradictsClaim: integer("contradicts_claim", { mode: "boolean" }).notNull(),
  contradictionResolvedAt: text("contradiction_resolved_at"),
  recordedAt: text("recorded_at").notNull()
}, (table) => [index("evidence_objective_facet_idx").on(table.objectiveId, table.requiredFacet)]);

export const domainEvents = sqliteTable("domain_events", {
  eventId: integer("event_id").primaryKey({ autoIncrement: true }),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  studyVersion: integer("study_version").notNull(),
  commandId: text("command_id").notNull(),
  kind: text("kind").notNull(),
  privatePayloadJson: text("private_payload_json").notNull(),
  publicPayloadJson: text("public_payload_json").notNull(),
  occurredAt: text("occurred_at").notNull()
}, (table) => [
  uniqueIndex("domain_events_command_idx").on(table.commandId),
  index("domain_events_replay_idx").on(table.studyId, table.eventId)
]);

export const outbox = sqliteTable("outbox", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  studyVersion: integer("study_version").notNull(),
  operationKey: text("operation_key").notNull(),
  jobKind: text("job_kind").notNull(),
  payloadJson: text("payload_json").notNull(),
  createdAt: text("created_at").notNull(),
  dispatchedAt: text("dispatched_at")
}, (table) => [uniqueIndex("outbox_operation_key_idx").on(table.operationKey)]);

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  operationKey: text("operation_key").notNull(),
  status: text("status").notNull(),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: text("lease_expires_at"),
  heartbeatAt: text("heartbeat_at"),
  dispatchStartedAt: text("dispatch_started_at"),
  attempts: integer("attempts").notNull().default(0),
  effectiveConfigJson: text("effective_config_json").notNull(),
  promptVersion: text("prompt_version").notNull(),
  schemaVersion: text("schema_version").notNull(),
  sourceEntityIdsJson: text("source_entity_ids_json").notNull(),
  credentialFingerprint: text("credential_fingerprint"),
  publicErrorJson: text("public_error_json"),
  privateErrorJson: text("private_error_json"),
  operationKind: text("operation_kind").notNull().default("legacy_operation"),
  predecessorJobId: text("predecessor_job_id"),
  authorizedAt: text("authorized_at"),
  finishedAt: text("finished_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("jobs_operation_key_idx").on(table.operationKey), index("jobs_status_idx").on(table.status)]);

export const providerOperations = sqliteTable("provider_operations", {
  jobId: text("job_id").primaryKey().references(() => jobs.id, { onDelete: "cascade" }),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  operationKey: text("operation_key").notNull(),
  operationKind: text("operation_kind").notNull(),
  sourceVersion: integer("source_version").notNull(),
  inputJson: text("input_json").notNull(),
  outputJson: text("output_json"),
  receiptId: text("receipt_id"),
  authorizationJson: text("authorization_json"),
  promptVersion: text("prompt_version").notNull(),
  schemaVersion: text("schema_version").notNull(),
  allowedToolsJson: text("allowed_tools_json").notNull(),
  privacyClassification: text("privacy_classification").notNull(),
  dispatchPhase: text("dispatch_phase").notNull().default("pre_dispatch"),
  unknownCleanupPossible: integer("unknown_cleanup_possible", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("provider_operations_operation_key_idx").on(table.operationKey), index("provider_operations_study_idx").on(table.studyId)]);

export const publicStreamEvents = sqliteTable("public_stream_events", {
  eventId: integer("event_id").primaryKey({ autoIncrement: true }),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  studyVersion: integer("study_version").notNull(),
  kind: text("kind").notNull(),
  publicPayloadJson: text("public_payload_json").notNull(),
  domainEventId: integer("domain_event_id").references(() => domainEvents.eventId, { onDelete: "cascade" }),
  jobId: text("job_id").references(() => jobs.id, { onDelete: "cascade" }),
  occurredAt: text("occurred_at").notNull()
}, (table) => [uniqueIndex("public_stream_events_domain_event_idx").on(table.domainEventId), index("public_stream_events_study_replay_idx").on(table.studyId, table.eventId)]);

export const providerHandles = sqliteTable("provider_handles", {
  id: text("id").primaryKey(),
  attachmentId: text("attachment_id").notNull().references(() => attachments.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  providerFileId: text("provider_file_id").notNull(),
  credentialFingerprint: text("credential_fingerprint").notNull(),
  inputFingerprint: text("input_fingerprint").notNull().default("original"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at")
}, (table) => [uniqueIndex("provider_handles_attachment_provider_input_idx").on(table.attachmentId, table.provider, table.credentialFingerprint, table.inputFingerprint)]);

export const cleanupDebt = sqliteTable("cleanup_debt", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  providerHandleId: text("provider_handle_id").references(() => providerHandles.id, { onDelete: "set null" }),
  provider: text("provider").notNull(),
  providerFileId: text("provider_file_id").notNull(),
  credentialFingerprint: text("credential_fingerprint").notNull(),
  reason: text("reason").notNull(),
  retryCount: integer("retry_count").notNull().default(0),
  lastAttemptAt: text("last_attempt_at"),
  retryAfter: text("retry_after"),
  resolvedAt: text("resolved_at"),
  createdAt: text("created_at").notNull()
}, (table) => [index("cleanup_debt_study_idx").on(table.studyId)]);

export const retentionSchedule = sqliteTable("retention_schedule", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  reviewNumber: integer("review_number").notNull(),
  stage: text("stage").notNull(),
  dueAt: text("due_at").notNull(),
  completedAt: text("completed_at")
}, (table) => [uniqueIndex("retention_objective_review_idx").on(table.objectiveId, table.reviewNumber)]);

export const confidenceJudgments = sqliteTable("confidence_judgments", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  assessmentId: text("assessment_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  reviewNumber: integer("review_number").notNull(),
  artifactVersion: integer("artifact_version").notNull().default(1),
  choice: text("choice").notNull(),
  recordedAt: text("recorded_at").notNull()
}, (table) => [uniqueIndex("confidence_judgments_review_idx").on(table.assessmentId, table.reviewNumber)]);

export const blockingEvidenceRecords = sqliteTable("blocking_evidence_records", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  prerequisiteObjectiveId: text("prerequisite_objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  targetObjectiveId: text("target_objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  attemptId: text("attempt_id").notNull(),
  contextFamily: text("context_family").notNull(),
  observedGap: integer("observed_gap", { mode: "boolean" }).notNull(),
  blocksTarget: integer("blocks_target", { mode: "boolean" }).notNull(),
  assistanceLevel: text("assistance_level").notNull(),
  scoringStatus: text("scoring_status").notNull(),
  observationKind: text("observation_kind").notNull(),
  unambiguous: integer("unambiguous", { mode: "boolean" }).notNull().default(false),
  recordedAt: text("recorded_at").notNull()
}, (table) => [uniqueIndex("blocking_evidence_observation_idx").on(table.prerequisiteObjectiveId, table.attemptId, table.contextFamily)]);

export const prerequisiteDetours = sqliteTable("prerequisite_detours", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  targetObjectiveId: text("target_objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  prerequisiteObjectiveId: text("prerequisite_objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  targetAssessmentId: text("target_assessment_id").notNull().references(() => assessmentSessions.id, { onDelete: "cascade" }),
  prerequisiteInstructionPlanId: text("prerequisite_instruction_plan_id").references(() => instructionPlans.id, { onDelete: "cascade" }),
  prerequisiteAssessmentId: text("prerequisite_assessment_id").references(() => assessmentSessions.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
  returnedAt: text("returned_at")
}, (table) => [uniqueIndex("prerequisite_detours_target_assessment_idx").on(table.targetAssessmentId), index("prerequisite_detours_study_status_idx").on(table.studyId, table.status)]);

export const resourceExplorations = sqliteTable("resource_explorations", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  commandId: text("command_id").notNull(),
  sourceStudyVersion: integer("source_study_version").notNull(),
  status: text("status").notNull(),
  unavailableReason: text("unavailable_reason"),
  normalizedTopic: text("normalized_topic").notNull(),
  candidateSetJson: text("candidate_set_json"),
  searchJobId: text("search_job_id").references(() => jobs.id, { onDelete: "set null" }),
  synthesisJobId: text("synthesis_job_id").references(() => jobs.id, { onDelete: "set null" }),
  resultCount: integer("result_count").notNull().default(0),
  isComplete: integer("is_complete", { mode: "boolean" }).notNull().default(false),
  publicMessage: text("public_message").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("resource_explorations_command_idx").on(table.commandId), index("resource_explorations_study_updated_idx").on(table.studyId, table.updatedAt)]);

export const resources = sqliteTable("resources", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  explorationId: text("exploration_id").references(() => resourceExplorations.id, { onDelete: "cascade" }),
  normalizedUrl: text("normalized_url").notNull(),
  title: text("title").notNull(),
  sourceLabel: text("source_label").notNull(),
  citationId: text("citation_id").notNull(),
  availability: text("availability").notNull(),
  recommendationBasis: text("recommendation_basis").notNull(),
  role: text("role").notNull().default("alternative"),
  position: integer("position").notNull().default(0),
  resourceKind: text("resource_kind").notNull().default("article"),
  description: text("description").notNull().default(""),
  availabilityCheckedAt: text("availability_checked_at"),
  metadataJson: text("metadata_json").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [uniqueIndex("resources_study_citation_idx").on(table.studyId, table.citationId), index("resources_exploration_position_idx").on(table.explorationId, table.position)]);

export const generatedArtifacts = sqliteTable("generated_artifacts", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").references(() => objectives.id, { onDelete: "cascade" }),
  jobId: text("job_id").references(() => jobs.id, { onDelete: "set null" }),
  artifactKind: text("artifact_kind").notNull(),
  schemaVersion: text("schema_version").notNull(),
  contentJson: text("content_json").notNull(),
  ownerEntityId: text("owner_entity_id"),
  sourceVersion: integer("source_version").notNull().default(0),
  artifactVersion: integer("artifact_version").notNull().default(1),
  publicContentJson: text("public_content_json"),
  provenanceJson: text("provenance_json"),
  commandId: text("command_id"),
  createdAt: text("created_at").notNull(),
  supersededAt: text("superseded_at")
}, (table) => [index("generated_artifacts_study_idx").on(table.studyId)]);

export const coachExchanges = sqliteTable("coach_exchanges", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  ownerEntityId: text("owner_entity_id").notNull(),
  visibleNodeId: text("visible_node_id").notNull(),
  ownerKind: text("owner_kind").notNull(),
  taskId: text("task_id"),
  taskVersion: integer("task_version"),
  sourceStudyVersion: integer("source_study_version").notNull(),
  providerJobId: text("provider_job_id").notNull(),
  schemaVersion: text("schema_version").notNull(),
  exchangeVersion: integer("exchange_version").notNull(),
  commandId: text("command_id").notNull(),
  learnerQuestion: text("learner_question").notNull(),
  focusedAnswer: text("focused_answer").notNull(),
  assistanceLevel: text("assistance_level").notNull(),
  strategyExposed: integer("strategy_exposed", { mode: "boolean" }).notNull().default(false),
  workedStepExposed: integer("worked_step_exposed", { mode: "boolean" }).notNull().default(false),
  solutionExposed: integer("solution_exposed", { mode: "boolean" }).notNull().default(false),
  suggestedNextAction: text("suggested_next_action").notNull(),
  privateContextJson: text("private_context_json").notNull(),
  providerOutputJson: text("provider_output_json").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [
  uniqueIndex("coach_exchanges_command_idx").on(table.commandId),
  uniqueIndex("coach_exchanges_owner_version_idx").on(table.studyId, table.ownerEntityId, table.exchangeVersion),
  index("coach_exchanges_study_created_idx").on(table.studyId, table.createdAt)
]);

export const coachExposureLedger = sqliteTable("coach_exposure_ledger", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  objectiveId: text("objective_id").notNull().references(() => objectives.id, { onDelete: "cascade" }),
  scopeKey: text("scope_key").notNull(),
  ownerEntityId: text("owner_entity_id").notNull(),
  taskId: text("task_id"),
  taskVersion: integer("task_version"),
  assistanceLevel: text("assistance_level").notNull(),
  strategyExposed: integer("strategy_exposed", { mode: "boolean" }).notNull().default(false),
  workedStepExposed: integer("worked_step_exposed", { mode: "boolean" }).notNull().default(false),
  solutionExposed: integer("solution_exposed", { mode: "boolean" }).notNull().default(false),
  updatedAt: text("updated_at").notNull()
}, (table) => [uniqueIndex("coach_exposure_scope_idx").on(table.studyId, table.scopeKey), index("coach_exposure_study_idx").on(table.studyId)]);

export const privateDataFiles = sqliteTable("private_data_files", {
  id: text("id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  localPath: text("local_path").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [index("private_data_files_study_idx").on(table.studyId)]);

export const atlasLayoutPreferences = sqliteTable("atlas_layout_preferences", {
  studyId: text("study_id").primaryKey().references(() => studies.id, { onDelete: "cascade" }),
  nodePositionsJson: text("node_positions_json").notNull(),
  collapsedNodeIdsJson: text("collapsed_node_ids_json").notNull(),
  selectedView: text("selected_view").notNull(),
  viewportJson: text("viewport_json").notNull(),
  selectedRoute: text("selected_route").notNull().default("classic"),
  collapsedRegionIdsJson: text("collapsed_region_ids_json").notNull().default("[]"),
  reducedMotion: integer("reduced_motion", { mode: "boolean" }).notNull().default(false),
  focusStateJson: text("focus_state_json").notNull().default('{"activeNodeId":null,"restoreTargetId":null,"transition":"spatial"}'),
  updatedAt: text("updated_at").notNull()
});

export const presentationPreferences = sqliteTable("presentation_preferences", {
  studyId: text("study_id").primaryKey().references(() => studies.id, { onDelete: "cascade" }),
  schemaVersion: text("schema_version").notNull().default("presentation-preference.v1"),
  presentationRevision: integer("presentation_revision").notNull().default(0),
  selectedRoute: text("selected_route").notNull().default("classic"),
  selectedProjection: text("selected_projection").notNull().default("guided"),
  reducedMotion: integer("reduced_motion", { mode: "boolean" }).notNull().default(false),
  updatedAt: text("updated_at").notNull()
});

export const presentationPreferenceCommands = sqliteTable("presentation_preference_commands", {
  commandId: text("command_id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  requestJson: text("request_json").notNull(),
  responseJson: text("response_json").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [index("presentation_preference_commands_study_idx").on(table.studyId)]);

export const flowLayoutPreferences = sqliteTable("flow_layout_preferences", {
  studyId: text("study_id").primaryKey().references(() => studies.id, { onDelete: "cascade" }),
  schemaVersion: text("schema_version").notNull(),
  layoutRevision: integer("layout_revision").notNull().default(0),
  nodeRectsJson: text("node_rects_json").notNull(),
  viewportJson: text("viewport_json").notNull(),
  collapsedRegionIdsJson: text("collapsed_region_ids_json").notNull(),
  focusedNodeId: text("focused_node_id"),
  updatedAt: text("updated_at").notNull()
});

export const flowLayoutCommands = sqliteTable("flow_layout_commands", {
  commandId: text("command_id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  requestJson: text("request_json").notNull(),
  responseJson: text("response_json").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [index("flow_layout_commands_study_idx").on(table.studyId)]);

export const atlasOverviewLayoutPreferences = sqliteTable("atlas_overview_layout_preferences", {
  studyId: text("study_id").primaryKey().references(() => studies.id, { onDelete: "cascade" }),
  schemaVersion: text("schema_version").notNull(),
  layoutRevision: integer("layout_revision").notNull().default(0),
  nodeRectsJson: text("node_rects_json").notNull(),
  viewportJson: text("viewport_json").notNull(),
  collapsedRegionIdsJson: text("collapsed_region_ids_json").notNull(),
  focusedNodeId: text("focused_node_id"),
  updatedAt: text("updated_at").notNull()
});

export const atlasOverviewLayoutCommands = sqliteTable("atlas_overview_layout_commands", {
  commandId: text("command_id").primaryKey(),
  studyId: text("study_id").notNull().references(() => studies.id, { onDelete: "cascade" }),
  requestJson: text("request_json").notNull(),
  responseJson: text("response_json").notNull(),
  createdAt: text("created_at").notNull()
}, (table) => [index("atlas_overview_layout_commands_study_idx").on(table.studyId)]);
