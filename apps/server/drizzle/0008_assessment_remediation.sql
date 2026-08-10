CREATE TABLE `assessment_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`objective_id` text NOT NULL,
	`instruction_plan_id` text NOT NULL,
	`episode_id` text NOT NULL,
	`blueprint_json` text NOT NULL,
	`status` text NOT NULL,
	`current_item_id` text,
	`round_number` integer DEFAULT 1 NOT NULL,
	`items_answered_this_round` integer DEFAULT 0 NOT NULL,
	`remediation_cycle_count` integer DEFAULT 0 NOT NULL,
	`selected_view` text DEFAULT 'guided' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`completed_at` text,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instruction_plan_id`) REFERENCES `instruction_plans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assessment_sessions_instruction_idx` ON `assessment_sessions` (`instruction_plan_id`);
--> statement-breakpoint
CREATE TABLE `assessment_items` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`round_number` integer NOT NULL,
	`objective_id` text NOT NULL,
	`facet_ids_json` text NOT NULL,
	`task_model` text NOT NULL,
	`context_family` text NOT NULL,
	`prompt` text NOT NULL,
	`response_format` text NOT NULL,
	`options_json` text NOT NULL,
	`input_label` text NOT NULL,
	`input_help` text,
	`representation` text NOT NULL,
	`accessible_alternative` text NOT NULL,
	`status` text NOT NULL,
	`assistance_level` text DEFAULT 'independent' NOT NULL,
	`hint_revealed` integer DEFAULT false NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`demonstrates_transfer` integer NOT NULL,
	`demands_reasoning` integer NOT NULL,
	`created_at` text NOT NULL,
	`answered_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assessment_items_session_sequence_idx` ON `assessment_items` (`session_id`,`sequence`);
--> statement-breakpoint
CREATE INDEX `assessment_items_round_idx` ON `assessment_items` (`session_id`,`round_number`);
--> statement-breakpoint
CREATE TABLE `assessment_item_secrets` (
	`item_id` text PRIMARY KEY NOT NULL,
	`answer_key_json` text NOT NULL,
	`solution_text` text NOT NULL,
	`hint_text` text NOT NULL,
	`assumptions_json` text NOT NULL,
	`preflight_json` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `assessment_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `assessment_feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`item_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	`preserved` text NOT NULL,
	`exact_mismatch` text,
	`smallest_useful_cue` text NOT NULL,
	`revision_invitation` text NOT NULL,
	`criterion_evidence_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `assessment_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`evidence_id`) REFERENCES `evidence_records`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assessment_feedback_evidence_idx` ON `assessment_feedback` (`evidence_id`);
--> statement-breakpoint
CREATE TABLE `assessment_challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`item_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	`learner_reason` text NOT NULL,
	`requested_resolution` text NOT NULL,
	`resolution` text NOT NULL,
	`created_at` text NOT NULL,
	`resolved_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `assessment_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`evidence_id`) REFERENCES `evidence_records`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `assessment_challenges_evidence_idx` ON `assessment_challenges` (`evidence_id`);
--> statement-breakpoint
CREATE TABLE `remediation_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`cycle_number` integer NOT NULL,
	`unresolved_facet_ids_json` text NOT NULL,
	`representation` text NOT NULL,
	`changed_from` text NOT NULL,
	`rationale` text NOT NULL,
	`instruction` text NOT NULL,
	`fresh_task_prompt` text NOT NULL,
	`response_label` text NOT NULL,
	`expected_terms_json` text NOT NULL,
	`status` text NOT NULL,
	`response` text,
	`feedback` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `remediation_session_cycle_idx` ON `remediation_plans` (`session_id`,`cycle_number`);
