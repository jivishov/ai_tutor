ALTER TABLE `cleanup_debt` ADD `provider` text DEFAULT 'openai' NOT NULL;
--> statement-breakpoint
ALTER TABLE `cleanup_debt` ADD `provider_file_id` text DEFAULT '' NOT NULL;
