ALTER TABLE `assessment_sessions` ADD `review_number` integer;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `credential_fingerprint` text;
--> statement-breakpoint
ALTER TABLE `cleanup_debt` ADD `retry_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `cleanup_debt` ADD `last_attempt_at` text;

