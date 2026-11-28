import { EpisodeSource } from '@entities/episode-source.entity';
import { fileNamesSpecialTitle } from '@services/source/episode-file-matcher';

import type { Migration } from './migration.types';

/**
 * Specials (season 0) were linked by number alone, and TMDB, IMDb and release groups number
 * them differently ("Gintama x Mameshiba - 01" for "Jump Festa 2005 Special"). Remove the links
 * whose file does not carry the special's title; the next search links by title as well.
 */
export const dropUntitledSpecialLinks: Migration = async ({ db, logger }) => {
  const repository = db.getRepository(EpisodeSource);
  const links = await repository.find({
    relations: { episode: { season: { tvShow: true } } },
  });
  const untitled = links.filter(link => {
    const season = link.episode?.season;
    if (!link.videoFilePath || !season) return false;
    const seasonNumber = link.episode.providerSeasonNumber ?? season.seasonNumber;
    return (
      fileNamesSpecialTitle(link.videoFilePath, seasonNumber, {
        episode: link.episode.name,
        show: season.tvShow?.name,
      }) === false
    );
  });
  if (!untitled.length) return;
  await repository.delete(untitled.map(link => link.id));
  logger.info('Migrations', `Removed ${untitled.length} special links lacking their title`);
};
