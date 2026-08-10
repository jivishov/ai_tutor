ALTER TABLE `assessment_items` ADD `coach_solution_exposed` integer NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE `remediation_plans` ADD `assistance_level` text NOT NULL DEFAULT 'independent';
--> statement-breakpoint
ALTER TABLE `remediation_plans` ADD `solution_exposed` integer NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE `coach_exchanges` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`objective_id` text NOT NULL,
	`owner_entity_id` text NOT NULL,
	`visible_node_id` text NOT NULL,
	`owner_kind` text NOT NULL,
	`task_id` text,
	`task_version` integer,
	`source_study_version` integer NOT NULL,
	`provider_job_id` text NOT NULL,
	`schema_version` text NOT NULL,
	`exchange_version` integer NOT NULL,
	`command_id` text NOT NULL,
	`learner_question` text NOT NULL,
	`focused_answer` text NOT NULL,
	`assistance_level` text NOT NULL,
	`strategy_exposed` integer NOT NULL DEFAULT false,
	`worked_step_exposed` integer NOT NULL DEFAULT false,
	`solution_exposed` integer NOT NULL DEFAULT false,
	`suggested_next_action` text NOT NULL,
	`private_context_json` text NOT NULL,
	`provider_output_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coach_exchanges_command_idx` ON `coach_exchanges` (`command_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `coach_exchanges_owner_version_idx` ON `coach_exchanges` (`study_id`,`owner_entity_id`,`exchange_version`);
--> statement-breakpoint
CREATE INDEX `coach_exchanges_study_created_idx` ON `coach_exchanges` (`study_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `coach_exposure_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`objective_id` text NOT NULL,
	`scope_key` text NOT NULL,
	`owner_entity_id` text NOT NULL,
	`task_id` text,
	`task_version` integer,
	`assistance_level` text NOT NULL,
	`strategy_exposed` integer NOT NULL DEFAULT false,
	`worked_step_exposed` integer NOT NULL DEFAULT false,
	`solution_exposed` integer NOT NULL DEFAULT false,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coach_exposure_scope_idx` ON `coach_exposure_ledger` (`study_id`,`scope_key`);
--> statement-breakpoint
CREATE INDEX `coach_exposure_study_idx` ON `coach_exposure_ledger` (`study_id`);
