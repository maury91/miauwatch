import 'reflect-metadata';

import { logger } from '@logger';
import { resourceUsage } from '@miauwatch/contract';

import { Database } from '@database/database';
import { MigrationService } from '@database/migrations/migration.service';
import { handleError } from '@middleware/error-handler.middleware';
import type { ServiceInstanceStatus } from '@mytypes/configuration';
import { MediaRatingRepository } from '@repositories/media-rating.repository';
import { ProfileLibraryRepository } from '@repositories/profile-library.repository';
import { RecentSearchRepository } from '@repositories/recent-search.repository';
import { StoragePoolRepository } from '@repositories/storage-pool.repository';
import { AccountLifecycleService } from '@services/auth/account-lifecycle.service';
import { AuthService } from '@services/auth/auth.service';
import { ProfileLinksService } from '@services/auth/profile-links.service';
import { ProfilePurgeService } from '@services/auth/profile-purge.service';
import { QrLoginService } from '@services/auth/qr-login.service';
import { BetterVideoService } from '@services/av-sync/better-video.service';
import { SyncPairingService } from '@services/av-sync/sync-pairing.service';
import { SyncedTracksService } from '@services/av-sync/synced-tracks.service';
import { registerBackgroundJobHandlers } from '@services/background-job/background-job.handlers';
import { BackgroundJobService } from '@services/background-job/background-job.service';
import { BackgroundJobWorker } from '@services/background-job/background-job.worker';
import { ServiceScheduleCoordinator } from '@services/background-job/service-schedule.coordinator';
import { CacheService } from '@services/cache/cache.service';
import { CatalogClientService } from '@services/catalog/catalog-client.service';
import { ConfigurationService } from '@services/configuration/configuration.service';
import { DiagnosticsChartsService } from '@services/diagnostics/diagnostics-charts.service';
import { ResourceUsageRecorder } from '@services/diagnostics/resource-usage.recorder';
import {
  SOURCE_JOURNEY_RETENTION_DAYS,
  SourceJourneyRecorder,
} from '@services/diagnostics/source-journey.recorder';
import { SourceJourneyService } from '@services/diagnostics/source-journey.service';
import { LibraryCleanupService } from '@services/library/library-cleanup.service';
import { LibraryReconciler } from '@services/library/library-reconciler.service';
import { LibraryViewService } from '@services/library/library-view.service';
import { ProfileLibraryService } from '@services/library/profile-library.service';
import { StorageNoticesService } from '@services/library/storage-notices.service';
import { StoragePoolsService } from '@services/library/storage-pools.service';
import { StorageRequestsService } from '@services/library/storage-requests.service';
import { UserStorageService } from '@services/library/user-storage.service';
import { ListClientService } from '@services/list/list-client.service';
import { SuspendedProfilesSync } from '@services/list/suspended-profiles.sync';
import { TraktSyncService } from '@services/list/trakt-sync.service';
import { EpisodeNumberingService } from '@services/media/episode-numbering.service';
import { HomeTasteService } from '@services/media/home-taste.service';
import { ListService } from '@services/media/list.service';
import { MediaService } from '@services/media/media.service';
import { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import { createStorageHandoff } from '@services/media-load/storage-handoff';
import { NotificationService } from '@services/notifications/notification.service';
import { AudioHuntService } from '@services/playback/audio-hunt.service';
import { AudioPlaybackService } from '@services/playback/audio-playback.service';
import { AudioSourcesService } from '@services/playback/audio-sources.service';
import { ClamAvService } from '@services/playback/clamav.service';
import { NextEpisodePrefetchService } from '@services/playback/next-episode-prefetch.service';
import { NextEpisodeTrigger } from '@services/playback/next-episode-trigger.service';
import { PlaybackPiecesService } from '@services/playback/playback-pieces.service';
import { PlaybackSessionService } from '@services/playback/playback-session.service';
import { PlaybackTargetService } from '@services/playback/playback-target.service';
import { SeekThumbnailService } from '@services/playback/seek-thumbnail.service';
import { StreamService } from '@services/playback/stream.service';
import { TvRemuxService } from '@services/playback/tv-remux.service';
import { WatchOnceService } from '@services/playback/watch-once.service';
import { WatchOnceCleanupService } from '@services/playback/watch-once-cleanup.service';
import { PlayablePreparationService } from '@services/preload/playable-preparation.service';
import { PreloadIntentService } from '@services/preload/preload-intent.service';
import { SourceWarmupController } from '@services/preload/source-warmup.controller';
import { ManagedProfilesService } from '@services/profile/managed-profiles.service';
import { ProfileService } from '@services/profile/profile.service';
import { ProgressService } from '@services/progress/progress.service';
import { MediaRatingService } from '@services/ratings/media-rating.service';
import { RealtimeGateway } from '@services/realtime/realtime.gateway';
import { RealtimeSearchChannel } from '@services/realtime/realtime.search';
import { stopHosts } from '@services/remote/hosted';
import { RequestService } from '@services/request/request.service';
import { SearchService } from '@services/search/search.service';
import { AuditLogService } from '@services/security/audit-log.service';
import { createSecurityCleanup } from '@services/security/security-cleanup';
import { SourceMetadataFileService, SourceService } from '@services/source';
import { MovieFileService } from '@services/source/movie-file.service';
import { ProviderLanguageStatsService } from '@services/source/provider-language-stats.service';
import { ReleaseLanguageService } from '@services/source/release-language.service';
import { SearchTitlesService } from '@services/source/search-titles.service';
import { DEFAULT_SOURCE_RACE_SIZE } from '@services/source/source.configuration';
import { SourceAvailabilityService } from '@services/source/source-availability.service';
import { SourceHealthService } from '@services/source/source-health.service';
import { SourcesClientService } from '@services/sources-client/sources-client.service';
import { StatsService } from '@services/stats/stats.service';
import { StorageCleanupService } from '@services/storage/storage-cleanup.service';
import { StorageInventoryService } from '@services/storage/storage-inventory.service';
import { AiSubtitlesService } from '@services/subtitles/ai-subtitles.service';
import { SourceSubtitlesService } from '@services/subtitles/source-subtitles.service';
import { SubtitlesService } from '@services/subtitles/subtitles.service';
import { TvPairingService } from '@services/tv-pairing/tv-pairing.service';

import { initializeInstrumentation } from './instrumentation';
import { createRoutes } from './routes';

// Enhanced error handling
process.on('unhandledRejection', reason => {
  // Through the logger, which redacts source identifiers from the reason.
  logger.error('App', 'Unhandled Rejection', reason);
  // Don't exit, keep the server running
});

process.on('uncaughtException', error => {
  logger.error('App', 'Uncaught Exception, exiting', error);
  // After an uncaught exception the process state is unknown (half-finished writes, broken
  // invariants, leaked locks). Exit and let Docker's restart policy start a clean process; the
  // database is safe to stop at any point (SQLite WAL). Queued audit events (≤1 s) are lost.
  process.exit(1);
});

try {
  const args = process.argv.slice(2);
  const forceReconfigure = args.includes('--config');
  const configOnly = args.includes('--only-config');

  // Create and initialize the configuration service, it is used by all the other services for configuring themeself
  const configurationService = new ConfigurationService();
  await configurationService.init();

  // OTEL
  initializeInstrumentation(configurationService);

  // Remote services
  const catalogClient = new CatalogClientService(configurationService);
  await catalogClient.initialize();
  const listClient = new ListClientService(configurationService);
  await listClient.initialize();
  const sourcesClientService = new SourcesClientService(configurationService);
  await sourcesClientService.initialize();
  const mediaLoadClient = new MediaLoadClientService(configurationService);
  // Http sources are fetched from links only the sources service can open, and they expire: a
  // link handed over before was lost or refused, so its provider is asked for a fresh one (the
  // stored link when it can't be renewed, as before).
  mediaLoadClient.setLinkResolver((source, renew) =>
    renew
      ? sourcesClientService
          .renewHttp(source.url ?? '')
          .catch(() => sourcesClientService.resolveHttp(source.url ?? ''))
      : sourcesClientService.resolveHttp(source.url ?? '')
  );
  await mediaLoadClient.initialize();

  // Initialize DB
  const db = new Database(configurationService);
  await db.initialize();
  // Data migrations finish before any service reads the data; a failure stops startup.
  await new MigrationService(db, undefined, configurationService).run();
  // media-load reports ready once it holds the storage recorded here before it ran the engine.
  mediaLoadClient.setStorageHandoff(createStorageHandoff(db));

  // Create ( and initialize ) all the services
  const cacheService = new CacheService(configurationService);
  const statsService = new StatsService();
  const requestService = new RequestService(statsService, configurationService);
  const tvPairingService = new TvPairingService(configurationService);
  const auditLogService = new AuditLogService(db, configurationService);
  const authService = new AuthService(db, auditLogService, configurationService);
  const qrLoginService = new QrLoginService(db, configurationService);
  const profileService = new ProfileService(db, configurationService);
  const notificationService = new NotificationService(db);
  const mediaService = new MediaService(db, catalogClient);
  const backgroundJobs = new BackgroundJobService(configurationService);
  const backgroundWorker = new BackgroundJobWorker(backgroundJobs);
  const listService = new ListService(db, catalogClient, listClient, backgroundJobs);
  const sourceHealthService = new SourceHealthService();
  const sourceAvailabilityService = new SourceAvailabilityService(
    db,
    notificationService,
    configurationService
  );
  // Every file list that becomes known decides whether its source is real.
  mediaLoadClient.onLayout((sourceId, layout) => {
    sourceAvailabilityService.recordFiles(sourceId, layout.files).catch(error => {
      logger.warn('App', `Unable to record the file list of source ${sourceId}`, error);
    });
  });
  const magnetService = new SourceMetadataFileService(mediaLoadClient);
  const searchTitles = new SearchTitlesService(catalogClient, db.getUserRepository());
  const sourceService = new SourceService({
    db,
    peers: mediaLoadClient,
    sourcesClient: sourcesClientService,
    magnetService,
    config: configurationService,
    backgroundJobs,
    notifications: notificationService,
    availability: sourceAvailabilityService,
    searchTitles,
    releaseLanguages: new ReleaseLanguageService(catalogClient, searchTitles),
    providerStats: new ProviderLanguageStatsService(db),
    storage: mediaLoadClient,
  });
  const movieFileService = new MovieFileService(db.getMovieRepository(), searchTitles);
  const playbackTargetService = new PlaybackTargetService(
    db,
    mediaLoadClient,
    sourceHealthService,
    sourceAvailabilityService,
    movieFileService
  );
  const streamService = new StreamService(db, mediaService, playbackTargetService, sourceService);
  const syncedTracksService = new SyncedTracksService({
    maps: db.getSyncMapRepository(),
    probes: db.getMediaProbeRepository(),
    isFileComplete: (sourceId, filePath) => mediaLoadClient.isFileComplete(sourceId, filePath),
    supported: () => mediaLoadClient.supportsSyncedRemux(),
    sources: db.getContentSourceRepository(),
    // A partly downloaded B plays in a live conversion while its source can be fetched from
    streamable: source =>
      !sourceHealthService.hasFailed(source.id) &&
      (source.transport === 'http' || (source.broadcasters ?? 0) > 0),
  });
  const audioPlaybackService = new AudioPlaybackService(
    mediaLoadClient,
    configurationService,
    db.getMediaProbeRepository(),
    undefined,
    { tracks: syncedTracksService, sources: db.getContentSourceRepository() }
  );
  const seekThumbnailService = new SeekThumbnailService(mediaLoadClient);
  const sourceSubtitlesService = new SourceSubtitlesService(mediaLoadClient);
  const tvRemuxService = new TvRemuxService(
    mediaLoadClient,
    audioPlaybackService,
    db.getMediaVariantRepository(),
    db.getMediaProbeRepository(),
    syncedTracksService,
    sourceSubtitlesService
  );
  const sourceWarmupController = new SourceWarmupController(
    mediaLoadClient,
    async (target, playableKey, subtitleLanguage, signal) => {
      await Promise.allSettled([
        audioPlaybackService.inspect(target, {}, true, signal),
        sourceSubtitlesService.discover(target, true, signal),
        (async () => {
          const movieId = /^m:(\d+)$/.exec(playableKey)?.[1];
          if (!movieId) return;
          const movie = await mediaService.getLocalMovieByMediaId(Number(movieId));
          await subtitlesService.warmSearch(movie?.imdbId, subtitleLanguage ?? 'en');
        })(),
      ]);
    }
  );
  const syncPairingService = new SyncPairingService({
    maps: db.getSyncMapRepository(),
    sources: db.getContentSourceRepository(),
    mediaLoad: mediaLoadClient,
    onMapsChanged: async a => {
      const source = await db.getContentSourceRepository().findById(a.sourceId);
      if (source)
        await tvRemuxService.refresh({ source, filePath: a.filePath, matchKind: a.matchKind });
    },
  });
  syncPairingService.start();
  const playablePreparationService = new PlayablePreparationService({
    users: db.getUserRepository(),
    mediaService,
    sourceService,
    warmup: sourceWarmupController,
    storage: mediaLoadClient,
    targets: playbackTargetService,
    movieFiles: movieFileService,
    sourceHealth: sourceHealthService,
    raceSize: () => configurationService.get('SOURCE_RACE_SIZE') ?? DEFAULT_SOURCE_RACE_SIZE,
  });
  /** Whether source journeys are recorded: read at each journey's start, so it applies at once. */
  const collectDiagnostics = () => configurationService.get('COLLECT_DIAGNOSTICS') === true;
  const sourceJourneys = new SourceJourneyRecorder(
    db.getSourceJourneyRepository(),
    collectDiagnostics
  );
  const profileLibrary = new ProfileLibraryRepository(db);
  /** Space was freed or granted: the copies that wait for it are looked at. */
  const reconcileSoon = () => {
    if (!disableBackgroundTasks) libraryReconciler.reconcileSoon();
  };
  const downloadMovie = (movieMediaId: number) =>
    backgroundJobs.enqueueBestEffort({
      type: 'watchlist.movie.download',
      dedupeKey: `watchlist:movie:${movieMediaId}`,
      payload: { movieMediaId },
    });
  const storagePools = new StoragePoolRepository(db);
  const userStorage = new UserStorageService({
    pools: storagePools,
    library: profileLibrary,
    mediaLoad: mediaLoadClient,
  });
  const storageNotices = new StorageNoticesService({
    db,
    storage: userStorage,
    notifications: notificationService,
  });
  const profileLibraryService = new ProfileLibraryService({
    db,
    library: profileLibrary,
    sources: db.getContentSourceRepository(),
    storage: userStorage,
    mediaLoad: mediaLoadClient,
    notices: storageNotices,
    onRoom: reconcileSoon,
    downloadMovie,
  });
  const libraryReconciler = new LibraryReconciler({
    db,
    library: profileLibrary,
    service: profileLibraryService,
    storage: userStorage,
    mediaLoad: mediaLoadClient,
    notices: storageNotices,
    watchlists: {
      movieOwners: mediaId => listService.getLocalMovieWatchlistOwners(mediaId),
      downloadMovie,
    },
    retryLater: () =>
      backgroundJobs.enqueueBestEffort({
        type: 'library.reconcile',
        dedupeKey: 'library:reconcile',
        payload: {},
      }),
  });
  listService.onWatchlistRemoved((userId, mediaType, mediaId) => {
    profileLibraryService
      .watchlistRemoved(userId, mediaType, mediaId)
      .catch(error =>
        logger.warn('App', 'Could not remove what the watchlist downloaded yet', error)
      );
  });
  /** The pools, or who is in them, changed. */
  const poolsChanged = () => {
    userStorage.changed();
    userStorage
      .pushPools()
      .catch(error => logger.warn('App', 'Could not pass on the storage pools yet', error));
    reconcileSoon();
  };
  authService.onProfileCreated(poolsChanged);
  /** What a profile may hold changed. */
  const storageChanged = (userId: string) => {
    poolsChanged();
    void storageNotices.usageChanged(userId);
    profileLibraryService
      .automaticChanged(userId)
      .catch(error => logger.warn('App', 'Could not apply a storage change yet', error));
  };
  const storageRequestsService = new StorageRequestsService({
    db,
    notifications: notificationService,
    auditLogService,
    isLimited: async userId => (await userStorage.sharedSpace(userId)) !== null,
    onStorageChanged: storageChanged,
  });
  const storagePoolsService = new StoragePoolsService({
    db,
    storage: userStorage,
    auditLogService,
    onChanged: poolsChanged,
  });
  const libraryViewService = new LibraryViewService({
    db,
    library: profileLibrary,
    storage: userStorage,
    requests: storageRequestsService,
  });
  const storageInventoryService = new StorageInventoryService({
    contentSources: db.getContentSourceRepository(),
    mediaLoadClient,
    userStorage,
    onRemoved: sourceId => profileLibraryService.sourceRemoved(sourceId),
    dataDir: configurationService.getOrThrow('DATA_DIR'),
    database: db,
  });
  const resourceUsageRecorder = new ResourceUsageRecorder({
    repository: db.getResourceUsageRepository(),
    enabled: collectDiagnostics,
    processes: {
      server: resourceUsage,
      catalog: () => catalogClient.resourceUsage(),
      list: () => listClient.resourceUsage(),
      sources: () => sourcesClientService.resourceUsage(),
      'media-load': () => mediaLoadClient.resourceUsage(),
    },
    storage: () => storageInventoryService.usage(),
  });
  configurationService.subscribeChanges(() => resourceUsageRecorder.settingsChanged());
  const preloadIntentService = new PreloadIntentService(
    playablePreparationService,
    sourceWarmupController,
    db.getProgressRepository(),
    sourceJourneys,
    () => audioPlaybackService.canConvertHevc()
  );
  const clamAvHost = configurationService.getOrThrow('CLAMAV_HOST');
  if (!clamAvHost)
    logger.warn(
      'App',
      'CLAMAV_HOST is not set: watch-once admits files after the extension and ffprobe checks with no antivirus scan. Add docker-compose.av.yml to scan.'
    );
  const clamAvService = clamAvHost
    ? new ClamAvService({
        host: clamAvHost,
        port: configurationService.getOrThrow('CLAMAV_PORT'),
        timeoutMs: configurationService.getOrThrow('CLAMAV_SCAN_TIMEOUT_MS'),
        mediaLoad: mediaLoadClient,
      })
    : undefined;
  const watchOnceService = new WatchOnceService({
    mediaLoad: mediaLoadClient,
    audio: audioPlaybackService,
    sources: db.getContentSourceRepository(),
    ...(clamAvService ? { clamAv: clamAvService } : {}),
    skipOversize: configurationService.getOrThrow('WATCH_ONCE_AV_SKIP_OVERSIZE'),
    probeOnly: configurationService.getOrThrow('WATCH_ONCE_AV_PROBE_ONLY'),
  });
  const watchOnceCleanup = new WatchOnceCleanupService({
    grants: db.getPlaybackGrantRepository(),
    progress: db.getProgressRepository(),
    watchOnce: watchOnceService,
    abandonedHours: () => configurationService.getOrThrow('WATCH_ONCE_ABANDONED_HOURS'),
  });
  const audioHuntService = new AudioHuntService({
    preparation: playablePreparationService,
    audio: audioPlaybackService,
    mediaLoad: mediaLoadClient,
    canReachPeers: () => sourceService.canRunPeerJobs(),
  });
  const episodeNumbering = new EpisodeNumberingService(db, catalogClient);
  // Read once: a change of it applies when the process restarts, as the worker starts with it
  const disableBackgroundTasks = configurationService.get('DISABLE_BACKGROUND_TASKS');
  const traktSyncService = new TraktSyncService(
    listClient,
    listService,
    db.getWatchEventRepository(),
    episodeNumbering,
    mediaService,
    notificationService,
    disableBackgroundTasks ? null : backgroundJobs
  );
  const progressService = new ProgressService(
    db,
    listClient,
    episodeNumbering,
    db.getPlaybackGrantRepository(),
    watchOnceCleanup
  );
  const mediaRatingRepository = new MediaRatingRepository(db);
  listService.usePersonalization(
    new HomeTasteService(progressService, mediaRatingRepository, catalogClient)
  );
  const betterVideoService = new BetterVideoService({
    preparation: playablePreparationService,
    audio: audioPlaybackService,
    mediaLoad: mediaLoadClient,
    pairing: syncPairingService,
    hasFailed: sourceId => sourceHealthService.hasFailed(sourceId),
    sources: async playable => {
      if (playable.kind === 'episode') {
        const season = await mediaService.getSeason(playable.showMediaId, playable.seasonNumber);
        const episode = season?.episodes.find(
          item => item.episodeNumber === playable.episodeNumber
        );
        if (!episode) return [];
        const matches = await sourceService.getSourcesForEpisode(episode.id);
        return matches.filter(match => match.matchKind === 'single').map(match => match.source);
      }
      const movie = await mediaService.getMovieByMediaId(playable.mediaId);
      return movie ? sourceService.getSourcesForMovie(movie.local.id) : [];
    },
    originalLanguage: async playable =>
      playable.kind === 'movie'
        ? ((await mediaService.getMovieByMediaId(playable.mediaId))?.detail.originalLanguage ??
          null)
        : ((await mediaService.getTVShowByMediaId(playable.showMediaId))?.detail.originalLanguage ??
          null),
  });
  const playbackSessionService = new PlaybackSessionService({
    journeys: sourceJourneys,
    db,
    preparation: playablePreparationService,
    config: configurationService,
    warmup: sourceWarmupController,
    storage: mediaLoadClient,
    audioPlaybackService,
    sourceHealth: sourceHealthService,
    downloads: mediaLoadClient,
    progress: db.getProgressRepository(),
    playedSources: db.getContentSourceRepository(),
    remux: tvRemuxService,
    watchOnce: watchOnceService,
    users: db.getUserRepository(),
    audioHunt: audioHuntService,
    sourcesClient: sourcesClientService,
    dualSource: syncedTracksService,
    betterVideo: betterVideoService,
    syncReports: syncPairingService,
  });
  const profilePurgeService = new ProfilePurgeService({
    db,
    library: profileLibraryService,
    lists: listClient,
    mediaLoad: mediaLoadClient,
    profiles: profileService,
    auditLogService,
    onPurged: () => void suspendedProfiles.sync(),
  });
  const suspendedProfiles = new SuspendedProfilesSync(db.getUserRepository(), listClient);
  const accountLifecycleService = new AccountLifecycleService({
    db,
    authService,
    playback: playbackSessionService,
    auditLogService,
    onStatusChanged: () => void suspendedProfiles.sync(),
    onStorageChanged: storageChanged,
  });
  const profileLinksService = new ProfileLinksService({
    db,
    lifecycle: accountLifecycleService,
    auditLogService,
    onProfileCreated: poolsChanged,
  });
  const audioSourcesService = new AudioSourcesService(
    mediaService,
    sourceService,
    db.getMediaProbeRepository(),
    () => audioPlaybackService.canConvertHevc()
  );
  const nextEpisodePrefetchService = new NextEpisodePrefetchService({
    journeys: sourceJourneys,
    sessions: playbackSessionService,
    preparation: playablePreparationService,
    downloads: mediaLoadClient,
    audioHunt: audioHuntService,
    languageSearch: audioSourcesService,
    audio: audioPlaybackService,
    subtitles: sourceSubtitlesService,
    remux: tvRemuxService,
    ttlMs: configurationService.getOrThrow('STREAM_TOKEN_EXPIRATION'),
  });
  // The server decides when the next episode downloads, from the viewer's progress.
  const nextEpisodeTrigger = new NextEpisodeTrigger({
    sessions: playbackSessionService,
    media: mediaService,
    sources: db.getContentSourceRepository(),
    downloads: mediaLoadClient,
    prefetch: nextEpisodePrefetchService,
  });
  progressService.onUpdate((userId, update) => {
    playbackSessionService.noteProgress(userId, update);
    void nextEpisodeTrigger.noteProgress(userId, update);
  });
  const playbackPiecesService = new PlaybackPiecesService(
    playbackSessionService,
    mediaLoadClient,
    db.getContentSourceRepository()
  );
  const realtimeGateway = new RealtimeGateway({
    authService,
    config: configurationService,
    preload: preloadIntentService,
    progress: progressService,
    catalog: catalogClient,
    playback: playbackSessionService,
    nextEpisode: nextEpisodePrefetchService,
    search: new RealtimeSearchChannel(
      new SearchService(catalogClient, new RecentSearchRepository(db))
    ),
    availability: sourceAvailabilityService,
    pieces: playbackPiecesService,
    network: mediaLoadClient,
    trakt: traktSyncService,
    limits: profileService,
  });
  const aiSubtitlesService = new AiSubtitlesService({
    config: configurationService,
    requestService,
    catalog: catalogClient,
  });
  const subtitlesService = new SubtitlesService({
    aiSubtitles: aiSubtitlesService,
    mayUseAiSubtitles: async userId =>
      (await db.getUserRepository().findById(userId))?.canUseAiSubtitles ?? false,
    config: configurationService,
    requestService,
    playbackSessionService,
    streamService,
    sourceSubtitles: sourceSubtitlesService,
    sourcesClient: sourcesClientService,
  });

  const serverService = {
    testable: false as const,
    _status: {
      status: 'initializing',
      details: 'Waiting for HTTP server to start',
      startedAt: Date.now(),
    } as ServiceInstanceStatus,
    getStatus(): ServiceInstanceStatus {
      return serverService._status;
    },
    reload: async () => {
      serverService._status = { status: 'ready' };
    },
  };
  configurationService.registerService('SERVER', serverService);
  configurationService.registerService('CATALOG', catalogClient);
  configurationService.registerService('LIST', listClient);
  configurationService.registerService('SOURCES', sourcesClientService);
  configurationService.registerService('MEDIA_LOAD', mediaLoadClient);
  configurationService.registerService('AI_SUBTITLES', aiSubtitlesService);

  // Run the configuration setup, if the environment is interactive the setup will guide the user into configuring all the unconfigured services
  // if it is not, it will still be possible through the frontend
  await configurationService.runSetup({
    forceReconfigure: forceReconfigure || configOnly,
    configOnly,
  });
  configurationService.registerService('QUEUE', backgroundJobs);
  // Create initial admin ( if it does not exist, also we do not create if the server runs in the mode that allows creating it from the frontend )
  await authService.configureUsers();

  const scheduleCoordinator = new ServiceScheduleCoordinator({
    jobs: backgroundJobs,
    config: configurationService,
    catalog: catalogClient,
    lists: listService,
    listClient,
  });
  if (disableBackgroundTasks) {
    logger.info('App', 'Background tasks disabled - running in on-demand mode only');
    // The reconciler tells media-load the pools otherwise
    poolsChanged();
  } else {
    logger.info('App', 'Starting background tasks...');
    const libraryCleanup = new LibraryCleanupService({
      db,
      view: libraryViewService,
      service: profileLibraryService,
      notifications: notificationService,
    });
    registerBackgroundJobHandlers({
      library: profileLibraryService,
      cleanUpLibrary: () => libraryCleanup.cleanUp(),
      reconcileLibrary: () => libraryReconciler.reconcile(),
      syncTrakt: (subjectId, attempt) => traktSyncService.sync(subjectId, attempt),
      backgroundJobs,
      cacheService,
      listService,
      listClient,
      mediaService,
      notificationService,
      sourceService,
      mediaLoadClient,
      progressService,
      playbackTargets: playbackTargetService,
      watchOnceCleanup,
      journeys: sourceJourneys,
      securityCleanup: createSecurityCleanup({
        'audit logs': () => auditLogService.cleanupOldLogs(),
        'source journeys': () =>
          db
            .getSourceJourneyRepository()
            .deleteStartedBefore(
              new Date(Date.now() - SOURCE_JOURNEY_RETENTION_DAYS * 24 * 60 * 60 * 1000)
            ),
        'QR login requests': () => qrLoginService.cleanup(),
        'expired refresh tokens': () => db.getRefreshTokenRepository().deleteExpired(),
        'ended invitations and reset links': () => profileLinksService.cleanup(),
        'deleted profiles': () => profilePurgeService.purgeDue(),
      }),
      storageCleanup: new StorageCleanupService({
        contentSources: db.getContentSourceRepository(),
        grants: db.getPlaybackGrantRepository(),
        titleEngagement: db.getTitleEngagementRepository(),
        library: profileLibrary,
        mediaLoadClient,
        config: configurationService,
      }),
      worker: backgroundWorker,
    });

    backgroundWorker.start();
  }
  scheduleCoordinator.start(!disableBackgroundTasks);

  const httpServer: { current?: ReturnType<typeof Bun.serve> } = {};
  let shutdownPromise: Promise<void> | undefined;

  // Graceful shutdown handlers. Stop accepting new work first, then drain
  // existing HTTP handlers before closing the services they depend on.
  const gracefulShutdown = (signal: string): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      logger.info('App', `Received ${signal}, shutting down gracefully...`);

      let drained = Promise.resolve();
      if (httpServer.current) {
        // Stops listening at once; resolves when the in-flight requests have finished.
        drained = httpServer.current.stop();
      }
      realtimeGateway.close();
      playbackPiecesService.close();
      tvPairingService.stop();
      syncPairingService.stop();
      await scheduleCoordinator.stop();
      catalogClient.stop();
      suspendedProfiles.stop();
      listClient.stop();
      sourceService.stop();
      sourcesClientService.stop();
      await backgroundWorker.stop();
      preloadIntentService.close();
      backgroundJobs.close();

      // Do not leave a request holding the database open indefinitely.
      await Promise.race([drained, new Promise<void>(resolve => setTimeout(resolve, 5_000))]);

      sourceSubtitlesService.close();
      await aiSubtitlesService.close();
      tvRemuxService.close();
      await audioPlaybackService.close();
      seekThumbnailService.close();
      // After the drain: open streams read through it.
      mediaLoadClient.stop();
      await auditLogService.close();
      await sourceJourneys.close();
      await resourceUsageRecorder.close();
      await stopHosts();
      await db.close();
      process.exit(0);
    })();
    return shutdownPromise;
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  const app = createRoutes({
    mediaRatingService: new MediaRatingService(mediaRatingRepository),
    storageInventoryService,
    authService,
    accountLifecycleService,
    profilePurgeService,
    profileLinksService,
    managedProfilesService: new ManagedProfilesService(
      db,
      listClient,
      auditLogService,
      userStorage,
      storageRequestsService
    ),
    profileLibraryService,
    libraryViewService,
    storageRequestsService,
    storagePoolsService,
    auditLogService,
    sourceJourneyService: new SourceJourneyService(
      db.getSourceJourneyRepository(),
      db.getUserRepository(),
      collectDiagnostics
    ),
    diagnosticsChartsService: new DiagnosticsChartsService({
      mediaLoadClient,
      sourcesClient: sourcesClientService,
      resources: db.getResourceUsageRepository(),
    }),
    catalogClient,
    configurationService,
    mediaService,
    sourceService,
    sourceAvailabilityService,
    listService,
    listClient,
    traktSyncService,
    sourcesClientService,
    magnetService,
    qrLoginService,
    profileService,
    mediaLoadClient,
    streamService,
    requestService,
    statsService,
    preloadIntentService,
    playbackSessionService,
    audioSourcesService,
    audioPlaybackService,
    seekThumbnailService,
    tvRemuxService,
    progressService,
    notificationService,
    subtitlesService,
    tvPairingService,
  });

  app.onError(handleError);

  const port = configurationService.getOrThrow('PORT');
  httpServer.current = Bun.serve({
    hostname: process.env.MIAUWATCH_BIND_HOST,
    port,
    // Bun closes a connection after this many idle seconds (default 10). A stream can wait
    // longer than that for its first pieces, so allow the maximum.
    idleTimeout: 255,
    fetch: (request, server) =>
      realtimeGateway.handles(request)
        ? realtimeGateway.upgrade(request, server)
        : app.fetch(request, server),
    websocket: realtimeGateway.websocket,
  });
  logger.info('App', `Server is listening on http://localhost:${port}`);
  serverService._status = { status: 'ready' };
  tvPairingService.start();
  resourceUsageRecorder.start();
} catch (error) {
  logger.error('App', `Error during application startup: `, error);
  process.exit(1);
}
