jest.mock('@logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { configureFakerSeed } from '@__test-utils__/utils';

import type { SourceJourney } from '@entities/source-journey.entity';
import { ErrorWithStatus } from '@errors/error-with-status.error';
import { SourceJourneyRecorder } from '@services/diagnostics/source-journey.recorder';
import { PlaybackTargetService } from '@services/playback/playback-target.service';
import { mainVideoPath } from '@services/source/video-files';

import { registerBackgroundJobHandlers } from '../background-job.handlers';
import type { BackgroundJobWorker } from '../background-job.worker';

type StoredHandler = { run: (payload: unknown) => Promise<void> };

type Need = 'downloading' | 'kept' | 'waiting' | 'wanted';

const setupTest = () => {
  const handlers = new Map<string, StoredHandler>();
  const worker = {
    register: (type: string, handler: StoredHandler) => handlers.set(type, handler),
  } as unknown as BackgroundJobWorker;
  const episodeSource = {
    source: { id: 45, streamingScore: 90 },
    videoFilePath: 'Show.S01E08.mkv',
    matchKind: 'single',
  };
  const listService = {
    getLocalTVWatchlistOwners: jest.fn().mockResolvedValue(['user-1']),
    getLocalMovieWatchlistOwners: jest.fn().mockResolvedValue(['user-1']),
    getLocalTVWatchlistInterests: jest.fn().mockResolvedValue([{ mediaId: 9001, ownerCount: 2 }]),
    createRefreshPlan: jest.fn(),
    activateRefreshGeneration: jest.fn().mockResolvedValue(undefined),
  };
  const backgroundJobs = { enqueueBulk: jest.fn(), addFanIn: jest.fn() };
  const mediaService = {
    getMovieByMediaId: jest.fn((mediaId: number) => Promise.resolve({ local: { id: mediaId } })),
    getTVShowByMediaId: jest.fn().mockResolvedValue({
      local: { name: 'Show', imdbId: 'tt1234567' },
      detail: { seasons: [{ seasonNumber: 1 }] },
    }),
    getSeason: jest.fn().mockResolvedValue({
      episodes: Array.from({ length: 8 }, (_, index) => ({
        id: 101 + index,
        episodeNumber: index + 1,
        airDate: '2020-01-01',
      })),
    }),
  };
  const progressService = {
    findEpisodeProgressForShow: jest.fn().mockResolvedValue([
      {
        userId: 'user-1',
        playableKey: 'e:9001:1:7',
        state: 'completed',
        updatedAt: new Date(),
      },
    ]),
  };
  const sourceService = {
    canRunPeerJobs: jest.fn().mockResolvedValue(true),
    canRunSourceJobs: jest.fn().mockResolvedValue(true),
    processSourceDiscovery: jest.fn().mockResolvedValue(undefined),
    requestMovieVerification: jest.fn(),
    requestSourceVerification: jest.fn(),
    getSourcesForEpisodeWithOnDemandSearch: jest.fn().mockResolvedValue([episodeSource]),
    isEpisodeWithinLeakTolerance: jest.fn(
      (airDate: string | null, now: number) => !airDate || Date.parse(airDate) <= now
    ),
  };
  const downloadService = {
    isFileComplete: jest.fn().mockResolvedValue(false),
    getStorageStates: jest.fn().mockResolvedValue([]),
    resolveLayout: jest
      .fn()
      .mockResolvedValue({ files: [{ path: 'Show.S01E08.mkv', length: 1_000_000 }] }),
  };
  const playbackTargets = new PlaybackTargetService(
    { getContentSourceRepository: () => ({}), getEpisodeSourceRepository: () => ({}) } as never,
    downloadService as never,
    { markFailed: jest.fn() },
    { recordFiles: jest.fn().mockResolvedValue(true) },
    { pathIn: async (_movieId, files) => mainVideoPath(files) }
  );

  const notificationService = {
    requestedPlayableKeys: jest.fn().mockResolvedValue([]),
  };
  const journeyRows: SourceJourney[] = [];
  const journeys = new SourceJourneyRecorder({
    save: async rows => {
      journeyRows.push(...rows);
    },
    latestPreparations: async () => [],
  });

  const library = {
    automaticProfiles: jest.fn(async (userIds: string[]) => userIds),
    automaticNeed: jest.fn().mockResolvedValue('wanted'),
    automaticNeeds: jest.fn(
      async (_playable: unknown, userIds: string[]) =>
        new Map<string, Need>(userIds.map(userId => [userId, 'wanted']))
    ),
    keepAutomatically: jest.fn().mockResolvedValue('started'),
  };

  registerBackgroundJobHandlers({
    library,
    cleanUpLibrary: jest.fn(),
    reconcileLibrary: jest.fn(),
    syncTrakt: jest.fn(),
    backgroundJobs: backgroundJobs as never,
    cacheService: {} as never,
    securityCleanup: jest.fn(),
    listService: listService as never,
    listClient: { isReady: () => true } as never,
    mediaService: mediaService as never,
    sourceService: sourceService as never,
    mediaLoadClient: downloadService as never,
    progressService: progressService as never,
    playbackTargets,
    watchOnceCleanup: { cleanup: jest.fn() } as never,
    notificationService,
    storageCleanup: { cleanup: jest.fn() },
    worker,
    journeys,
  });

  return {
    backgroundJobs,
    library,
    playbackTargets,
    handlers,
    listService,
    mediaService,
    progressService,
    sourceService,
    downloadService,
    notificationService,
    episodeSource,
    journeys,
    /** The journeys written, each as last saved. */
    savedJourneys: async () => {
      await journeys.flush();
      return [...new Map(journeyRows.map(row => [row.id, row])).values()];
    },
  };
};

describe('list refresh', () => {
  const plan = (providerItems: number) => ({
    generation: '1797010294000-aaaaaaaa',
    listId: 3,
    pageCount: 2,
    pageSize: 50,
    listRank: 0,
    providerItems,
  });

  const runPlan = (handlers: Map<string, { run: (payload: unknown) => Promise<void> }>) =>
    handlers
      .get('list.refresh.plan')!
      .run({ slug: 'trakt-trending', maxPages: 2, subjectId: 'public' });

  it("empties the list from the plan's own read when the provider listed nothing", async () => {
    const { backgroundJobs, handlers, listService } = setupTest();
    listService.createRefreshPlan.mockResolvedValueOnce(plan(0));
    await runPlan(handlers);

    // No staging: it would read the pages again, and might find titles to lose
    expect(backgroundJobs.addFanIn).not.toHaveBeenCalled();
    expect(listService.activateRefreshGeneration).toHaveBeenCalledWith(
      3,
      '1797010294000-aaaaaaaa',
      true
    );
  });

  it('never lets staged pages empty the list', async () => {
    const { backgroundJobs, handlers, listService } = setupTest();
    listService.createRefreshPlan.mockResolvedValueOnce(plan(120));
    await runPlan(handlers);
    const [, activate] = backgroundJobs.addFanIn.mock.calls.at(-1)!;
    await handlers.get('list.generation.activate')!.run(activate.payload);

    expect(listService.activateRefreshGeneration).toHaveBeenCalledWith(3, '1797010294000-aaaaaaaa');
  });
});

describe('availability check', () => {
  it('checks every key when one fails, then rethrows the first error', async () => {
    const { handlers, notificationService, sourceService } = setupTest();
    notificationService.requestedPlayableKeys.mockResolvedValueOnce(['m:1', 'm:2', 'm:3']);
    const failure = new Error('discovery failed');
    sourceService.processSourceDiscovery
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(new Error('second failure'));

    await expect(handlers.get('availability.check')!.run({})).rejects.toBe(failure);

    expect(sourceService.processSourceDiscovery.mock.calls).toEqual([[1], [2], [3]]);
    expect(sourceService.requestMovieVerification).toHaveBeenCalledWith(3);
  });
});

describe('watchlist TV acquisition', () => {
  beforeAll(() => configureFakerSeed());
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-12T00:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('does not search or download while backend peer jobs are blocked', async () => {
    const { library, handlers, sourceService, downloadService } = setupTest();
    sourceService.canRunPeerJobs.mockResolvedValue(false);

    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).not.toHaveBeenCalled();
    expect(downloadService.resolveLayout).not.toHaveBeenCalled();
    expect(library.keepAutomatically).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'stops before target resolution if VPN disconnects during discovery (complete=%s)',
    async complete => {
      const { library, handlers, sourceService, downloadService, episodeSource } = setupTest();
      downloadService.isFileComplete.mockResolvedValue(complete);
      sourceService.getSourcesForEpisodeWithOnDemandSearch.mockImplementation(async () => {
        sourceService.canRunPeerJobs.mockResolvedValue(false);
        return [episodeSource];
      });

      await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

      expect(downloadService.resolveLayout).not.toHaveBeenCalled();
      expect(library.keepAutomatically).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    'stops before predownload if VPN disconnects during target resolution (complete=%s)',
    async complete => {
      const { library, handlers, sourceService, downloadService } = setupTest();
      downloadService.isFileComplete.mockResolvedValue(complete);
      downloadService.resolveLayout.mockImplementation(async () => {
        sourceService.canRunPeerJobs.mockResolvedValue(false);
        return { files: [{ path: 'Show.S01E08.mkv', length: 1_000_000 }] };
      });

      await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

      expect(downloadService.resolveLayout).toHaveBeenCalled();
      expect(library.keepAutomatically).not.toHaveBeenCalled();
    }
  );

  it('records a skipped run against the show, once while it keeps being skipped', async () => {
    const { handlers, sourceService, savedJourneys } = setupTest();
    sourceService.canRunPeerJobs.mockResolvedValue(false);

    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

    const saved = await savedJourneys();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      kind: 'watchlist',
      playable: 's:9001',
      userId: null,
      status: 'skipped',
      outcomeReason: 'peers_unavailable',
    });
  });

  it("records an episode's download as a journey of the episode", async () => {
    const { handlers, savedJourneys } = setupTest();

    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

    expect(await savedJourneys()).toEqual([
      expect.objectContaining({
        kind: 'watchlist',
        playable: 'e:9001:1:8',
        label: 'Show S01E08',
        status: 'ready',
        outcomeReason: 'downloading',
        finalSourceId: 45,
        sourcesActivated: 1,
      }),
    ]);
  });

  it('starts at the episode after the latest watched episode', async () => {
    const { library, handlers, sourceService, episodeSource } = setupTest();
    const acquisition = handlers.get('watchlist.tv.acquire');
    expect(acquisition).toBeDefined();

    await acquisition!.run({ showMediaId: 9001 });

    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).toHaveBeenCalledTimes(1);
    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).toHaveBeenCalledWith(
      expect.objectContaining({ episodeId: 108, seasonNumber: 1, episodeNumber: 8 })
    );
    expect(library.keepAutomatically).toHaveBeenCalledWith(
      { kind: 'episode', showMediaId: 9001, seasonNumber: 1, episodeNumber: 8 },
      ['user-1'],
      { source: episodeSource.source, filePath: 'Show.S01E08.mkv', matchKind: 'single' },
      false
    );
  });

  it('keeps a completed match and moves on', async () => {
    const { library, handlers, downloadService, sourceService, episodeSource } = setupTest();
    downloadService.isFileComplete.mockResolvedValueOnce(true);

    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

    expect(library.keepAutomatically).toHaveBeenCalledWith(
      { kind: 'episode', showMediaId: 9001, seasonNumber: 1, episodeNumber: 8 },
      ['user-1'],
      { source: episodeSource.source, filePath: 'Show.S01E08.mkv', matchKind: 'single' },
      true
    );
    // Only episode 8 exists after the watched one, so the loop ends after keeping it.
    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).toHaveBeenCalledTimes(1);
  });

  it('keeps a completed match only for who still wants it', async () => {
    const { library, handlers, downloadService } = setupTest();
    downloadService.isFileComplete.mockImplementationOnce(async () => {
      library.automaticProfiles.mockResolvedValue([]);
      return true;
    });
    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    expect(library.keepAutomatically).not.toHaveBeenCalled();
  });

  it.each(['playing', 'paused'] as const)(
    'retries the latest episode when its progress is %s',
    async state => {
      const { handlers, progressService, sourceService } = setupTest();
      progressService.findEpisodeProgressForShow.mockResolvedValueOnce([
        {
          userId: 'user-1',
          playableKey: 'e:9001:1:7',
          state,
          updatedAt: new Date(),
        },
      ]);

      await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

      expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).toHaveBeenCalledWith(
        expect.objectContaining({ episodeId: 107, seasonNumber: 1, episodeNumber: 7 })
      );
    }
  );

  it('acquires the best picture that can arrive, not the best-ranked source', async () => {
    const { library, handlers, sourceService, episodeSource } = setupTest();
    const match = (id: number, quality: string, extra: object) => ({
      ...episodeSource,
      source: { id, quality, streamingScore: 0, ...extra },
    });
    const link = match(1, '480p', { transport: 'http', streamingScore: 100 });
    const seeded = match(2, 'FHD', { broadcasters: 12 });
    const dead = match(3, '4K', { broadcasters: 0 });
    for (const [matches, expected] of [
      [[link, seeded, dead], 2],
      [[link, dead], 1],
      [[dead], 3],
    ] as const) {
      library.keepAutomatically.mockClear();
      sourceService.getSourcesForEpisodeWithOnDemandSearch.mockResolvedValue([...matches]);
      await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
      expect(library.keepAutomatically).toHaveBeenCalledTimes(1);
      expect(library.keepAutomatically).toHaveBeenCalledWith(
        expect.anything(),
        ['user-1'],
        expect.objectContaining({ source: expect.objectContaining({ id: expected }) }),
        false
      );
    }
  });

  it('searches an unaired next episode once it is within the leak tolerance window', async () => {
    const { handlers, mediaService, sourceService } = setupTest();
    const episodes = Array.from({ length: 8 }, (_, index) => ({
      id: 101 + index,
      episodeNumber: index + 1,
      airDate: index === 7 ? '2026-10-13' : '2020-01-01',
    }));
    mediaService.getSeason.mockResolvedValue({ episodes });
    sourceService.isEpisodeWithinLeakTolerance.mockImplementation(
      (airDate: string | null, now: number) =>
        !airDate || Date.parse(airDate) <= now + 2 * 86_400_000
    );

    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

    expect(sourceService.isEpisodeWithinLeakTolerance).toHaveBeenCalledWith(
      '2026-10-13',
      expect.any(Number)
    );
    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).toHaveBeenCalledWith(
      expect.objectContaining({ episodeId: 108, episodeNumber: 8 })
    );
  });

  it('stops before an unaired episode outside the leak tolerance window', async () => {
    const { handlers, mediaService, sourceService } = setupTest();
    mediaService.getSeason.mockResolvedValue({
      episodes: Array.from({ length: 8 }, (_, index) => ({
        id: 101 + index,
        episodeNumber: index + 1,
        airDate: index === 7 ? '2026-11-30' : '2020-01-01',
      })),
    });

    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });

    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).not.toHaveBeenCalled();
  });
});

describe('watchlist downloads for profiles', () => {
  it('downloads nothing for a show whose profiles download nothing by themselves', async () => {
    const { backgroundJobs, handlers, library, sourceService } = setupTest();
    library.automaticProfiles.mockResolvedValue([]);
    await handlers.get('watchlist.tv.scan')!.run({});
    expect(backgroundJobs.enqueueBulk).toHaveBeenCalledWith([]);
    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).not.toHaveBeenCalled();
  });

  it('searches nothing for an episode kept already or still downloading', async () => {
    const { handlers, library, progressService, sourceService } = setupTest();
    progressService.findEpisodeProgressForShow.mockResolvedValue([]);
    for (const need of ['kept', 'downloading', 'waiting'] as const) {
      library.automaticNeeds.mockImplementation(
        async (_playable, userIds) => new Map(userIds.map(userId => [userId, need]))
      );
      await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    }
    expect(sourceService.getSourcesForEpisodeWithOnDemandSearch).not.toHaveBeenCalled();
  });

  it('goes on for the others while one profile has no room for an episode', async () => {
    const { handlers, library, listService, mediaService, progressService } = setupTest();
    const airDate = new Date(Date.now() - 86_400_000).toISOString();
    mediaService.getSeason.mockResolvedValue({
      episodes: [1, 2].map(episodeNumber => ({ id: episodeNumber, episodeNumber, airDate })),
    });
    progressService.findEpisodeProgressForShow.mockResolvedValue([]);
    listService.getLocalTVWatchlistOwners.mockResolvedValue(['full', 'other']);
    const episodeOf = (playable: unknown) => (playable as { episodeNumber: number }).episodeNumber;
    library.automaticNeeds.mockImplementation(async (playable, userIds) => {
      const first = (userId: string): Need => (userId === 'full' ? 'waiting' : 'kept');
      return new Map(
        userIds.map(userId => [userId, episodeOf(playable) === 1 ? first(userId) : 'wanted'])
      );
    });
    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    expect(library.keepAutomatically).toHaveBeenCalledTimes(1);
    const [playable, takers] = library.keepAutomatically.mock.calls[0]!;
    expect(episodeOf(playable)).toBe(2);
    expect(takers).toEqual(['other']);
  });

  it('does not bring an episode back for the profile that watched it', async () => {
    const { handlers, library, listService, progressService } = setupTest();
    listService.getLocalTVWatchlistOwners.mockResolvedValue(['user-1', 'user-2']);
    const progress = (userId: string, episode: number, state: string) => ({
      userId,
      playableKey: `e:9001:1:${episode}`,
      state,
      updatedAt: new Date(),
    });
    progressService.findEpisodeProgressForShow.mockResolvedValue([
      progress('user-2', 5, 'paused'),
      progress('user-1', 5, 'completed'),
    ]);
    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    expect(library.keepAutomatically).toHaveBeenCalledWith(
      expect.objectContaining({ episodeNumber: 5 }),
      ['user-2'],
      expect.anything(),
      false
    );
  });
});

describe('watchlist downloads when a source does not work', () => {
  const notTheMovie = () => new ErrorWithStatus('Not the movie', 'source_file_unavailable');
  const movieSource = (id: number, streamingScore: number, file?: Buffer) => ({
    id,
    streamingScore,
    hasVideo: null,
    broadcasters: 10,
    transport: 'torrent',
    file,
  });
  const setupMovie = (sources: Array<ReturnType<typeof movieSource>>) => {
    const setup = setupTest();
    const fetchTorrentFiles = jest.fn(async (wanted: typeof sources) => {
      for (const source of wanted) source.file = Buffer.from('file');
    });
    Object.assign(setup.sourceService, {
      fetchTorrentFiles,
      getSourcesForMovieWithOnDemandSearch: jest.fn().mockResolvedValue(sources),
      getSourcesForMovie: jest.fn().mockResolvedValue(sources),
      isOnDemandSearchPending: jest.fn().mockReturnValue(false),
    });
    const forMovie = jest
      .spyOn(setup.playbackTargets, 'forMovie')
      .mockImplementation(async (_movieId, source) => ({
        source,
        filePath: 'movie.mkv',
        matchKind: 'movie',
      }));
    const run = () => setup.handlers.get('watchlist.movie.download')!.run({ movieMediaId: 7 });
    const kept = () =>
      setup.library.keepAutomatically.mock.calls.map(([, , target]) => target.source.id);
    return { ...setup, fetchTorrentFiles, forMovie, run, kept };
  };
  const file = Buffer.from('file');

  it('moves on to the next source when one does not hold the movie', async () => {
    const { run, kept, forMovie, fetchTorrentFiles } = setupMovie([
      movieSource(1, 900, file),
      movieSource(2, 800, file),
    ]);
    forMovie.mockRejectedValueOnce(notTheMovie());
    await run();
    expect(kept()).toEqual([2]);
    expect(fetchTorrentFiles).not.toHaveBeenCalled();
  });

  it('gets the files of the others when no source with a file is the movie', async () => {
    const { run, kept, forMovie, fetchTorrentFiles } = setupMovie([
      movieSource(1, 900, file),
      movieSource(2, 700),
      movieSource(3, 800),
    ]);
    forMovie.mockRejectedValueOnce(notTheMovie());
    await run();
    expect(fetchTorrentFiles.mock.calls[0][0].map(({ id }) => id)).toEqual([3, 2]);
    expect(kept()).toEqual([3]);
  });

  it('gives up quietly when none works, and retries when media-load fails', async () => {
    const { run, kept, forMovie, savedJourneys } = setupMovie([movieSource(1, 900, file)]);
    forMovie.mockRejectedValueOnce(notTheMovie());
    await run();
    expect(kept()).toEqual([]);
    expect((await savedJourneys())[0]).toMatchObject({
      status: 'failed',
      outcomeReason: 'no_playable_source',
    });
    forMovie.mockRejectedValueOnce(new Error('media-load is offline'));
    await expect(run()).rejects.toThrow('media-load is offline');
  });

  it('moves on to the next source of an episode, too', async () => {
    const { handlers, library, playbackTargets, sourceService, episodeSource } = setupTest();
    const other = { ...episodeSource, source: { id: 46, streamingScore: 80 } };
    sourceService.getSourcesForEpisodeWithOnDemandSearch.mockResolvedValue([episodeSource, other]);
    jest.spyOn(playbackTargets, 'forEpisode').mockRejectedValueOnce(notTheMovie());
    await handlers.get('watchlist.tv.acquire')!.run({ showMediaId: 9001 });
    expect(library.keepAutomatically.mock.calls[0][2].source.id).toBe(46);
  });
});
