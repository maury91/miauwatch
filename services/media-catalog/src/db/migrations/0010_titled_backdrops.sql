ALTER TABLE `media_artwork` ADD `titled_backdrops` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `movies` ADD `titled_backdrops` text;--> statement-breakpoint
ALTER TABLE `tv_shows` ADD `titled_backdrops` text;