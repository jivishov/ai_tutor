ALTER TABLE `provider_handles` ADD `input_fingerprint` text DEFAULT 'original' NOT NULL;
--> statement-breakpoint
DROP INDEX `provider_handles_attachment_provider_idx`;
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_handles_attachment_provider_input_idx` ON `provider_handles` (`attachment_id`,`provider`,`credential_fingerprint`,`input_fingerprint`);
