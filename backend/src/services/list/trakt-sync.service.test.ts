jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import type { TraktPlay, WatchlistRef } from '@miauwatch/service-contracts';

import { Notification } from '@entities/notification.entity';
import { StaleLayoutError } from '@services/media/episode-numbering.service';
import { ListService } from '@services/media/list.service';
import { NotificationService } from '@services/notifications/notification.service';

import { TraktSyncService } from './trakt-sync.service';

const movie = (mediaId: number): WatchlistRef => ({ mediaType: 'movie', mediaId });

describe('TraktSyncService', () => {
  const dbHelper = createTestDatabase();
  afterEach(() => dbHelper.cleanup());

  const setupTest = async (runsJobs = true) => {
    const database = await dbHelper.setupTestDatabase();
    const user = (email: string) =>
      database.getUserRepository().create({ email, passwordHash: 'hash' });
    const { id: userId } = await user('viewer@example.com');
    const { id: otherId } = await user('other@example.com');
    const trakt = {
      items: [] as WatchlistRef[],
      previous: null as WatchlistRef[] | null,
      plays: [] as TraktPlay[],
      acknowledged: [] as string[],
    };
    const lists = {
      isReady: () => true,
      getTraktConnections: jest.fn(),
      getTraktPlays: jest.fn(async (_userId: string, after: number) =>
        trakt.plays.filter(({ seq }) => seq > after).slice(0, 2)
      ),
      acknowledgeTraktPlays: jest.fn(async (_userId: string, seqs: number[]) => {
        trakt.plays = trakt.plays.filter(({ seq }) => !seqs.includes(seq));
      }),
      syncWatchlist: jest.fn(),
      getTraktWatchlist: jest.fn(async () => ({
        items: trakt.items,
        previous: trakt.previous,
        revision: 'r',
      })),
      claimTraktWatchlist: jest.fn().mockResolvedValue(true),
      acknowledgeTraktWatchlist: jest.fn(async (_userId: string, revision: string) => {
        trakt.acknowledged.push(revision);
        trakt.previous = trakt.items;
      }),
    };
    const jobs = {
      enqueue: jest.fn().mockResolvedValue(undefined),
      enqueueBestEffort: jest.fn(),
      isPending: jest.fn().mockResolvedValue(false),
    };
    const catalog = { getMovie: jest.fn(), ensureBackdropFocus: jest.fn() };
    const watchlists = new ListService(database, catalog as never, lists as never, jobs as never);
    const importRef = jest.fn(async (ref: unknown) => ref);
    const layoutVersion = jest.fn(async (): Promise<string | null> => null);
    const getTVShowByMediaId = jest.fn().mockResolvedValue(null);
    const service = new TraktSyncService(
      lists as never,
      watchlists,
      database.getWatchEventRepository(),
      { importRef, layoutVersion } as never,
      { getTVShowByMediaId },
      new NotificationService(database),
      runsJobs ? (jobs as never) : null
    );
    const connection = {
      subjectId: userId,
      lostAt: null as string | null,
      syncWatchlist: false,
      hasPlays: false,
      importing: false,
    };
    lists.getTraktConnections.mockResolvedValue([connection]);
    return {
      database,
      userId,
      otherId,
      trakt,
      lists,
      jobs,
      watchlists,
      importRef,
      layoutVersion,
      getTVShowByMediaId,
      service,
      connection,
      saved: async (ids: number[]) => {
        const result = [];
        for (const id of ids)
          if (await watchlists.getWatchlistMembership(userId, 'movie', id)) result.push(id);
        return result;
      },
    };
  };

  it('takes over plays in batches, and acknowledges them once recorded', async () => {
    const { database, userId, trakt, service, connection, importRef, lists } = await setupTest();
    connection.hasPlays = true;
    const play = (id: string, episodeNumber: number): TraktPlay => ({
      seq: Number(id),
      id,
      playable: { kind: 'episode', showMediaId: 9, seasonNumber: 1, episodeNumber },
      watchedAt: `2026-12-0${episodeNumber}T10:00:00.000Z`,
      sent: false,
    });
    trakt.plays = [play('1', 1), play('2', 2), play('3', 3)];
    // The catalog numbers the first one otherwise, and has none for the second
    importRef
      .mockResolvedValueOnce({
        kind: 'episode',
        showMediaId: 9,
        seasonNumber: 2,
        episodeNumber: 4,
      })
      .mockResolvedValueOnce(null);
    await service.sync();
    const events = await database.getWatchEventRepository().findByUser(userId);
    expect(events.map(event => event.playableKey)).toEqual(['e:9:2:4', 'e:9:1:3']);
    expect(lists.acknowledgeTraktPlays.mock.calls).toEqual([
      [userId, [1, 2]],
      [userId, [3]],
    ]);
  });

  const episodePlay = (id: string, showMediaId: number): TraktPlay => ({
    seq: Number(id),
    id,
    playable: { kind: 'episode', showMediaId, seasonNumber: 1, episodeNumber: 1 },
    watchedAt: `2026-12-0${id}T10:00:00.000Z`,
    sent: false,
  });

  it('records what it can while the catalog is away, and the rest once it is back', async () => {
    const { database, userId, trakt, service, connection, importRef } = await setupTest();
    connection.hasPlays = true;
    // The one that can't be told comes first, and holds up neither its batch nor the next
    trakt.plays = [episodePlay('1', 9), episodePlay('2', 8), episodePlay('3', 8)];
    const keys = async () =>
      (await database.getWatchEventRepository().findByUser(userId))
        .map(event => event.playableKey)
        .sort();
    importRef.mockImplementation(async ref => {
      if ((ref as { showMediaId: number }).showMediaId === 9) throw new Error('unavailable');
      return ref;
    });
    await service.sync();
    expect(await keys()).toEqual(['e:8:1:1', 'e:8:1:1']);
    expect(trakt.plays.map(({ id }) => id)).toEqual(['1']);
    importRef.mockImplementation(async ref => ref);
    await service.sync();
    expect(await keys()).toEqual(['e:8:1:1', 'e:8:1:1', 'e:9:1:1']);
    expect(trakt.plays).toEqual([]);
  });

  it('refreshes a show whose numbering is out of date once, and leaves out one without', async () => {
    const { database, userId, trakt, service, connection, importRef, getTVShowByMediaId } =
      await setupTest();
    connection.hasPlays = true;
    trakt.plays = [episodePlay('1', 8), episodePlay('2', 8), episodePlay('3', 9)];
    const refreshed = new Set<number>();
    getTVShowByMediaId.mockImplementation(async (id: number) => {
      if (id === 8) refreshed.add(id);
      return null;
    });
    importRef.mockImplementation(async ref => {
      if (!refreshed.has((ref as { showMediaId: number }).showMediaId))
        throw new StaleLayoutError('out of date');
      return ref;
    });
    await service.sync();
    expect(getTVShowByMediaId.mock.calls).toEqual([[8], [9]]);
    const events = await database.getWatchEventRepository().findByUser(userId);
    expect(events.map(event => event.playableKey)).toEqual(['e:8:1:1', 'e:8:1:1']);
    // The one without a show in the catalog is done with, too
    expect(trakt.plays).toEqual([]);
  });

  it.each(['a layout still being replaced', 'a show renumbered meanwhile'])(
    'keeps the plays for next time with %s',
    async reason => {
      const { database, userId, trakt, service, connection, lists, ...mocks } = await setupTest();
      connection.hasPlays = true;
      trakt.plays = [episodePlay('1', 8)];
      const stored = () => database.getWatchEventRepository().findByUser(userId);
      if (reason === 'a show renumbered meanwhile')
        // What the plays were translated with; the show follows another one when they are recorded
        mocks.layoutVersion.mockResolvedValueOnce('old');
      else {
        mocks.getTVShowByMediaId.mockResolvedValue({ local: {}, detail: {} });
        mocks.importRef
          .mockRejectedValueOnce(new StaleLayoutError('out of date'))
          .mockRejectedValueOnce(new StaleLayoutError('out of date'));
      }
      await service.sync();
      expect(await stored()).toEqual([]);
      expect(lists.acknowledgeTraktPlays).not.toHaveBeenCalled();
      await service.sync();
      expect((await stored()).map(event => event.playableKey)).toEqual(['e:8:1:1']);
      expect(lists.acknowledgeTraktPlays).toHaveBeenCalledTimes(1);
    }
  );

  it('says when something changed, and when a sync that was asked for ended', async () => {
    const { trakt, service, connection, userId } = await setupTest();
    const synced = jest.fn();
    const stop = service.onSynced(synced);
    connection.syncWatchlist = true;
    trakt.items = [movie(2)];
    await service.sync();
    expect(synced.mock.calls).toEqual([[userId]]);
    await service.sync();
    expect(synced).toHaveBeenCalledTimes(1);
    await service.sync(userId);
    expect(synced).toHaveBeenCalledTimes(2);
    stop();
    await service.sync(userId);
    expect(synced).toHaveBeenCalledTimes(2);
  });

  it('only adds the first time, then follows what was added and removed on Trakt', async () => {
    const { trakt, service, connection, watchlists, userId, saved, jobs } = await setupTest();
    connection.syncWatchlist = true;
    await watchlists.addToWatchlist(userId, 'movie', 1);
    jobs.enqueue.mockClear();
    trakt.items = [movie(2), movie(3)];
    await service.sync();
    expect(await saved([1, 2, 3])).toEqual([1, 2, 3]);

    trakt.items = [movie(3), movie(4)];
    await service.sync();
    // 1 was never on Trakt, so nobody removed it there
    expect(await saved([1, 2, 3, 4])).toEqual([1, 3, 4]);
    // Nothing of this goes back to Trakt
    expect(jobs.enqueue).not.toHaveBeenCalled();
    expect(trakt.acknowledged.length).toBe(2);
  });

  it('sends a removal again that Trakt missed, instead of adding the title back', async () => {
    const { trakt, service, connection, watchlists, userId, saved, jobs } = await setupTest();
    connection.syncWatchlist = true;
    trakt.items = [movie(2)];
    await service.sync();
    await watchlists.removeFromWatchlist(userId, 'movie', 2);
    jobs.enqueue.mockClear();
    await service.sync();
    expect(await saved([2])).toEqual([]);
    expect(jobs.enqueue).toHaveBeenCalledWith(
      'watchlist.sync',
      `watchlist-sync:${userId}:movie:2`,
      expect.anything(),
      expect.anything()
    );
  });

  it('keeps what the user changes while Trakt answers', async () => {
    const { trakt, service, connection, watchlists, userId, saved, lists } = await setupTest();
    connection.syncWatchlist = true;
    trakt.items = [movie(2)];
    await service.sync();
    trakt.items = [];
    await watchlists.removeFromWatchlist(userId, 'movie', 2);
    lists.getTraktWatchlist.mockImplementationOnce(async () => {
      await watchlists.addToWatchlist(userId, 'movie', 2);
      return { items: [], previous: [movie(2)], revision: 'r' };
    });
    await service.sync();
    expect(await saved([2])).toEqual([2]);
  });

  it('keeps a title removed and added again, or the reverse, while Trakt answers', async () => {
    const { trakt, service, connection, watchlists, userId, saved, lists } = await setupTest();
    connection.syncWatchlist = true;
    trakt.items = [movie(2)];
    await service.sync();
    lists.getTraktWatchlist.mockImplementationOnce(async () => {
      await watchlists.removeFromWatchlist(userId, 'movie', 2);
      await watchlists.addToWatchlist(userId, 'movie', 2);
      await watchlists.addToWatchlist(userId, 'movie', 3);
      await watchlists.removeFromWatchlist(userId, 'movie', 3);
      return { items: [movie(3)], previous: [movie(2)], revision: 'r' };
    });
    await service.sync();
    expect(await saved([2, 3])).toEqual([2]);
  });

  it('keeps a change that still waits to be sent to Trakt, or is sent while it answers', async () => {
    const { trakt, service, connection, watchlists, userId, saved, jobs, lists } =
      await setupTest();
    connection.syncWatchlist = true;
    trakt.items = [movie(1), movie(2)];
    await service.sync();
    // Both were removed at Trakt; here, one was added again and the other is being
    trakt.items = [];
    jobs.isPending.mockImplementation(async (_type: string, key: string) => key.endsWith(':1'));
    lists.syncWatchlist.mockResolvedValue(undefined);
    lists.getTraktWatchlist.mockImplementationOnce(async () => {
      await watchlists.exportWatchlistChange(userId, 'movie', 2);
      return { items: [], previous: [movie(1), movie(2)], revision: 'r' };
    });
    await service.sync();
    expect(await saved([1, 2])).toEqual([1, 2]);
    expect(jobs.isPending).toHaveBeenCalledWith(
      'watchlist.sync',
      `watchlist-sync:${userId}:movie:1`
    );
  });

  it('tells of the titles taken over before a failure', async () => {
    const { database, trakt, service, connection, userId, saved, lists } = await setupTest();
    const synced = jest.fn();
    service.onSynced(synced);
    connection.syncWatchlist = true;
    trakt.items = [movie(1), movie(2)];
    const repository = database.getMediaListRepository();
    const addItem = repository.addItem.bind(repository);
    jest.spyOn(repository, 'addItem').mockImplementation(async (list, generation, item) => {
      if (item.mediaId === 2) throw new Error('disk full');
      return addItem(list, generation, item);
    });
    await service.sync();
    expect(await saved([1, 2])).toEqual([1]);
    expect(synced.mock.calls).toEqual([[userId]]);
    expect(lists.acknowledgeTraktWatchlist).not.toHaveBeenCalled();
  });

  it('records a play once when two syncs of a user overlap', async () => {
    const { database, userId, trakt, service, connection, importRef } = await setupTest();
    connection.hasPlays = true;
    trakt.plays = [episodePlay('1', 8), episodePlay('2', 8)];
    // Both have read the plays before either records them
    let arrived = 0;
    let release = () => {};
    const both = new Promise<void>(resolve => (release = resolve));
    importRef.mockImplementation(async ref => {
      if (++arrived === 4) release();
      await both;
      return ref;
    });
    await Promise.all([service.sync(userId), service.sync(userId)]);
    expect(arrived).toBe(4);
    const events = await database.getWatchEventRepository().findByUser(userId);
    expect(events.map(event => event.externalId)).toEqual(['1', '2']);
    expect(trakt.plays).toEqual([]);
  });

  it('takes nothing over from a watchlist that no longer stands', async () => {
    const { trakt, service, connection, userId, saved, lists } = await setupTest();
    connection.syncWatchlist = true;
    trakt.items = [movie(1), movie(2)];
    await service.sync();
    trakt.items = [movie(2), movie(3)];
    lists.acknowledgeTraktWatchlist.mockClear();
    lists.claimTraktWatchlist.mockResolvedValueOnce(false);
    await service.sync();
    expect(lists.claimTraktWatchlist).toHaveBeenLastCalledWith(userId, 'r', [movie(1)]);
    expect(await saved([1, 2, 3])).toEqual([1, 2]);
    expect(lists.acknowledgeTraktWatchlist).not.toHaveBeenCalled();
    await service.sync();
    expect(await saved([1, 2, 3])).toEqual([2, 3]);
  });

  it('removes the next time what a failure left', async () => {
    const { database, trakt, service, connection, saved, lists } = await setupTest();
    connection.syncWatchlist = true;
    trakt.items = [movie(1), movie(2)];
    await service.sync();
    trakt.items = [];
    lists.acknowledgeTraktWatchlist.mockClear();
    const repository = database.getMediaListRepository();
    const removeItem = repository.removeItem.bind(repository);
    const failing = jest
      .spyOn(repository, 'removeItem')
      .mockImplementation(async (list, generation, item) => {
        if (item.mediaId === 2) throw new Error('disk full');
        return removeItem(list, generation, item);
      });
    await service.sync();
    expect(await saved([1, 2])).toEqual([2]);
    expect(lists.acknowledgeTraktWatchlist).not.toHaveBeenCalled();
    failing.mockRestore();
    await service.sync();
    expect(await saved([1, 2])).toEqual([]);
    expect(lists.acknowledgeTraktWatchlist).toHaveBeenCalledTimes(1);
  });

  it('records no plays that were dropped while they were translated', async () => {
    const { database, userId, trakt, service, connection, importRef } = await setupTest();
    connection.hasPlays = true;
    trakt.plays = [episodePlay('1', 8), { ...episodePlay('2', 8), sent: true }];
    importRef.mockImplementation(async ref => {
      // Importing was turned off
      trakt.plays = trakt.plays.filter(({ sent }) => sent);
      return ref;
    });
    await service.sync();
    const events = await database.getWatchEventRepository().findByUser(userId);
    expect(events.map(event => event.externalId)).toEqual(['2']);
    expect(trakt.plays).toEqual([]);
  });

  it('tells a user once each time the connection is lost', async () => {
    const { database, service, connection, userId } = await setupTest();
    connection.lostAt = '2026-12-10T10:00:00.000Z';
    await service.sync();
    await service.sync();
    connection.lostAt = '2026-12-12T10:00:00.000Z';
    await service.sync();
    const rows = await database.getRepository(Notification).find();
    expect(rows.map(row => [row.userId, row.type])).toEqual([
      [userId, 'trakt_reconnect'],
      [userId, 'trakt_reconnect'],
    ]);
  });

  it('looks again while the history that was asked for is still being read', async () => {
    const { service, connection, userId, jobs, trakt, lists } = await setupTest();
    const synced = jest.fn();
    service.onSynced(synced);
    Object.assign(connection, { importing: true, syncWatchlist: true });
    await service.sync(userId);
    expect(synced).not.toHaveBeenCalled();
    expect(jobs.enqueueBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `trakt:${userId}:1`,
        payload: { subjectId: userId, attempt: 1 },
      })
    );
    Object.assign(connection, { importing: false, hasPlays: true });
    trakt.plays = [episodePlay('1', 8)];
    await service.sync(userId, 1);
    expect(synced).toHaveBeenCalledTimes(1);
    expect(jobs.enqueueBestEffort).toHaveBeenCalledTimes(1);
    expect(lists.getTraktWatchlist).toHaveBeenCalledTimes(1);
    // The scheduled one is due again anyway, and one that takes too long is left to it
    connection.importing = true;
    await service.sync();
    await service.sync(userId, 20);
    expect(jobs.enqueueBestEffort).toHaveBeenCalledTimes(1);
  });

  it('does what was asked for itself while nobody runs background jobs', async () => {
    const { service, userId, jobs, lists } = await setupTest(false);
    jest.useFakeTimers();
    try {
      service.request(userId);
      service.request(userId);
      jest.advanceTimersByTime(15_000);
    } finally {
      jest.useRealTimers();
    }
    expect(lists.getTraktConnections).toHaveBeenCalledTimes(1);
    expect(jobs.enqueueBestEffort).not.toHaveBeenCalled();
  });

  it("goes on with the others after one user's failure, and does nothing with an old service", async () => {
    const { service, connection, otherId, lists, trakt } = await setupTest();
    connection.syncWatchlist = true;
    const synced = jest.fn();
    service.onSynced(synced);
    lists.getTraktWatchlist.mockRejectedValueOnce(new Error('Trakt is down'));
    lists.getTraktConnections.mockResolvedValue([
      connection,
      { ...connection, subjectId: otherId, hasPlays: true },
    ]);
    trakt.plays = [
      {
        seq: 1,
        id: '1',
        playable: { kind: 'movie', mediaId: 7 },
        watchedAt: '2026-12-01T10:00:00.000Z',
        sent: false,
      },
    ];
    await service.sync();
    expect(synced.mock.calls).toEqual([[otherId]]);
    lists.getTraktConnections.mockResolvedValue(null);
    await expect(service.sync()).resolves.toBeUndefined();
  });
});
