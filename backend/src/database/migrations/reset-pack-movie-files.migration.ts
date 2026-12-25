import parseTorrent from 'parse-torrent';
import { In, IsNull, Not } from 'typeorm';

import { ContentSource } from '@entities/content-source.entity';
import { MovieSource } from '@entities/movie-source.entity';
import { packedFilms } from '@services/source/movie-file-matcher';

import type { Migration } from './migration.types';

/**
 * A movie linked to a pack of films was given the pack's largest file, often another film
 * ("Goblet of Fire" for "Chamber of Secrets"), and the choice was stored. Forget the choices made
 * in packs, so the next playback finds the movie's own file. A source whose file list isn't stored
 * is taken for a pack when several movies are linked to it.
 */
export const resetPackMovieFiles: Migration = async ({ db, logger }) => {
  const links = db.getRepository(MovieSource);
  const chosen = await links.find({
    where: { videoFilePath: Not(IsNull()) },
    select: ['id', 'sourceId'],
  });
  const verdicts = new Map<number, boolean>();
  const isPack = async (sourceId: number): Promise<boolean> => {
    const source = await db.getRepository(ContentSource).findOne({
      where: { id: sourceId },
      select: ['id', 'file', 'transport'],
    });
    if (!source || source.transport === 'http') return false;
    const files = source.file
      ? await parseTorrent(source.file).then(
          torrent => torrent.files ?? [],
          () => []
        )
      : [];
    if (files.length) return packedFilms(files) !== null;
    return (await links.countBy({ sourceId })) > 1;
  };
  const wrong: number[] = [];
  for (const { id, sourceId } of chosen) {
    let pack = verdicts.get(sourceId);
    if (pack === undefined) {
      pack = await isPack(sourceId);
      verdicts.set(sourceId, pack);
    }
    if (pack) wrong.push(id);
  }
  for (let start = 0; start < wrong.length; start += 500)
    await links.update({ id: In(wrong.slice(start, start + 500)) }, { videoFilePath: null });
  if (wrong.length)
    logger.info('Migrations', `Forgot the files chosen for ${wrong.length} movies in film packs`);
};
