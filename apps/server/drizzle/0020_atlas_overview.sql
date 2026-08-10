CREATE TABLE `atlas_overview_layout_preferences` (
	`study_id` text PRIMARY KEY NOT NULL,
	`schema_version` text NOT NULL,
	`layout_revision` integer DEFAULT 0 NOT NULL,
	`node_rects_json` text NOT NULL,
	`viewport_json` text NOT NULL,
	`collapsed_region_ids_json` text NOT NULL,
	`focused_node_id` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `atlas_overview_layout_commands` (
	`command_id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`request_json` text NOT NULL,
	`response_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `atlas_overview_layout_commands_study_idx` ON `atlas_overview_layout_commands` (`study_id`);
