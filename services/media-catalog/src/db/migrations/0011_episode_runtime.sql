-- Each episode's length in minutes. TMDB's answers are cached, so existing episodes take theirs
-- from there; the rest get it when their season is next refreshed.
ALTER TABLE `episodes` ADD `runtime` integer;--> statement-breakpoint
CREATE TEMP TABLE `cached_runtime` AS
SELECT json_extract(e.value, '$.id') AS `media_id`, max(json_extract(e.value, '$.runtime')) AS `runtime`
FROM `api_cache` AS c, json_each(CASE WHEN json_valid(c.value) THEN c.value ELSE '{}' END, '$.episodes') AS e
WHERE c.key >= 'tmdb:v1:season:' AND c.key < 'tmdb:v1:season;'
	AND json_extract(e.value, '$.runtime') > 0
GROUP BY 1;--> statement-breakpoint
UPDATE `episodes` SET `runtime` = r.runtime
FROM `cached_runtime` AS r WHERE r.media_id = `episodes`.`media_id`;--> statement-breakpoint
DROP TABLE `cached_runtime`;--> statement-breakpoint
-- Shows TMDB gives no length: their latest episode's, as a refresh now stores.
UPDATE `tv_shows` SET `episode_run_time` = json_array(json_extract(c.value, '$.last_episode_to_air.runtime'))
FROM `api_cache` AS c
WHERE `tv_shows`.`episode_run_time` = '[]'
	AND c.key >= 'tmdb:v1:tv:' || `tv_shows`.`media_id` || ':'
	AND c.key < 'tmdb:v1:tv:' || `tv_shows`.`media_id` || ';'
	AND json_extract(CASE WHEN json_valid(c.value) THEN c.value ELSE '{}' END, '$.last_episode_to_air.runtime') > 0;
