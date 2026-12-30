DROP INDEX `media_artwork_queue`;--> statement-breakpoint
CREATE INDEX `media_artwork_queue` ON `media_artwork` (`status`,`retry_after`);