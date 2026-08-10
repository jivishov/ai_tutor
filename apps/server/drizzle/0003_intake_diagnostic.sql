ALTER TABLE `source_revisions` ADD `crop_json` text;
--> statement-breakpoint
ALTER TABLE `source_revisions` ADD `analysis_status` text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE `source_revisions` ADD `analysis_json` text;
--> statement-breakpoint
ALTER TABLE `source_revisions` ADD `course_context` text;
--> statement-breakpoint
ALTER TABLE `source_revisions` ADD `superseded_at` text;
--> statement-breakpoint
CREATE TABLE `diagnostic_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `study_id` text NOT NULL,
  `source_revision_id` text NOT NULL,
  `target_objective_id` text NOT NULL,
  `status` text NOT NULL,
  `route` text,
  `certainty` text NOT NULL,
  `probe_count` integer DEFAULT 0 NOT NULL,
  `maximum_probes` integer DEFAULT 3 NOT NULL,
  `why_this_path` text NOT NULL,
  `evidence_remaining_json` text NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`source_revision_id`) REFERENCES `source_revisions`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`target_objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `diagnostic_sessions_source_revision_idx` ON `diagnostic_sessions` (`source_revision_id`);
--> statement-breakpoint
CREATE TABLE `diagnostic_probes` (
  `id` text PRIMARY KEY NOT NULL,
  `diagnostic_id` text NOT NULL,
  `sequence` integer NOT NULL,
  `prompt` text NOT NULL,
  `response` text,
  `response_kind` text,
  `created_at` text NOT NULL,
  `answered_at` text,
  FOREIGN KEY (`diagnostic_id`) REFERENCES `diagnostic_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `diagnostic_probes_sequence_idx` ON `diagnostic_probes` (`diagnostic_id`,`sequence`);
