import { Progress } from '@entities/progress.entity';
import { WatchEvent } from '@entities/watch-event.entity';

import type { Migration } from './migration.types';

const BATCH_SIZE = 200;

/** Titles finished before every viewing was kept count as watched once, when they were finished. */
export const backfillWatchEvents: Migration = async ({ db, logger }) => {
  const finished = await db.getRepository(Progress).find({
    select: { id: true, userId: true, playableKey: true, updatedAt: true },
    where: { state: 'completed' },
  });
  if (!finished.length) return;
  const events = db.getRepository(WatchEvent);
  const key = (row: Pick<WatchEvent, 'playableKey' | 'userId'>) =>
    `${row.userId}\n${row.playableKey}`;
  // Run again after a crash, it adds only what is missing
  const present = new Set(
    (await events.find({ select: { id: true, userId: true, playableKey: true } })).map(key)
  );
  const missing = finished.filter(row => !present.has(key(row)));
  for (let start = 0; start < missing.length; start += BATCH_SIZE)
    await events.insert(
      missing.slice(start, start + BATCH_SIZE).map(({ userId, playableKey, updatedAt }) => ({
        userId,
        playableKey,
        watchedAt: updatedAt,
        origin: 'local' as const,
        externalId: null,
      }))
    );
  if (missing.length)
    logger.info('Migrations', `Recorded ${missing.length} finished titles in the watch history`);
};
