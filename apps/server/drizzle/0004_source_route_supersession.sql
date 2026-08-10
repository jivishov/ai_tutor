ALTER TABLE `objectives` ADD `superseded_at` text;
--> statement-breakpoint
CREATE INDEX `objectives_current_study_idx` ON `objectives` (`study_id`,`superseded_at`);
