CREATE TABLE `resource_explorations` (
	`id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`objective_id` text NOT NULL,
	`command_id` text NOT NULL,
	`source_study_version` integer NOT NULL,
	`status` text NOT NULL,
	`unavailable_reason` text,
	`normalized_topic` text NOT NULL,
	`candidate_set_json` text,
	`search_job_id` text,
	`synthesis_job_id` text,
	`result_count` integer NOT NULL DEFAULT 0,
	`is_complete` integer NOT NULL DEFAULT false,
	`public_message` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`search_job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`synthesis_job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resource_explorations_command_idx` ON `resource_explorations` (`command_id`);
--> statement-breakpoint
CREATE INDEX `resource_explorations_study_updated_idx` ON `resource_explorations` (`study_id`,`updated_at`);
--> statement-breakpoint
ALTER TABLE `resources` ADD `exploration_id` text REFERENCES resource_explorations(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `resources` ADD `role` text NOT NULL DEFAULT 'alternative';
--> statement-breakpoint
ALTER TABLE `resources` ADD `position` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `resources` ADD `resource_kind` text NOT NULL DEFAULT 'article';
--> statement-breakpoint
ALTER TABLE `resources` ADD `description` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `resources` ADD `availability_checked_at` text;
--> statement-breakpoint
CREATE INDEX `resources_exploration_position_idx` ON `resources` (`exploration_id`,`position`);
