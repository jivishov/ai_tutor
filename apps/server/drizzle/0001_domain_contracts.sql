CREATE TABLE `studies` (`id` text PRIMARY KEY NOT NULL,`version` integer DEFAULT 0 NOT NULL,`lifecycle` text NOT NULL,`episode_phase` text NOT NULL,`learner_goal` text,`confirmed_question` text,`created_at` text NOT NULL,`updated_at` text NOT NULL);
--> statement-breakpoint
CREATE TABLE `attachments` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`media_kind` text NOT NULL,`state` text NOT NULL,`local_path` text NOT NULL,`sha256` text NOT NULL,`detected_mime` text NOT NULL,`byte_size` integer NOT NULL,`width` integer,`height` integer,`created_at` text NOT NULL,`deleted_at` text,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE INDEX `attachments_study_idx` ON `attachments` (`study_id`);
--> statement-breakpoint
CREATE TABLE `source_revisions` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`revision_number` integer NOT NULL,`source_kind` text NOT NULL,`source_text` text,`attachment_id` text,`transcription` text,`question_candidates_json` text NOT NULL,`selected_question` text,`learner_goal` text,`source_attempt` text,`confirmed_at` text,`created_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE set null);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_revisions_study_revision_idx` ON `source_revisions` (`study_id`,`revision_number`);
--> statement-breakpoint
CREATE INDEX `source_revisions_attachment_idx` ON `source_revisions` (`attachment_id`);
--> statement-breakpoint
CREATE TABLE `objectives` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`source_revision_id` text NOT NULL,`contract_json` text NOT NULL,`role` text NOT NULL,`required_status` text NOT NULL,`evidence_state` text NOT NULL,`retention_stage` text NOT NULL,`answer_key_json` text,`private_rubric_json` text,`created_at` text NOT NULL,`updated_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`source_revision_id`) REFERENCES `source_revisions`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE INDEX `objectives_study_idx` ON `objectives` (`study_id`);
--> statement-breakpoint
CREATE TABLE `episodes` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`objective_id` text NOT NULL,`phase` text NOT NULL,`sequence` integer NOT NULL,`started_at` text NOT NULL,`completed_at` text,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `episodes_study_sequence_idx` ON `episodes` (`study_id`,`sequence`);
--> statement-breakpoint
CREATE TABLE `attempts` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`episode_id` text NOT NULL,`objective_id` text NOT NULL,`task_id` text NOT NULL,`response` text NOT NULL,`assistance_level` text NOT NULL,`solution_previously_exposed` integer NOT NULL,`submitted_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE INDEX `attempts_objective_idx` ON `attempts` (`objective_id`);
--> statement-breakpoint
CREATE TABLE `evidence_records` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`objective_id` text NOT NULL,`attempt_id` text NOT NULL,`required_facet` text NOT NULL,`task_model` text NOT NULL,`context_family` text NOT NULL,`assistance_level` text NOT NULL,`solution_previously_exposed` integer NOT NULL,`scoring_method` text NOT NULL,`rubric_evidence_json` text NOT NULL,`result` text NOT NULL,`scoring_status` text NOT NULL,`evaluator_provenance_json` text NOT NULL,`revision_history_json` text NOT NULL,`demonstrates_transfer` integer NOT NULL,`demonstrates_reasoning` integer NOT NULL,`contradicts_claim` integer NOT NULL,`contradiction_resolved_at` text,`recorded_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`attempt_id`) REFERENCES `attempts`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE INDEX `evidence_objective_facet_idx` ON `evidence_records` (`objective_id`,`required_facet`);
--> statement-breakpoint
CREATE TABLE `domain_events` (`event_id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,`study_id` text NOT NULL,`study_version` integer NOT NULL,`command_id` text NOT NULL,`kind` text NOT NULL,`private_payload_json` text NOT NULL,`public_payload_json` text NOT NULL,`occurred_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `domain_events_command_idx` ON `domain_events` (`command_id`);
--> statement-breakpoint
CREATE INDEX `domain_events_replay_idx` ON `domain_events` (`study_id`,`event_id`);
--> statement-breakpoint
CREATE TABLE `outbox` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`study_version` integer NOT NULL,`operation_key` text NOT NULL,`job_kind` text NOT NULL,`payload_json` text NOT NULL,`created_at` text NOT NULL,`dispatched_at` text,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_operation_key_idx` ON `outbox` (`operation_key`);
--> statement-breakpoint
CREATE TABLE `jobs` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`operation_key` text NOT NULL,`status` text NOT NULL,`lease_owner` text,`lease_expires_at` text,`heartbeat_at` text,`dispatch_started_at` text,`attempts` integer DEFAULT 0 NOT NULL,`effective_config_json` text NOT NULL,`prompt_version` text NOT NULL,`schema_version` text NOT NULL,`source_entity_ids_json` text NOT NULL,`public_error_json` text,`private_error_json` text,`created_at` text NOT NULL,`updated_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_operation_key_idx` ON `jobs` (`operation_key`);
--> statement-breakpoint
CREATE INDEX `jobs_status_idx` ON `jobs` (`status`);
--> statement-breakpoint
CREATE TABLE `provider_handles` (`id` text PRIMARY KEY NOT NULL,`attachment_id` text NOT NULL,`provider` text NOT NULL,`provider_file_id` text NOT NULL,`credential_fingerprint` text NOT NULL,`created_at` text NOT NULL,`deleted_at` text,FOREIGN KEY (`attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_handles_attachment_provider_idx` ON `provider_handles` (`attachment_id`,`provider`);
--> statement-breakpoint
CREATE TABLE `cleanup_debt` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`provider_handle_id` text,`credential_fingerprint` text NOT NULL,`reason` text NOT NULL,`retry_after` text,`resolved_at` text,`created_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`provider_handle_id`) REFERENCES `provider_handles`(`id`) ON UPDATE no action ON DELETE set null);
--> statement-breakpoint
CREATE INDEX `cleanup_debt_study_idx` ON `cleanup_debt` (`study_id`);
--> statement-breakpoint
CREATE TABLE `retention_schedule` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`objective_id` text NOT NULL,`review_number` integer NOT NULL,`stage` text NOT NULL,`due_at` text NOT NULL,`completed_at` text,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `retention_objective_review_idx` ON `retention_schedule` (`objective_id`,`review_number`);
--> statement-breakpoint
CREATE TABLE `resources` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`objective_id` text NOT NULL,`normalized_url` text NOT NULL,`title` text NOT NULL,`source_label` text NOT NULL,`citation_id` text NOT NULL,`availability` text NOT NULL,`recommendation_basis` text NOT NULL,`metadata_json` text NOT NULL,`created_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade);
--> statement-breakpoint
CREATE UNIQUE INDEX `resources_study_citation_idx` ON `resources` (`study_id`,`citation_id`);
--> statement-breakpoint
CREATE TABLE `generated_artifacts` (`id` text PRIMARY KEY NOT NULL,`study_id` text NOT NULL,`objective_id` text,`job_id` text,`artifact_kind` text NOT NULL,`schema_version` text NOT NULL,`content_json` text NOT NULL,`created_at` text NOT NULL,`superseded_at` text,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null);
--> statement-breakpoint
CREATE INDEX `generated_artifacts_study_idx` ON `generated_artifacts` (`study_id`);
--> statement-breakpoint
CREATE TABLE `atlas_layout_preferences` (`study_id` text PRIMARY KEY NOT NULL,`node_positions_json` text NOT NULL,`collapsed_node_ids_json` text NOT NULL,`selected_view` text NOT NULL,`viewport_json` text NOT NULL,`updated_at` text NOT NULL,FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade);
