CREATE TABLE `instruction_plans` (
  `id` text PRIMARY KEY NOT NULL,
  `study_id` text NOT NULL,
  `source_revision_id` text NOT NULL,
  `objective_id` text NOT NULL,
  `episode_id` text NOT NULL,
  `route` text NOT NULL,
  `route_basis` text NOT NULL,
  `title` text NOT NULL,
  `status` text NOT NULL,
  `current_step_id` text,
  `selected_view` text DEFAULT 'guided' NOT NULL,
  `source_attempted` integer DEFAULT false NOT NULL,
  `source_solution_requested` integer DEFAULT false NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  `superseded_at` text,
  FOREIGN KEY (`study_id`) REFERENCES `studies`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`source_revision_id`) REFERENCES `source_revisions`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `instruction_plans_current_objective_idx` ON `instruction_plans` (`objective_id`,`superseded_at`);
--> statement-breakpoint
CREATE TABLE `instruction_steps` (
  `id` text PRIMARY KEY NOT NULL,
  `plan_id` text NOT NULL,
  `sequence` integer NOT NULL,
  `kind` text NOT NULL,
  `title` text NOT NULL,
  `purpose` text NOT NULL,
  `why_next` text NOT NULL,
  `status` text NOT NULL,
  `public_content_json` text NOT NULL,
  `task_json` text,
  `assistance_level` text DEFAULT 'independent' NOT NULL,
  `attempt_count` integer DEFAULT 0 NOT NULL,
  `last_feedback` text,
  `solution_exposed` integer DEFAULT false NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`plan_id`) REFERENCES `instruction_plans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `instruction_steps_plan_sequence_idx` ON `instruction_steps` (`plan_id`,`sequence`);
--> statement-breakpoint
CREATE TABLE `instruction_task_secrets` (
  `step_id` text PRIMARY KEY NOT NULL,
  `answer_key_json` text NOT NULL,
  `private_rubric_json` text NOT NULL,
  `source_solution_text` text,
  FOREIGN KEY (`step_id`) REFERENCES `instruction_steps`(`id`) ON UPDATE no action ON DELETE cascade
);
