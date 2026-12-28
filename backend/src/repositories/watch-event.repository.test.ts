jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';

import { backfillWatchEvents } from '@database/migrations/backfill-watch-events.migration';
import { WatchEvent } from '@entities/watch-event.entity';
import type { ProgressUpdate } from '@repositories/progress.repository';

const MINUTE = 60_000;
const START = new Date('2026-12-01T20:00:00.000Z');
const MOVIE = 'm:7';

describe('WatchEventRepository', () => {
  const dbHelper = createTestDatabase();

  afterEach(async () => {
    jest.useRealTimers();
    await dbHelper.cleanup();
  });

  const setupTest = async () => {
    const database = await dbHelper.setupTestDatabase();
    const { id: userId } = await database
      .getUserRepository()
      .create({ email: 'viewer@example.com', passwordHash: 'hash' });
    const events = database.getWatchEventRepository();
    // Only now: TypeORM compares column types with the Date it finds
    jest.useFakeTimers({ now: START });
    return {
      database,
      userId,
      events,
      report: (state: ProgressUpdate['state'], minutesLater = 0) => {
        jest.setSystemTime(START.getTime() + minutesLater * MINUTE);
        return database.getProgressRepository().upsert(userId, {
          playable: { kind: 'movie', mediaId: 7 },
          positionSeconds: 100,
          durationSeconds: 100 * 60,
          state,
        });
      },
      stored: async () =>
        (await events.findByUser(userId)).map(({ watchedAt, origin, externalId }) => [
          (watchedAt.getTime() - START.getTime()) / MINUTE,
          origin,
          externalId,
        ]),
      play: (id: string, minutesLater: number, sent = false) => ({
        id,
        playableKey: MOVIE,
        watchedAt: new Date(START.getTime() + minutesLater * MINUTE),
        sent,
      }),
    };
  };

  it('keeps one event for each viewing, however often it is reported', async () => {
    const { report, stored } = await setupTest();
    await report('playing');
    expect(await stored()).toEqual([]);
    await report('completed', 1);
    await report('completed', 2);
    // Back into the credits and out again
    await report('playing', 3);
    await report('completed', 20);
    expect(await stored()).toEqual([[1, 'local', null]]);
    // Watched again the next day
    await report('playing', 24 * 60);
    await report('completed', 26 * 60);
    expect((await stored()).length).toBe(2);
  });

  it('names what was watched only in encrypted form', async () => {
    const { report, database } = await setupTest();
    await report('completed');
    const [row] = await database.getRepository(WatchEvent).query('SELECT k FROM watch_event');
    expect(row.k).not.toContain(MOVIE);
  });

  it('recognizes a viewing that comes back from Trakt, and keeps a rewatch', async () => {
    const { report, stored, events, userId, play } = await setupTest();
    await report('completed');
    // Sent from here, then found in the history with the time Trakt gave it, hours later
    await events.importPlays(userId, [play('11', 0, true)]);
    await events.importPlays(userId, [play('11', 180), play('12', 1_500)]);
    await events.importPlays(userId, [play('12', 1_500)]);
    expect(await stored()).toEqual([
      [0, 'local', '11'],
      [1_500, 'trakt', '12'],
    ]);
  });

  it('matches by time a viewing Trakt gave no id for', async () => {
    const { report, stored, events, userId, play } = await setupTest();
    await report('completed');
    await events.importPlays(userId, [play('21', 60), play('22', 3)]);
    expect(await stored()).toEqual([
      [0, 'local', '22'],
      [60, 'trakt', '21'],
    ]);
  });

  it('pairs every play it can when one is near two viewings', async () => {
    const { database, stored, events, userId, play } = await setupTest();
    for (const minutes of [0, 12])
      await events.recordLocal(
        database.getRepository(WatchEvent).manager,
        userId,
        MOVIE,
        20 * 60,
        play('', minutes).watchedAt
      );
    await events.importPlays(userId, [play('31', 9), play('32', 21)]);
    expect(await stored()).toEqual([
      [0, 'local', '31'],
      [12, 'local', '32'],
    ]);
  });

  it('keeps one event for a play delivered twice, as sent from here and from the history', async () => {
    const { stored, events, userId, play } = await setupTest();
    await events.importPlays(userId, [play('41', 0, true), play('41', 180)]);
    await events.importPlays(userId, [play('41', 180)]);
    expect(await stored()).toEqual([[0, 'local', '41']]);
  });

  it('takes a full batch', async () => {
    const { stored, events, userId, play } = await setupTest();
    const batch = Array.from({ length: 1_000 }, (_, index) => ({
      ...play(String(index), index * 60),
      playableKey: `m:${index}`,
    }));
    expect((await events.importPlays(userId, batch)).size).toBe(0);
    expect((await stored()).length).toBe(1_000);
  });

  it('counts titles finished before as watched once, also when it runs again', async () => {
    const { database, report, stored } = await setupTest();
    await report('completed', 5);
    await database.getRepository(WatchEvent).clear();
    const context = { db: database, logger: { info: jest.fn() } as never };
    await backfillWatchEvents(context);
    await backfillWatchEvents(context);
    expect(await stored()).toEqual([[5, 'local', null]]);
  });
});
