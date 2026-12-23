import type { Migration } from './migration.types';

/**
 * A direct link that names its audio was also taken to have the original one, as a dub's torrent
 * does: drop the English assumed after the named languages. A link that named English itself gets
 * it back from the next search.
 */
export const dropAssumedDirectAudio: Migration = async ({ db, logger }) => {
  const count = await db.getContentSourceRepository().dropAssumedDirectAudio();
  if (count) logger.info('Migrations', `Corrected the estimated audio of ${count} direct links`);
};
