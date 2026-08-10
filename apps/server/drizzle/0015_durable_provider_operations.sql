ALTER TABLE `jobs` ADD `operation_kind` text NOT NULL DEFAULT 'legacy_operation';
--> statement-breakpoint
ALTER TABLE `jobs` ADD `predecessor_job_id` text REFERENCES jobs(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `authorized_at` text;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `finished_at` text;
--> statement-breakpoint
CREATE TABLE `provider_operations` (
	`job_id` text PRIMARY KEY NOT NULL,
	`study_id` text NOT NULL,
	`operation_key` text NOT NULL,
	`operation_kind` text NOT NULL,
	`source_version` integer NOT NULL,
	`input_json` text NOT NULL,
	`output_json` text,
	`receipt_id` text,
	`authorization_json` text,
	`prompt_version` text NOT NULL,
	`schema_version` text NOT NULL,
	`allowed_tools_json` text NOT NULL,
	`privacy_classification` text NOT NULL,
	`dispatch_phase` text NOT NULL DEFAULT 'pre_dispatch',
	`unknown_cleanup_possible` integer NOT NULL DEFAULT false,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_operations_operation_key_idx` ON `provider_operations` (`operation_key`);
--> statement-breakpoint
CREATE INDEX `provider_operations_study_idx` ON `provider_operations` (`study_id`);
--> statement-breakpoint
CREATE TABLE `public_stream_events` (
	`event_id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`study_id` text NOT NULL,
	`study_version` integer NOT NULL,
	`kind` text NOT NULL,
	`public_payload_json` text NOT NULL,
	`domain_event_id` integer,
	`job_id` text,
	`occurred_at` text NOT NULL,
	FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`domain_event_id`) REFERENCES `domain_events`(`event_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `public_stream_events_domain_event_idx` ON `public_stream_events` (`domain_event_id`) WHERE domain_event_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `public_stream_events_study_replay_idx` ON `public_stream_events` (`study_id`,`event_id`);
--> statement-breakpoint
INSERT OR IGNORE INTO `public_stream_events` (`study_id`, `study_version`, `kind`, `public_payload_json`, `domain_event_id`, `occurred_at`)
SELECT `study_id`, `study_version`, 'domain', json_object(
  'eventId', `event_id`,
  'studyId', `study_id`,
  'studyVersion', `study_version`,
  'kind', `kind`,
  'payload', json(`public_payload_json`),
  'occurredAt', `occurred_at`
), `event_id`, `occurred_at`
FROM `domain_events`;
