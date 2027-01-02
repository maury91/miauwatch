import type { StorageItem } from '@miauwatch/service-contracts';

import type { ContentSource } from '@entities/content-source.entity';
import type { TitleDone } from '@repositories/title-engagement.repository';

import { type DownloadActivity, StorageCleanupService } from './storage-cleanup.service';

jest.mock('@logger');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const GRACE = 3 * DAY;
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();

const item = (sourceId: number, overrides: Partial<StorageItem> = {}): StorageItem => ({
  sourceId,
  requestedFiles: [],
  allocatedBytes: 1000,
  reservedBytes: 0,
  downloaded: 10_000,
  activeStreams: 0,
  activity: 'local_only',
  videoComplete: true,
  torrentLoaded: false,
  seedEndsAt: null,
  lastActiveAt: daysAgo(10),
  claimKinds: [],
  ...overrides,
});

const source = (
  id: number,
  titles: { movies?: number[]; episodes?: number[] },
  overrides: Partial<ContentSource> = {}
) =>
  ({
    id,
    streamingScore: 0,
    lastPlayedOn: null,
    movies: (titles.movies ?? []).map(movieId => ({ movieId })),
    episodes: (titles.episodes ?? []).map(episodeId => ({ episodeId })),
    ...overrides,
  }) as unknown as ContentSource;

const service = (
  items: StorageItem[] = [],
  sources: ContentSource[] = [],
  config: Record<string, unknown> = {},
  activity: Partial<DownloadActivity> = {},
  kept: Map<number, number> = new Map(),
  done: Map<string, TitleDone> = new Map(),
  space: { chargedBytes?: number; storageTargetBytes?: number } = {}
) => {
  const mediaLoadClient = {
    getInventory: jest.fn().mockResolvedValue({ items, ...space }),
    trimStorage: jest.fn().mockResolvedValue(0),
    removeStorageWithResult: jest.fn().mockResolvedValue({ status: 'removed', bytes: 1000 }),
  };
  const contentSources = { findWithMedia: jest.fn().mockResolvedValue(sources) };
  const titleEngagement = {
    findDone: jest.fn().mockResolvedValue(done),
    findLastPlayed: jest.fn().mockResolvedValue(activity.lastPlayed ?? new Map()),
    findWatchlisted: jest.fn().mockResolvedValue(activity.watchlisted ?? new Set()),
  };
  const grants = {
    findLatestBySource: jest.fn().mockResolvedValue(activity.lastGranted ?? new Map()),
  };
  return {
    mediaLoadClient,
    titleEngagement,
    grants,
    storage: new StorageCleanupService({
      contentSources,
      grants,
      titleEngagement,
      library: { countProfilesBySource: async () => kept },
      mediaLoadClient: mediaLoadClient as never,
      config: { get: (key: string) => config[key] } as never,
    }),
  };
};

describe('StorageCleanupService duplicates', () => {
  const surplus = (items: StorageItem[], sources: ContentSource[]) =>
    service().storage.findSurplusCopies(items, sources, GRACE, NOW);

  it('keeps the copy played last and drops the others of the same movie', async () => {
    expect(
      surplus(
        [item(1), item(2), item(3, { videoComplete: false, activity: 'inactive' })],
        [
          source(1, { movies: [10] }, { lastPlayedOn: '2026-11-01', streamingScore: 900 }),
          source(2, { movies: [10] }, { lastPlayedOn: '2026-12-01', streamingScore: 100 }),
          source(3, { movies: [10] }),
        ]
      ).sort()
    ).toEqual([1, 3]);
  });

  it('keeps every copy of a title with none complete, and copies of other titles', () => {
    expect(
      surplus(
        [item(1, { videoComplete: false }), item(2, { videoComplete: false }), item(3), item(4)],
        [
          source(1, { movies: [10] }),
          source(2, { movies: [10] }),
          source(3, { movies: [11] }),
          source(4, { episodes: [20] }),
        ]
      )
    ).toEqual([]);
  });

  it('without plays, keeps the copy used last, then the best ranked', () => {
    expect(
      surplus(
        [item(1, { lastActiveAt: daysAgo(5) }), item(2, { lastActiveAt: daysAgo(4) })],
        [source(1, { movies: [10] }, { streamingScore: 900 }), source(2, { movies: [10] })]
      )
    ).toEqual([1]);
    expect(
      surplus(
        [item(1), item(2)],
        [source(1, { movies: [10] }, { streamingScore: 900 }), source(2, { movies: [10] })]
      )
    ).toEqual([2]);
  });

  it('a complete season pack does not stand in for its episodes', () => {
    // The pack was played last, but its complete video may be another episode's file.
    expect(
      surplus(
        [item(1), item(2)],
        [
          source(1, { episodes: [20, 21] }, { lastPlayedOn: '2026-12-09' }),
          source(2, { episodes: [20] }, { lastPlayedOn: '2026-12-01' }),
        ]
      )
    ).toEqual([]);
  });

  it("keeps a title's own complete copy over a pack played later", () => {
    expect(
      surplus(
        [item(1), item(2), item(3)],
        [
          source(1, { episodes: [20, 21] }, { lastPlayedOn: '2026-12-09' }),
          source(2, { episodes: [20] }, { lastPlayedOn: '2026-12-05' }),
          source(3, { episodes: [20] }, { lastPlayedOn: '2026-12-01' }),
        ]
      )
    ).toEqual([3]);
  });

  it('keeps a season pack that is the only copy of one of its episodes', () => {
    const items = [item(1), item(2), item(3)];
    // Source 1 holds episodes 20 and 21; 2 and 3 are single episodes, 21 only in source 1.
    const sources = [
      source(1, { episodes: [20, 21] }),
      source(2, { episodes: [20] }, { lastPlayedOn: '2026-12-09' }),
      source(3, { episodes: [22] }),
    ];
    expect(surplus(items, sources)).toEqual([]);
    // Once 21 has another copy played later, the pack is surplus.
    expect(
      surplus(
        [...items, item(4)],
        [...sources, source(4, { episodes: [21] }, { lastPlayedOn: '2026-12-09' })]
      )
    ).toEqual([1]);
  });

  it('waits for a surplus copy to sit unused, unclaimed and unplayed', () => {
    const sources = [
      source(1, { movies: [10] }),
      source(2, { movies: [10] }, { lastPlayedOn: '2026-12-01' }),
    ];
    const keeper = item(2);
    expect(surplus([item(1, { lastActiveAt: daysAgo(1) }), keeper], sources)).toEqual([]);
    expect(surplus([item(1, { activeStreams: 1 }), keeper], sources)).toEqual([]);
    expect(surplus([item(1, { claimKinds: ['prefetch'] }), keeper], sources)).toEqual([]);
    expect(surplus([item(1, { claimKinds: ['watched', 'warmup'] }), keeper], sources)).toEqual([]);
    // Someone watched it or wants it: the copy kept for the title serves them.
    expect(surplus([item(1, { claimKinds: ['watched', 'watchlist'] }), keeper], sources)).toEqual([
      1,
    ]);
    // A media-load too old to report claims or last use.
    expect(surplus([item(1, { lastActiveAt: undefined }), keeper], sources)).toEqual([]);
    expect(surplus([item(1, { claimKinds: undefined }), keeper], sources)).toEqual([]);
    expect(surplus([item(1, { lastActiveAt: null }), keeper], sources)).toEqual([1]);
  });

  it('never removes a download of no known title', () => {
    expect(surplus([item(1), item(2)], [source(2, { movies: [10] })])).toEqual([]);
  });

  it('removes the surplus copies after the configured grace', async () => {
    const items = [item(1, { lastActiveAt: daysAgo(2) }), item(2), item(3)];
    const sources = [
      source(1, { movies: [10] }),
      source(2, { movies: [10] }),
      source(3, { movies: [10] }, { lastPlayedOn: '2026-12-09' }),
    ];
    const { storage, mediaLoadClient } = service(items, sources, {
      DUPLICATE_DOWNLOAD_GRACE: DAY,
    });
    mediaLoadClient.removeStorageWithResult.mockImplementation(async (sourceId: number) =>
      sourceId === 1 ? { status: 'active_playback' } : { status: 'removed', bytes: 1000 }
    );

    expect((await storage.cleanup(NOW)).duplicates).toEqual({ removed: 1, bytes: 1000 });
    expect(mediaLoadClient.removeStorageWithResult.mock.calls.map(([id]) => id).sort()).toEqual([
      1, 2,
    ]);
  });
});

describe('StorageCleanupService and what profiles keep', () => {
  it('keeps a surplus copy a profile keeps', async () => {
    const { storage, mediaLoadClient } = service(
      [item(1), item(2)],
      [source(1, { movies: [10] }), source(2, { movies: [10] }, { lastPlayedOn: '2026-12-09' })],
      { DUPLICATE_DOWNLOAD_GRACE: DAY },
      {},
      new Map([[1, 1]])
    );
    expect((await storage.cleanup(NOW)).duplicates).toEqual({ removed: 0, bytes: 0 });
    expect(mediaLoadClient.removeStorageWithResult).not.toHaveBeenCalled();
  });
});

describe('StorageCleanupService done with', () => {
  const LIMITS = { watchedMs: 2 * DAY, barelyMs: 2 * DAY };
  /** Days since each title was finished and, in second place, left barely watched. */
  type Ends = Record<string, number | [number | null, number]>;
  const ago = (days: number | null) => (days === null ? null : NOW - days * DAY);
  const doneAgo = (ends: Ends) =>
    new Map<string, TitleDone>(
      Object.entries(ends).map(([key, days]) => {
        const [finished, left] = Array.isArray(days) ? days : [days, null];
        return [key, { finishedAt: ago(finished), leftAt: ago(left) }];
      })
    );
  const movie = [source(1, { movies: [10] })];
  const done = (
    items: StorageItem[],
    ends: Ends,
    {
      sources = movie,
      lastGranted = new Map<number, number>(),
      watchlisted = new Set<string>(),
      limits = LIMITS,
    } = {}
  ) =>
    service().storage.findDone(
      items,
      sources,
      doneAgo(ends),
      { lastGranted, watchlisted },
      limits,
      NOW
    );
  const watched = (...args: Parameters<typeof done>) => done(...args).watched;

  it('removes a download some time after it was finished, not one still being watched', () => {
    expect(watched([item(1, { claimKinds: ['watched'] })], { 'm:10': 3 })).toEqual([1]);
    expect(watched([item(1)], { 'm:10': 1 })).toEqual([]);
    expect(watched([item(1)], {})).toEqual([]);
  });

  it('keeps one used, granted, wanted or claimed since', () => {
    const finished = { 'm:10': 3 };
    expect(watched([item(1, { lastActiveAt: daysAgo(1) })], finished)).toEqual([]);
    expect(watched([item(1, { activeStreams: 1 })], finished)).toEqual([]);
    expect(watched([item(1)], finished, { lastGranted: new Map([[1, NOW - DAY]]) })).toEqual([]);
    expect(watched([item(1)], finished, { watchlisted: new Set(['m:10']) })).toEqual([]);
    for (const kind of ['watchlist', 'prefetch', 'playback'] as const)
      expect(watched([item(1, { claimKinds: ['watched', kind] })], finished)).toEqual([]);
    expect(watched([item(1, { claimKinds: undefined })], finished)).toEqual([]);
    // A download of no known title
    expect(watched([item(2)], finished)).toEqual([]);
  });

  it('keeps a season pack until its last episode was finished', () => {
    const sources = [source(1, { episodes: [20, 21] })];
    expect(watched([item(1)], { 'e:20': 9 }, { sources })).toEqual([]);
    expect(watched([item(1)], { 'e:20': 9, 'e:21': 3 }, { sources })).toEqual([1]);
  });

  it('removes them after the configured time, unless a profile keeps them', async () => {
    const removed = async (
      config: Record<string, unknown>,
      ends: Ends,
      kept = new Map<number, number>()
    ) => {
      const { storage, mediaLoadClient } = service(
        [item(1)],
        movie,
        config,
        {},
        kept,
        doneAgo(ends)
      );
      const result = await storage.cleanup(NOW);
      return { result, calls: mediaLoadClient.removeStorageWithResult.mock.calls };
    };
    const { result, calls } = await removed({}, { 'm:10': 3 });
    expect(result).toEqual({
      duplicates: { removed: 0, bytes: 0 },
      watched: { removed: 1, bytes: 1000 },
      barelyWatched: { removed: 0, bytes: 0 },
      abandoned: { removed: 0, bytes: 0 },
      overTarget: { removed: 0, bytes: 0 },
    });
    expect(calls).toEqual([[1, { allowClaims: ['watched'], unusedSince: daysAgo(2) }]]);
    expect((await removed({ DOWNLOAD_WATCHED_AFTER: 5 * DAY }, { 'm:10': 3 })).calls).toEqual([]);
    expect((await removed({}, { 'm:10': 3 }, new Map([[1, 1]]))).calls).toEqual([]);

    const tried: Ends = { 'm:10': [null, 4] };
    const left = await removed({ DOWNLOAD_BARELY_WATCHED_AFTER: 3 * DAY }, tried);
    expect(left.result.barelyWatched).toEqual({ removed: 1, bytes: 1000 });
    expect(left.result.watched).toEqual({ removed: 0, bytes: 0 });
    expect(left.calls).toEqual([[1, { allowClaims: ['watched'], unusedSince: daysAgo(3) }]]);
    expect((await removed({ DOWNLOAD_BARELY_WATCHED_AFTER: 5 * DAY }, tried)).calls).toEqual([]);
    expect((await removed({}, tried, new Map([[1, 1]]))).calls).toEqual([]);
  });

  it('removes one left barely watched, once its own time passed too', () => {
    const none = { watched: [], barely: [] };
    const barely = { watched: [], barely: [1] };
    expect(done([item(1)], { 'm:10': [null, 3] })).toEqual(barely);
    expect(done([item(1)], { 'm:10': [null, 1] })).toEqual(none);
    // Someone finished it and someone else only tried it: both have to be over
    expect(done([item(1)], { 'm:10': [3, 3] })).toEqual(barely);
    expect(done([item(1)], { 'm:10': [1, 3] })).toEqual(none);
    expect(done([item(1)], { 'm:10': [3, 1] })).toEqual(none);
    const limits = { watchedMs: 2 * DAY, barelyMs: 5 * DAY };
    expect(done([item(1)], { 'm:10': [9, 3] }, { limits })).toEqual(none);
    const active = [item(1, { lastActiveAt: daysAgo(3) })];
    expect(done(active, { 'm:10': [9, 9] }, { limits })).toEqual(none);
  });
});

describe('StorageCleanupService abandoned', () => {
  const ABANDONED = 14 * DAY;
  /** Stored and last used 20 days ago. */
  const idle = (sourceId: number, overrides: Partial<StorageItem> = {}) =>
    item(sourceId, { lastActiveAt: daysAgo(20), ...overrides });
  const activity = (
    lastPlayed: Record<string, number> = {},
    lastGranted: Record<number, number> = {},
    watchlisted: string[] = []
  ): DownloadActivity => ({
    lastPlayed: new Map(Object.entries(lastPlayed).map(([key, days]) => [key, NOW - days * DAY])),
    lastGranted: new Map(
      Object.entries(lastGranted).map(([key, days]) => [Number(key), NOW - days * DAY])
    ),
    watchlisted: new Set(watchlisted),
  });
  const abandoned = (items: StorageItem[], sources: ContentSource[], with_ = activity()) =>
    service().storage.findAbandoned(items, sources, with_, ABANDONED, NOW);

  it('removes downloads nobody played or used for the configured time', () => {
    const sources = [source(1, { movies: [10] }), source(2, { episodes: [20, 21] })];
    expect(
      abandoned([idle(1, { lastActiveAt: daysAgo(20) }), idle(2, { lastActiveAt: null })], sources)
    ).toEqual([1, 2]);
  });

  it('keeps a download used, played or granted recently', () => {
    const sources = [source(1, { movies: [10] })];
    expect(abandoned([idle(1, { lastActiveAt: daysAgo(13) })], sources)).toEqual([]);
    expect(
      abandoned(
        [idle(1, { lastActiveAt: daysAgo(20) })],
        [source(1, { movies: [10] }, { lastPlayedOn: '2026-11-26' })]
      )
    ).toEqual([]);
    expect(abandoned([idle(1)], sources, activity({}, { 1: 13 }))).toEqual([]);
    expect(abandoned([idle(1)], sources, activity({ 'm:10': 13 }))).toEqual([]);
    expect(abandoned([idle(1)], sources, activity({ 'm:10': 15 }, { 1: 15 }))).toEqual([1]);
  });

  it('keeps a download of a title on a watchlist, though no copy holds the watchlist claim', () => {
    const sources = [source(1, { episodes: [20, 21] })];
    expect(abandoned([idle(1)], sources, activity({}, {}, ['e:21']))).toEqual([]);
  });

  it('keeps a season pack while one of its episodes is played', () => {
    expect(
      abandoned([idle(1)], [source(1, { episodes: [20, 21] })], activity({ 'e:21': 2 }))
    ).toEqual([]);
  });

  it('keeps watchlisted, claimed and streaming downloads; a past watch does not keep one', () => {
    const sources = [source(1, { movies: [10] })];
    expect(abandoned([idle(1, { claimKinds: ['watched'] })], sources)).toEqual([1]);
    expect(abandoned([idle(1, { claimKinds: ['watched', 'watchlist'] })], sources)).toEqual([]);
    expect(abandoned([idle(1, { claimKinds: ['prefetch'] })], sources)).toEqual([]);
    expect(abandoned([idle(1, { activeStreams: 1 })], sources)).toEqual([]);
    expect(abandoned([idle(1, { claimKinds: undefined })], sources)).toEqual([]);
    expect(abandoned([idle(1, { lastActiveAt: undefined })], sources)).toEqual([]);
    // A download of no known title.
    expect(abandoned([idle(2)], sources)).toEqual([]);
  });

  it('removes abandoned downloads after the duplicates, once each', async () => {
    const items = [idle(1), idle(2), idle(3, { lastActiveAt: daysAgo(1) })];
    // 1 and 2 copy movie 10; 2 was played last, so 1 is a duplicate. 2 is then abandoned too.
    const sources = [
      source(1, { movies: [10] }),
      source(2, { movies: [10] }, { lastPlayedOn: '2026-11-01' }),
      source(3, { movies: [11] }),
    ];
    const { storage, mediaLoadClient, titleEngagement, grants } = service(items, sources, {
      DOWNLOAD_ABANDONED_AFTER: 30 * DAY,
    });
    expect(await storage.cleanup(NOW)).toEqual({
      duplicates: { removed: 1, bytes: 1000 },
      watched: { removed: 0, bytes: 0 },
      barelyWatched: { removed: 0, bytes: 0 },
      abandoned: { removed: 0, bytes: 0 },
      overTarget: { removed: 0, bytes: 0 },
    });
    expect(titleEngagement.findLastPlayed).toHaveBeenCalledWith(['m:10', 'm:11']);
    expect(grants.findLatestBySource).toHaveBeenCalledWith([1, 2, 3]);

    mediaLoadClient.removeStorageWithResult.mockClear();
    const { storage: defaults, mediaLoadClient: client } = service(items, sources);
    expect((await defaults.cleanup(NOW)).abandoned).toEqual({ removed: 1, bytes: 1000 });
    // Media-load checks the claims and the last use again as it removes: the inventory may be
    // old by then.
    expect(client.removeStorageWithResult.mock.calls).toEqual([
      [1, { allowClaims: ['watched', 'watchlist'], unusedSince: daysAgo(3) }],
      [2, { allowClaims: ['watched'], unusedSince: daysAgo(14) }],
    ]);

    // A profile keeps it, though its claim may not be there yet
    const { storage: keeping } = service(items, sources, {}, {}, new Map([[2, 1]]));
    expect((await keeping.cleanup(NOW)).abandoned).toEqual({ removed: 0, bytes: 0 });
  });
});

describe('StorageCleanupService over the storage target', () => {
  const sources = [1, 2, 3].map(id => source(id, { movies: [10 + id] }));
  const finished = (days: number) => ({ finishedAt: NOW - days * DAY, leftAt: null });
  const used = (id: number, days: number) =>
    item(id, { lastActiveAt: daysAgo(days), claimKinds: ['watched'] });
  const run = async (
    space: { chargedBytes: number; storageTargetBytes?: number },
    items = [used(1, 1.2), used(2, 1.5), used(3, 0.5)]
  ) => {
    const { storage, mediaLoadClient } = service(
      items,
      sources,
      {},
      {},
      new Map(),
      // All finished too lately to go anyway
      new Map(items.map(({ sourceId }) => [`m:${10 + sourceId}`, finished(1.1)])),
      space
    );
    mediaLoadClient.trimStorage.mockResolvedValueOnce(300).mockResolvedValueOnce(200);
    const { overTarget } = await storage.cleanup(NOW);
    return {
      overTarget,
      removed: mediaLoadClient.removeStorageWithResult.mock.calls,
      trims: mediaLoadClient.trimStorage.mock.calls,
    };
  };

  it('removes finished downloads before their time, the one unused longest first', async () => {
    const { overTarget, removed, trims } = await run({
      chargedBytes: 10_000,
      storageTargetBytes: 9_500,
    });
    // One is enough
    expect(removed).toEqual([
      [2, { allowClaims: ['watched', 'watchlist'], unusedSince: daysAgo(1) }],
    ]);
    // Then whatever media-load still finds over the target, until it frees nothing
    expect(trims).toHaveLength(3);
    expect(trims[0]).toEqual([new Date(NOW - DAY)]);
    expect(overTarget).toEqual({ removed: 1, bytes: 1500 });
  });

  it('keeps what was used in the last day', async () => {
    const { removed } = await run({ chargedBytes: 10_000, storageTargetBytes: 1_000 });
    expect(removed.map(([id]) => id)).toEqual([2, 1]);
  });

  it('removes nothing early at the target, where only pools may be over their maximum', async () => {
    const { removed, trims, overTarget } = await run({
      chargedBytes: 9_500,
      storageTargetBytes: 9_500,
    });
    expect(removed).toEqual([]);
    expect(trims).toHaveLength(3);
    expect(overTarget).toEqual({ removed: 0, bytes: 500 });
  });

  it('leaves a media-load without a target alone', async () => {
    const { removed, trims, overTarget } = await run({ chargedBytes: 10_000 });
    expect(removed).toEqual([]);
    expect(trims).toEqual([]);
    expect(overTarget).toEqual({ removed: 0, bytes: 0 });
  });
});
