CREATE TABLE `presentation_preferences` (
	`study_id` text PRIMARY KEY NOT NULL,
	`schema_version` text DEFAULT 'presentation-preference.v1' NOT NULL,
	`presentation_revision` integer DEFAULT 0 NOT NULL,
	`selected_route` text DEFAULT 'classic' NOT NULL,
	`selected_projection` text DEFAULT 'guided' NOT NULL,
	`reduced_motion` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `presentation_preferences` (`study_id`, `presentation_revision`, `selected_route`, `selected_projection`, `reduced_motion`, `updated_at`)
SELECT `study_id`, 0, `selected_route`, CASE `selected_view` WHEN 'atlas' THEN 'flow_journey' WHEN 'flow_journey' THEN 'flow_journey' WHEN 'outline' THEN 'outline' ELSE 'guided' END, `reduced_motion`, `updated_at`
FROM `atlas_layout_preferences`;
--> statement-breakpoint
CREATE TABLE `presentation_preference_commands` (
	`command_id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`request_json` text NOT NULL,
	`response_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `presentation_preference_commands_study_idx` ON `presentation_preference_commands` (`study_id`);
--> statement-breakpoint
ALTER TABLE `flow_layout_preferences` ADD `focused_node_id` text;
--> statement-breakpoint
UPDATE `flow_layout_preferences`
SET `focused_node_id` = (
	SELECT CASE WHEN json_valid(`atlas_layout_preferences`.`focus_state_json`) THEN json_extract(`atlas_layout_preferences`.`focus_state_json`, '$.activeNodeId') ELSE NULL END
	FROM `atlas_layout_preferences`
	WHERE `atlas_layout_preferences`.`study_id` = `flow_layout_preferences`.`study_id`
)
WHERE `focused_node_id` IS NULL;
--> statement-breakpoint
INSERT INTO `flow_layout_preferences` (`study_id`, `schema_version`, `layout_revision`, `node_rects_json`, `viewport_json`, `collapsed_region_ids_json`, `focused_node_id`, `updated_at`)
SELECT `study_id`, 'flow-layout.v1', 0, '{}', `viewport_json`, `collapsed_region_ids_json`,
	CASE WHEN json_valid(`focus_state_json`) THEN json_extract(`focus_state_json`, '$.activeNodeId') ELSE NULL END,
	`updated_at`
FROM `atlas_layout_preferences`
WHERE NOT EXISTS (SELECT 1 FROM `flow_layout_preferences` WHERE `flow_layout_preferences`.`study_id` = `atlas_layout_preferences`.`study_id`);
--> statement-breakpoint
ALTER TABLE `assessment_sessions` ADD `delayed_retrieval_stage` text;
--> statement-breakpoint
CREATE TABLE `confidence_judgments` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`assessment_id` text NOT NULL,
	`objective_id` text NOT NULL,
	`review_number` integer NOT NULL,
	`artifact_version` integer DEFAULT 1 NOT NULL,
	`choice` text NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`assessment_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `confidence_judgments_review_idx` ON `confidence_judgments` (`assessment_id`,`review_number`);
--> statement-breakpoint
CREATE TABLE `blocking_evidence_records` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`prerequisite_objective_id` text NOT NULL,
	`target_objective_id` text NOT NULL,
	`attempt_id` text NOT NULL,
	`context_family` text NOT NULL,
	`observed_gap` integer NOT NULL,
	`blocks_target` integer NOT NULL,
	`assistance_level` text NOT NULL,
	`scoring_status` text NOT NULL,
	`observation_kind` text NOT NULL,
	`unambiguous` integer DEFAULT 0 NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prerequisite_objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `blocking_evidence_observation_idx` ON `blocking_evidence_records` (`prerequisite_objective_id`,`attempt_id`,`context_family`);
--> statement-breakpoint
CREATE TABLE `prerequisite_detours` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`target_objective_id` text NOT NULL,
	`prerequisite_objective_id` text NOT NULL,
	`target_assessment_id` text NOT NULL,
	`prerequisite_instruction_plan_id` text,
	`prerequisite_assessment_id` text,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`returned_at` text,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prerequisite_objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_assessment_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prerequisite_instruction_plan_id`) REFERENCES `instruction_plans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prerequisite_assessment_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prerequisite_detours_target_assessment_idx` ON `prerequisite_detours` (`target_assessment_id`);
--> statement-breakpoint
CREATE INDEX `prerequisite_detours_study_status_idx` ON `prerequisite_detours` (`study_id`,`status`);
