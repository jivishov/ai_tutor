ALTER TABLE `generated_artifacts` ADD `owner_entity_id` text;
--> statement-breakpoint
ALTER TABLE `generated_artifacts` ADD `source_version` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `generated_artifacts` ADD `artifact_version` integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE `generated_artifacts` ADD `public_content_json` text;
--> statement-breakpoint
ALTER TABLE `generated_artifacts` ADD `provenance_json` text;
--> statement-breakpoint
ALTER TABLE `generated_artifacts` ADD `command_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `generated_artifacts_owner_version_idx` ON `generated_artifacts` (`study_id`,`artifact_kind`,`owner_entity_id`,`artifact_version`);
--> statement-breakpoint
CREATE INDEX `generated_artifacts_command_idx` ON `generated_artifacts` (`study_id`,`command_id`) WHERE `command_id` IS NOT NULL;
