ALTER TABLE `atlas_layout_preferences` ADD `selected_route` text DEFAULT 'classic' NOT NULL;
--> statement-breakpoint
ALTER TABLE `atlas_layout_preferences` ADD `collapsed_region_ids_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `atlas_layout_preferences` ADD `reduced_motion` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `atlas_layout_preferences` ADD `focus_state_json` text DEFAULT '{"activeNodeId":null,"restoreTargetId":null,"transition":"spatial"}' NOT NULL;
