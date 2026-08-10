CREATE TABLE `assessment_item_pool` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`round_number` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`candidate_json` text NOT NULL,
	`preflight_json` text NOT NULL,
	`generation_source` text NOT NULL,
	`generation_version` text NOT NULL,
	`created_at` text NOT NULL,
	`consumed_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `assessment_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assessment_item_pool_round_ordinal_idx` ON `assessment_item_pool` (`session_id`,`round_number`,`ordinal`);
