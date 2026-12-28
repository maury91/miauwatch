jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import type { TraktPlay, WatchlistRef } from '@miauwatch/service-contracts';

import { StaleLayoutError } from '@services/media/episode-numbering.service';
import { ListService } from '@services/media/list.service';

import { TraktSyncService } from './trakt-sync.service';

const movie = (mediaId: number): WatchlistRef => ({ mediaType: 'movie', mediaId });

describe('TraktSyncService', () => {
  const dbHelper = createTestDatabase();
  afterEach(() => dbHelper.cleanup());

  const setupTest = async () => {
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
      getTraktPlays: jest.fn(async () => ({
        plays: trakt.plays.slice(0, 1),
        through: 5,
      })),
      acknowledgeTraktPlays: jest.fn(async () => {
        trakt.plays.shift();
      }),
      getTraktWatchlist: jest.fn(async () => ({
        items: trakt.items,
        previous: trakt.previous,
        revision: 'r',
      })),
      acknowledgeTraktWatchlist: jest.fn(async (_userId: string, revision: string) => {
        trakt.acknowledged.push(revision);
        trakt.previous = trakt.items;
      }),
    };
    const jobs = { enqueue: jest.fn().mockResolvedValue(undefined), enqueueBestEffort: jest.fn() };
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
      jobs as never
    );
    const connection = {
      subjectId: userId,
      lostAt: null as string | null,
      syncWatchlist: false,
      hasPlays: false,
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
      id,
      playable: { kind: 'episode', showMediaId: 9, seasonNumber: 1, episodeNumber },
      watchedAt: `2026-12-0${episodeNumber}T10:00:00.000Z`,
      sent: false,
    });
    trakt.plays = [play('1', 1), play('2', 2)];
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
    expect(events.map(event => event.playableKey)).toEqual(['e:9:2:4']);
    expect(lists.acknowledgeTraktPlays).toHaveBeenCalledTimes(2);
  });

  const episodePlay = (id: string, showMediaId: number): TraktPlay => ({
    id,
    playable: { kind: 'episode', showMediaId, seasonNumber: 1, episodeNumber: 1 },
    watchedAt: `2026-12-0${id}T10:00:00.000Z`,
    sent: false,
  });

  it('records what it can while the catalog is away, and the rest once it is back', async () => {
    const { database, userId, trakt, service, connection, importRef, lists } = await setupTest();
    connection.hasPlays = true;
    trakt.plays = [episodePlay('1', 8), episodePlay('2', 9)];
    lists.getTraktPlays.mockImplementation(async () => ({ plays: [...trakt.plays], through: 5 }));
    lists.acknowledgeTraktPlays.mockImplementation(async () => {
      trakt.plays = [];
    });
    const keys = async () =>
      (await database.getWatchEventRepository().findByUser(userId))
        .map(event => event.playableKey)
        .sort();
    importRef.mockImplementation(async ref => {
      if ((ref as { showMediaId: number }).showMediaId === 9) throw new Error('unavailable');
      return ref;
    });
    await service.sync();
    expect(await keys()).toEqual(['e:8:1:1']);
    expect(lists.acknowledgeTraktPlays).not.toHaveBeenCalled();
    importRef.mockImplementation(async ref => ref);
    await service.sync();
    expect(await keys()).toEqual(['e:8:1:1', 'e:9:1:1']);
    expect(lists.acknowledgeTraktPlays).toHaveBeenCalledTimes(1);
  });

  it('refreshes a show whose numbering is out of date once, and leaves out one without', async () => {
    const { database, userId, trakt, service, connection, importRef, lists, getTVShowByMediaId } =
      await setupTest();
    connection.hasPlays = true;
    trakt.plays = [episodePlay('1', 8), episodePlay('2', 8), episodePlay('3', 9)];
    lists.getTraktPlays.mockImplementation(async () => ({ plays: [...trakt.plays], through: 5 }));
    lists.acknowledgeTraktPlays.mockImplementation(async () => {
      trakt.plays = [];
    });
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
    expect(lists.acknowledgeTraktPlays).toHaveBeenCalledTimes(1);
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
