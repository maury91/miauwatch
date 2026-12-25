import type { Migration } from './migration.types';

/**
 * Dutch dubs named "NL gesproken", "NL Audio" or "EN NL" were estimated without Dutch audio:
 * have the torrents that name Dutch estimated again. Direct links aren't: their stored file name
 * can lack languages the provider gave, and the next search refreshes them.
 */
export const reestimateDutchAudio: Migration = async ({ db, logger }) => {
  const count = await db.getContentSourceRepository().forgetMissedDutchEstimates();
  if (count) logger.info('Migrations', `Estimating the audio of ${count} Dutch releases again`);
};
