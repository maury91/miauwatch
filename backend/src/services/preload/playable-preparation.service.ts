import { logger } from '@logger';
import { UPGRADE_CLAIM_PREFIX } from '@miauwatch/service-contracts';
import type { Quality } from '@miauwatch/source-metadata-extractor';
import parseTorrent from 'parse-torrent';

import type { ContentSource } from '@entities/content-source.entity';
import type { EpisodeSource } from '@entities/episode-source.entity';
import { ErrorWithStatus } from '@errors/error-with-status.error';
import { ORIGINAL_AUDIO_LANGUAGE } from '@mytypes/language-preferences.types';
import type { PlayableRef } from '@mytypes/playable.types';
import type { PreloadWarmupSnapshot, PreloadWarmupState } from '@mytypes/preload.types';
import type { UserRepository } from '@repositories/user.repository';
import { currentJourney } from '@services/diagnostics/source-journey.recorder';
import type { MediaService } from '@services/media/media.service';
import type {
  LinkOptions,
  MediaLoadClientService,
} from '@services/media-load/media-load-client.service';
import { conversionLast, namedForConversion } from '@services/playback/conversion-alternatives';
import type { PlaybackTarget } from '@services/playback/playback-target';
import type { PlaybackTargetService } from '@services/playback/playback-target.service';
import {
  filterSources,
  filterVideoCodecSources,
  fitsBitrate,
  isStarved,
  type MaxVideoQuality,
  type PlayedSize,
  preferWithinBitrate,
  preferWithinQuality,
  qualityRank,
  type SourceLimits,
  sourcePictureStep,
  withinLimits,
} from '@services/playback/source-filters';
import type { MovieFileService } from '@services/source/movie-file.service';
import type { SourceService } from '@services/source/source.service';
import { isUsableSource } from '@services/source/source-availability.service';
import type { SourceHealthService } from '@services/source/source-health.service';
import { isHttpSource, knowsFiles } from '@services/source/source-transport';
import { containsPlayableVideo, isVideoFile, mainVideoPath } from '@services/source/video-files';
import { isAnimeDetail } from '@utils/media-language.util';
import {
  likelyHasAudio,
  madeForOtherLanguage,
  viewerLanguageFirst,
  viewerLanguages,
  wantedAudioFirst,
} from '@utils/release-language.util';
import { streamLanguageCode } from '@utils/stream-language.util';
import { byPlaybackRank } from '@utils/streaming-score.util';

import { type RaceOptions, raceSources } from './source-race';
import type { SourceWarmupController } from './source-warmup.controller';

export interface PlaybackPreferences {
  subtitleLanguage?: string;
  /** The browser's languages ("it-IT"); releases made for other languages rank last. */
  audioLanguages?: string[];
  /**
   * The audio language the viewer chose for this title (their profile's, the original resolved):
   * releases likely to have it rank first. Unset, the device's languages only demote others.
   */
  audioLanguage?: string;
  quality: Quality | 'auto';
  allowHevc: boolean;
  /**
   * The client decodes H.265 itself; `allowHevc` may also mean it is converted for it. Unset,
   * `allowHevc` tells. Sources whose name says they need converting rank after the rest.
   */
  decodesHevc?: boolean;
  /** The video codecs the client decodes, in ffprobe's names (a TV reports them). */
  supportedVideoCodecs?: string[];
  /** The highest average bitrate the client's connection sustains; leaner sources win. */
  maxBitrateKbps?: number;
  /** The highest picture class the viewer wants; sources within it win. */
  maxVideoQuality?: MaxVideoQuality;
}

/** What a bitrate cap needs to estimate a candidate's bitrate. */
interface BitrateBudget {
  runtimeSeconds: number;
  /** The bytes a candidate plays; the whole source by default. */
  sizeOf?: PlayedSize;
  /** The length of a candidate's file, null when unknown (its listed size may be wrong). */
  fileLengthOf?: PlayedSize;
}

/** Torrent files parsed for their episode file sizes, by source and file. */
const EPISODE_FILE_SIZES_LIMIT = 500;

export interface PreparedPlayable {
  playable: PlayableRef;
  source: ContentSource | null;
  /** The file to play. Episodes always know it; movies resolve it once they are warmed. */
  target: PlaybackTarget | null;
  state: 'cold' | 'metadata' | 'ready' | 'warming';
  warmup: PreloadWarmupSnapshot;
  /** Sources were found, but every one is known to hold no playable video. */
  exhausted?: boolean;
  /** Verified local data for this exact file, independent of the speculative warmup slot. */
  localStart?: 'complete' | 'opening';
  /** Sources were found, but none fits in storage, even after freeing what can be freed. */
  noRoom?: boolean;
  /** The source's file could not be checked now (an error, not a verdict): it is not ruled out. */
  unresolved?: boolean;
  /** The source's files are known and none is the playable (a pack without this movie). */
  ruledOut?: boolean;
  /** The race going on behind the direct link this start plays (see `playFirstLink`). */
  upgrade?: SourceUpgrade;
}

/** A better source being looked for while the first link that worked plays. */
export interface SourceUpgrade {
  /** Whether the race ended. */
  over: boolean;
  /** Its winner, already downloading. */
  sourceId?: number;
  /** Ends the race: nobody watches anymore. */
  stop(): void;
}

/** What the races of one start share, to play the first link that works. */
interface FirstLink {
  playing?: ContentSource;
  /** How many of the races hold a source for the start: they do so under the same claim. */
  held: Map<number, number>;
  /** The start went past its race without a winner: nothing is left to race behind a link. */
  raced?: boolean;
  found(result: PreparedPlayable): void;
}

/** Which candidate is being tried: `position` of `total` compatible sources. */
export interface SourceAttempt {
  sourceId: number;
  position: number;
  total: number;
}

export interface PreparationOptions {
  userId?: string;
  onProfileAudio?: (language: string) => void;
  through: 'catalog' | 'local' | 'metadata' | 'sources' | 'warm';
  preferences: PlaybackPreferences;
  workClass: 'background' | 'interactive';
  selection?: 'immediate' | 'quality';
  ownerKey?: string;
  signal?: AbortSignal;
  onSourceSelected?: (source: ContentSource) => void;
  /** Called before each candidate's file list is checked, so viewers can follow along. */
  onSourceAttempt?: (attempt: SourceAttempt) => void;
  /** Sources to leave out, e.g. the one a backup is being prepared for. */
  avoidSourceIds?: readonly number[];
  /**
   * Only sources this accepts are tried, checked before their files are resolved (which can
   * take a while for a pack fetched from peers).
   */
  acceptSource?: (source: ContentSource) => boolean;
  /**
   * Only direct links likely to have the viewer's audio, after asking their providers for the
   * title: what is played when its torrents don't deliver.
   */
  directOnly?: boolean;
  /**
   * Play the first direct link that works, and race on behind it for a better picture
   * (`PreparedPlayable.upgrade`). For viewers who can be moved to one while they watch.
   */
  playFirstLink?: boolean;
  /** Set by the service on the races of such a start. */
  firstLink?: FirstLink;
  /** The source the viewer chose (one in another language): played while it is a candidate. */
  sourceId?: number;
  /**
   * Sources already downloading for this playable (the next episode's prefetch): picked after a
   * stored one and before the ranking, so playback opens on the data fetched ahead.
   */
  preferSourceIds?: readonly number[];
  /** The file selected by the language search, including its highest-ranked fallback. */
  languagePrefetchSourceId?: number;
  /** With `warm`: resolve the file to play but leave warming to the caller. */
  resolveOnly?: boolean;
  /** With `warm`: where playback will resume, as a fraction (0–1) of the playable's duration. */
  resumeFraction?: number;
}

/**
 * The source the viewer chose, alone, while it is among the candidates; the candidates as they
 * are otherwise (it was left out, or isn't known). Applied once storage has ruled sources out,
 * and the other candidates stay the fallback when the chosen one turns out unplayable.
 */
function chosen<T>(
  candidates: T[],
  sourceId: number | undefined,
  idOf: (candidate: T) => number = candidate => (candidate as { id: number }).id,
  /** Whether a candidate can be picked at all (codec, known video): the chosen one must be. */
  playable: (candidate: T) => boolean = () => true
): T[] {
  if (sourceId === undefined) return candidates;
  const only = candidates.filter(candidate => idOf(candidate) === sourceId && playable(candidate));
  return only.length ? only : candidates;
}

/** Record in the current journey the sources ruled out because they cannot fit in storage. */
function recordNoRoom(sourceIds: ReadonlySet<number>): void {
  currentJourney()?.event('selection', {
    status: 'ruled_out',
    reason: 'no_room',
    data: { sourceIds: [...sourceIds] },
  });
}

/**
 * How long a start may take to find its source before direct links are looked for beside it: what
 * is stored or known resolves well within it, a torrent without peers takes half a minute.
 */
const DIRECT_SEARCH_DELAY_MS = 1_500;
/** The same when sources race: only a stored copy, which starts within this, spares the search. */
const RACED_DIRECT_DELAY_MS = 300;
/**
 * The heaviest film picked for a viewer who left the quality to the server, in kbit/s: a 4K disc's.
 * Above it ("103 GB") a start is slow, and making room for the file costs everyone's stored ones.
 */
const HEAVIEST_AUTOMATIC_KBPS = 60_000;

/**
 * How long to wait for the first sources of a title nobody looked for yet; the wait ends with the
 * first one this client can play. A start waits longer: giving up tells the viewer the title isn't
 * available.
 */
function lookupTimeoutMs(options: PreparationOptions): number {
  if (options.workClass !== 'interactive') return 500;
  return options.selection === 'immediate' && !options.directOnly ? 15_000 : 3_000;
}

/** How long a title is taken to be when the catalog doesn't say. */
const DEFAULT_RUNTIME_SECONDS = { movie: 2 * 60 * 60, episode: 45 * 60 };
/**
 * The length an episode's bitrate is estimated with when the catalog doesn't say. Short, so the
 * estimate errs high: a file too heavy for the viewer's limit would stall playback.
 */
const UNKNOWN_EPISODE_LIMIT_SECONDS = 20 * 60;

/**
 * Files looked up for their real size in one choice while the listed one is ignored (a pack's may
 * be the whole season's); past these, the listed size rules out the sources over the viewer's limit.
 */
const MAX_UNLISTED_LOOKUPS = 4;

/** Sources tried for one preparation before reporting the last result. */
const MAX_SOURCE_ATTEMPTS = 8;

export interface PlayablePreparationServiceOptions {
  users?: Pick<UserRepository, 'findAudioPreference'>;
  mediaService: MediaService;
  sourceService: SourceService;
  warmup?: SourceWarmupController;
  storage?: PreparationStorage;
  targets?: Pick<PlaybackTargetService, 'forEpisode' | 'forMovie'>;
  /** Finds a movie's file in a pack; without it the largest video is taken. */
  movieFiles?: Pick<MovieFileService, 'pathIn'>;
  sourceHealth?: Pick<SourceHealthService, 'hasFailed'>;
  /** How many sources a start tries at once (`SOURCE_RACE_SIZE`); 1, the default here, is one. */
  raceSize?: () => number;
}

/** Verified playback time from the resume position that makes a source ready to resume. */
const RESUME_READY_SECONDS = 30;

/** Stored copies, and whether a playback has room (an engine without the check skips it). */
type PreparationStorage = Partial<
  Pick<
    MediaLoadClientService,
    | 'getPlaybackHealth'
    | 'getRangeProgress'
    | 'getTimeCoverage'
    | 'getWarmupTargetBytes'
    | 'isFileComplete'
    | 'isRangeVerified'
    | 'playbackFits'
    | 'releaseClaims'
    | 'storedLayout'
    | 'warmSource'
  >
> &
  Pick<MediaLoadClientService, 'getStorageStates'>;

/** Shared inline preparation seam for focus, details, and Watch. */
export class PlayablePreparationService {
  private readonly users?: PlayablePreparationServiceOptions['users'];
  private readonly mediaService: MediaService;
  private readonly sourceService: SourceService;
  private readonly warmup?: SourceWarmupController;
  private readonly storage?: PreparationStorage;
  private readonly targets?: Pick<PlaybackTargetService, 'forEpisode' | 'forMovie'>;
  private readonly movieFiles?: Pick<MovieFileService, 'pathIn'>;
  private readonly sourceHealth?: Pick<SourceHealthService, 'hasFailed'>;
  private readonly raceSize: () => number;

  constructor({
    users,
    mediaService,
    sourceService,
    warmup,
    storage,
    targets,
    movieFiles,
    sourceHealth,
    raceSize = () => 1,
  }: PlayablePreparationServiceOptions) {
    this.users = users;
    this.mediaService = mediaService;
    this.sourceService = sourceService;
    this.warmup = warmup;
    this.storage = storage;
    this.targets = targets;
    this.movieFiles = movieFiles;
    this.sourceHealth = sourceHealth;
    this.raceSize = raceSize;
  }

  // Read only when the client omitted its choice. The catalog request runs concurrently.
  private async withProfile<T extends { detail: Parameters<typeof isAnimeDetail>[0] }>(
    lookup: Promise<T | null>,
    options: PreparationOptions
  ): Promise<[T | null, PreparationOptions]> {
    if (
      !options.userId ||
      options.preferences.audioLanguage ||
      !this.users ||
      options.through === 'catalog'
    )
      return [await lookup, options];
    const [media, audio] = await Promise.all([
      lookup,
      this.users.findAudioPreference(options.userId),
    ]);
    if (!media || !audio) return [media, options];
    const choice = audio.anime && isAnimeDetail(media.detail) ? audio.anime : audio.default;
    const language = streamLanguageCode(
      choice === ORIGINAL_AUDIO_LANGUAGE ? media.detail.originalLanguage : choice
    );
    if (language === 'und' || !/^[a-z]{2,3}$/.test(language)) return [media, options];
    options.onProfileAudio?.(language);
    return [
      media,
      { ...options, preferences: { ...options.preferences, audioLanguage: language } },
    ];
  }

  private readonly episodeFileSizeCache = new Map<string, PlayedFile | null>();

  /**
   * Prepare a playable through catalog lookup, source discovery, metadata resolution, or payload warmup.
   * Missing catalog data and empty source lists return a cold result with no source.
   * Completed local downloads take priority over fresh torrents, unless they exceed the client's
   * bitrate cap. Quality ranks copies within that group; HEVC compatibility still applies. With
   * a bitrate cap, copies within it rank first and the rest follow from the leanest (episodes by
   * their own file in a pack, against the show's typical episode length). workClass sets the discovery wait budget.
   * Metadata-resolution failures permit fallback selection, and warmup failures retain the source.
   * Lookup and source-selection callback errors propagate; observed cancellation rejects with
   * AbortError, or with an in-flight error if cancellation coincides with a failure.
   */
  async prepare(playable: PlayableRef, options: PreparationOptions): Promise<PreparedPlayable> {
    const starting =
      options.selection === 'immediate' && options.through === 'warm' && !options.sourceId;
    if (starting && !options.directOnly) return this.prepareBesideDirect(playable, options);
    if (starting && options.playFirstLink && this.raceDriver())
      return this.prepareFirstLink(playable, options);
    return this.prepareFrom(playable, options);
  }

  /** The first direct link that works, with nothing raced behind it. */
  private async prepareFirstLink(
    playable: PlayableRef,
    options: PreparationOptions
  ): Promise<PreparedPlayable> {
    const early = Promise.withResolvers<PreparedPlayable>();
    const rest = new AbortController();
    const race = this.prepareFrom(playable, {
      ...options,
      firstLink: { found: early.resolve, held: new Map() },
      signal: options.signal ? AbortSignal.any([options.signal, rest.signal]) : rest.signal,
    });
    try {
      return await Promise.race([early.promise, race]);
    } finally {
      rest.abort();
      race.catch(() => undefined);
    }
  }

  /**
   * Prepare a start and, when that takes a while, look for a direct link beside it: the first to
   * have a file to play wins, and the other is cancelled.
   */
  private async prepareBesideDirect(
    playable: PlayableRef,
    options: PreparationOptions
  ): Promise<PreparedPlayable> {
    const cancelled = { usual: new AbortController(), direct: new AbortController() };
    const early = Promise.withResolvers<PreparedPlayable>();
    const firstLink: FirstLink | undefined =
      options.playFirstLink && this.raceDriver()
        ? { found: early.resolve, held: new Map() }
        : undefined;
    const signalOf = (controller: AbortController) =>
      options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const usual = this.prepareFrom(playable, {
      ...options,
      ...(firstLink ? { firstLink } : {}),
      signal: signalOf(cancelled.usual),
      onSourceAttempt: attempt => {
        if (!cancelled.usual.signal.aborted && !firstLink?.playing)
          options.onSourceAttempt?.(attempt);
      },
      onSourceSelected: source => {
        if (!cancelled.usual.signal.aborted && !firstLink?.playing)
          options.onSourceSelected?.(source);
      },
    });
    /** Play a link; the usual start races on behind it, joined by links found from now on. */
    const playLink = (link: PreparedPlayable): PreparedPlayable => {
      cancelled.direct.abort();
      if (firstLink?.raced) cancelled.usual.abort();
      const upgrade: SourceUpgrade = { over: false, stop: () => cancelled.usual.abort() };
      void usual
        .then(
          ({ source, target }) => {
            if (source && target && source.id !== link.source?.id) upgrade.sourceId = source.id;
          },
          () => undefined
        )
        .finally(() => (upgrade.over = true));
      if (link.source) options.onSourceSelected?.(link.source);
      return { ...link, upgrade };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = await Promise.race([
      early.promise,
      usual.then(
        () => false,
        () => false
      ),
      new Promise<true>(resolve => {
        timer = setTimeout(
          () => resolve(true),
          this.raceDriver() ? RACED_DIRECT_DELAY_MS : DIRECT_SEARCH_DELAY_MS
        );
      }),
    ]);
    clearTimeout(timer);
    if (typeof slow === 'object') return playLink(slow);
    if (!slow) return usual;
    const direct = this.prepareFrom(playable, {
      ...options,
      ...(firstLink ? { firstLink } : {}),
      directOnly: true,
      resolveOnly: true,
      signal: signalOf(cancelled.direct),
      onSourceAttempt: undefined,
      onSourceSelected: undefined,
    }).then(
      result => (result.target ? result : null),
      () => null
    );
    const first = await Promise.race([
      early.promise.then(playLink),
      direct,
      usual.then(
        result => (result.target ? null : direct),
        () => direct
      ),
    ]);
    if (!first) {
      cancelled.direct.abort();
      return usual;
    }
    if (first.upgrade) return first;
    cancelled.usual.abort();
    usual.catch(() => undefined);
    if (first.source) options.onSourceSelected?.(first.source);
    return first;
  }

  private async prepareFrom(
    playable: PlayableRef,
    options: PreparationOptions
  ): Promise<PreparedPlayable> {
    if (playable.kind === 'episode') return this.prepareEpisode(playable, options);

    this.throwIfAborted(options.signal);
    const [media, resolved] = await this.withProfile(
      this.mediaService.getMovieByMediaId(playable.mediaId),
      options
    );
    options = resolved;
    this.throwIfAborted(options.signal);
    if (!media) {
      return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
    }
    currentJourney()?.label(media.local.title);
    if (options.through === 'catalog') {
      return { playable, source: null, target: null, state: 'metadata', warmup: emptyWarmup() };
    }

    options = this.withDirectOnly(options);
    const lookup = {
      id: media.local.id,
      mediaId: media.local.mediaId,
      releaseDate: media.local.releaseDate,
      imdbId: media.local.imdbId,
      title: media.local.title,
      contentDirectoriesSearched: media.local.contentDirectoriesSearched,
    };
    if (options.directOnly) {
      const searched = this.sourceService.searchDirectLinks(
        { movie: lookup },
        options.preferences.audioLanguage
      );
      // The race can start with the first links: slower providers' ones join it.
      if (this.raceDriver())
        await this.firstDirectLink(searched, options, () =>
          this.sourceService.getSourcesForMovie(media.local.id)
        );
      else await searched;
      this.throwIfAborted(options.signal);
    }
    /** Sources that cannot fit in storage, found when playback is about to start. */
    let noRoom = new Set<number>();
    /** Packs of films this movie is not in: they stay usable for the films they hold. */
    const withoutMovie = new Set<number>();
    const fileOf = async (source: ContentSource) => {
      const file = await this.movieFile(media.local.id, source);
      if (file?.absent) withoutMovie.add(source.id);
      return file;
    };
    // The pinned source is never avoided: a viewer may pick again one that failed before.
    const avoided = (sourceId: number) =>
      sourceId !== options.sourceId && !!options.avoidSourceIds?.includes(sourceId);
    const heavy = (source: ContentSource) =>
      source.id !== options.sourceId &&
      options.preferences.quality === 'auto' &&
      !fitsBitrate(source, HEAVIEST_AUTOMATIC_KBPS, media.local.runtime * 60);
    /** Heavy sources worth playing anyway: the ones stored here. */
    let keptHeavy = new Set<number>();
    const lighter = (list: ContentSource[]) => {
      const light = list.filter(source => !heavy(source) || keptHeavy.has(source.id));
      return light.some(pickable) ? light : list;
    };
    const avoid = (list: ContentSource[]) =>
      list.filter(
        source =>
          !avoided(source.id) &&
          !noRoom.has(source.id) &&
          !withoutMovie.has(source.id) &&
          (options.acceptSource?.(source) ?? true)
      );
    const pickable = (source: ContentSource) =>
      isUsableSource(source) && filterVideoCodecSources([source], options.preferences).length > 0;
    /** Every eligible source: the fallbacks when the viewer's choice turns out unplayable. */
    let eligible =
      options.through === 'local'
        ? avoid(await this.sourceService.getSourcesForMovie(media.local.id))
        : await this.sourceService
            .getSourcesForMovieWithOnDemandSearch(
              lookup,
              lookupTimeoutMs(options),
              options.preferences.audioLanguage,
              // A batch with nothing this client can play waits for the next one
              found => avoid(found).some(pickable)
            )
            .then(avoid);
    if (options.through !== 'local' && eligible.some(heavy)) {
      keptHeavy = await this.storedSourceIds(eligible.filter(heavy).map(source => source.id));
      eligible = lighter(eligible);
    }
    this.throwIfAborted(options.signal);
    if (!eligible.length) {
      return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
    }
    if (!eligible.some(isUsableSource)) return exhausted(playable);
    if (options.selection === 'immediate' && !options.sourceId && options.through === 'warm') {
      const complete = await this.storedSourceIds(eligible.map(source => source.id));
      const fast = await this.immediate(
        eligible,
        options,
        media.local.runtime * 60,
        complete,
        async source => {
          const file = await fileOf(source);
          if (!(await this.coversMovie(source.id, file, complete))) complete.delete(source.id);
          return file;
        },
        source => this.resolveMovieTarget(media.local.id, source)
      );
      if (fast && !options.firstLink?.playing) {
        this.reportAttempt(eligible, fast.source, options, complete);
        return { ...fast.result, playable };
      }
      const raced = await this.race(
        playable,
        eligible,
        options,
        media.local.runtime * 60,
        fileOf,
        (source, link) => this.resolveMovieTarget(media.local.id, source, link),
        async () => lighter(avoid(await this.sourceService.getSourcesForMovie(media.local.id)))
      );
      if (raced) {
        if (raced.source) this.reportAttempt(eligible, raced.source, options, complete);
        return raced;
      }
    }
    if (options.through === 'warm') {
      // Playback streams only the main video: size by it, once the torrent's files are known
      const usable = eligible.filter(isUsableSource);
      const files = await Promise.all(usable.map(fileOf));
      noRoom = await this.withoutRoom(
        usable.map((source, index) => ({
          sourceId: source.id,
          bytes: files[index]?.length ?? 0,
          path: files[index]?.path,
        })),
        options
      );
      if (noRoom.size) recordNoRoom(noRoom);
      eligible = avoid(eligible);
      if (!eligible.some(isUsableSource))
        return noRoom.size ? withoutRoomResult(playable) : exhausted(playable);
    }
    let sources = chosen(eligible, options.sourceId, undefined, pickable);
    if (options.through !== 'local' && !sources.some(source => source.hasVideo === true)) {
      // Nothing verified yet: check the candidates in the background, well before Watch.
      this.sourceService.requestMovieVerification(media.local.id, 10);
    }
    let candidates = filterVideoCodecSources(sources, options.preferences);
    // Every eligible source, not only the chosen one: a stored fallback is not judged by its swarm.
    const complete = await this.storedSourceIds(
      filterVideoCodecSources(eligible, options.preferences).map(source => source.id)
    );
    // A pack stored for another of its films has not this one.
    await Promise.all(
      eligible
        .filter(source => complete.has(source.id))
        .map(async source => {
          if (!(await this.coversMovie(source.id, await fileOf(source), complete)))
            complete.delete(source.id);
        })
    );
    if (options.through === 'local') {
      // A stored pack without this movie must not hide another stored copy.
      sources = avoid(sources);
      candidates = avoid(candidates);
    }
    const completedSources = candidates.filter(source => complete.has(source.id));
    this.throwIfAborted(options.signal);
    if (!complete.size)
      this.readyRace(eligible, options, () =>
        this.sourceService.searchDirectLinks({ movie: lookup }, options.preferences.audioLanguage)
      );
    const runtimeSeconds = media.local.runtime > 0 ? media.local.runtime * 60 : undefined;
    const bitrate = runtimeSeconds ? { runtimeSeconds } : undefined;
    // A finished download over the client's bitrate cap would stall it, and one above the viewer's
    // picture class is not what they want: fetch one within them.
    const storedWithinCap = (list: ContentSource[]) =>
      list.filter(
        source =>
          complete.has(source.id) && withinLimits(source, options.preferences, runtimeSeconds)
      );
    const localSource = this.select(
      storedWithinCap(completedSources),
      options.preferences,
      false,
      bitrate,
      complete
    );
    const slot =
      options.through === 'warm' || options.through === 'local' ? this.warmup?.getState?.() : null;
    const warmSourceId =
      slot?.playableKey === playableKey(playable) &&
      (slot.state === 'ready' || slot.state === 'warming')
        ? slot.sourceId
        : undefined;
    const usableSource =
      (options.selection === 'quality' && !options.sourceId
        ? this.qualitySource(
            sources,
            options,
            runtimeSeconds
              ? {
                  runtimeSeconds,
                  fileLengthOf: await this.movieFileLengths(media.local.id, sources),
                }
              : undefined,
            complete
          )
        : localSource) ??
      this.select(sources, options.preferences, true, bitrate, complete, warmSourceId);
    if (options.through === 'local') {
      if (usableSource) {
        const file = await fileOf(usableSource);
        const stored = complete.has(usableSource.id);
        if (
          file?.playable &&
          (stored || (await this.startVerified(usableSource.id, file, options.resumeFraction)))
        ) {
          return {
            playable,
            source: usableSource,
            target: { source: usableSource, filePath: file.path, matchKind: 'movie' },
            state: 'ready',
            localStart: stored ? 'complete' : 'opening',
            warmup: emptyWarmup('ready'),
          };
        }
      }
      return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
    }
    if (options.through === 'sources') {
      const source =
        usableSource ?? this.select(sources, options.preferences, false, bitrate, complete);
      if (source) options.onSourceSelected?.(source);
      return {
        playable,
        source,
        target: null,
        state: 'metadata',
        warmup: emptyWarmup(),
      };
    }
    const movieTarget = (source: ContentSource) => this.resolveMovieTarget(media.local.id, source);
    // A source can turn out to hold no video (a fake torrent); try the next candidates.
    const finishMovie = async (
      first: ContentSource,
      fallback?: ContentSource
    ): Promise<PreparedPlayable> => {
      const tried = new Set<number>();
      let source = first;
      for (;;) {
        tried.add(source.id);
        this.reportAttempt(sources, source, options, complete);
        const result = await this.finish(playable, source, options, movieTarget);
        if (!result.target && fallback && !tried.has(fallback.id)) {
          source = fallback;
          continue;
        }
        if (result.ruledOut) withoutMovie.add(source.id);
        const rejected =
          result.ruledOut || source.hasVideo === false || this.hasFailed(source.id, complete);
        if (result.target || !rejected) return result;
        if (!avoid(eligible).some(isUsableSource)) return exhausted(playable);
        if (tried.size >= MAX_SOURCE_ATTEMPTS) return result;
        const untried = (list: ContentSource[]) => list.filter(item => !tried.has(item.id));
        const remaining = untried(sources);
        const pool = remaining.length ? remaining : untried(eligible);
        // A stored copy within the cap goes first, as it would have without the failed choice.
        const next =
          this.select(storedWithinCap(pool), options.preferences, false, bitrate, complete) ??
          this.select(pool, options.preferences, false, bitrate, complete);
        if (!next || this.hasFailed(next.id, complete)) return result;
        source = next;
      }
    };
    const language = options.preferences.audioLanguage;
    if (
      options.through === 'warm' &&
      !options.sourceId &&
      language &&
      (!usableSource || !likelyHasAudio(usableSource, language))
    ) {
      // The ready-file filter can hide every matching release. Keep the current slot
      // intact while resolving just the highest-ranked language matches.
      const matches = this.sortCandidates(
        sources,
        options.preferences,
        false,
        bitrate,
        complete
      ).filter(source => likelyHasAudio(source, language) && !this.hasFailed(source.id, complete));
      // Among the matches with known files, as `select` picks: the requested quality first.
      const ready = this.select(
        matches.filter(source => knowsFiles(source)),
        options.preferences,
        false,
        bitrate,
        complete
      );
      const pending = matches.filter(source => !isHttpSource(source) && !source.file).slice(0, 4);
      if (ready || pending.length) {
        const match =
          ready ?? (await this.resolveAudioMatch(pending, language, options, !!usableSource));
        this.throwIfAborted(options.signal);
        if (match) {
          sources = sources.map(source => (source.id === match.id ? match : source));
          return finishMovie(match, usableSource ?? undefined);
        }
        if (!usableSource) {
          // Metadata can rule out fake releases. Re-read before falling back to a magnet.
          eligible = avoid(await this.sourceService.getSourcesForMovie(media.local.id));
          this.throwIfAborted(options.signal);
          sources = eligible;
          if (!eligible.some(isUsableSource)) return exhausted(playable);
          const fallback =
            this.select(sources, options.preferences, true, bitrate, complete) ??
            this.select(sources, options.preferences, false, bitrate, complete);
          if (fallback) return finishMovie(fallback);
        }
      }
    }
    if (usableSource) {
      return finishMovie(usableSource);
    }
    // The viewer's choice, still without its file list: its peers send that list too, so start
    // it now. Asking the metadata caches first cost a minute when they didn't have it.
    const pinned = sources.length === 1 ? sources[0] : undefined;
    if (options.through === 'warm' && pinned && pinned.id === options.sourceId) {
      return finishMovie(pinned);
    }

    let fallbackSource = this.select(sources, options.preferences, false, bitrate, complete);
    const metadataCandidates = this.sortCandidates(
      sources,
      options.preferences,
      false,
      bitrate,
      complete
    )
      .filter(source => !source.file)
      .slice(0, 2);
    for (const source of metadataCandidates) {
      this.throwIfAborted(options.signal);
      if (!source.file) {
        try {
          await this.sourceService.processSourceMetadata(source.id);
        } catch (error) {
          if (options.signal?.aborted) throw error;
          // A source can still be prepared directly from its magnet link. Metadata
          // resolution is an optimization for selection, not a playback prerequisite.
        }
        this.throwIfAborted(options.signal);
      }
      eligible = avoid(await this.sourceService.getSourcesForMovie(media.local.id));
      sources = chosen(eligible, options.sourceId, undefined, pickable);
      const selected = this.select(sources, options.preferences, true, bitrate, complete);
      if (selected) {
        return finishMovie(selected);
      }
      fallbackSource = this.select(sources, options.preferences, false, bitrate, complete);
    }

    if (fallbackSource && options.through === 'warm') {
      return finishMovie(fallbackSource);
    }
    return {
      playable,
      source: fallbackSource,
      target: null,
      state: 'metadata',
      warmup: emptyWarmup(),
    };
  }

  /** Use the first playable match. Slow lookups can still fill the shared metadata cache. */
  private async resolveAudioMatch(
    candidates: ContentSource[],
    language: string,
    options: PreparationOptions,
    hasFallback: boolean
  ): Promise<ContentSource | undefined> {
    const signal = options.signal;
    this.throwIfAborted(signal);
    const stop = new AbortController();
    const cancel = () => stop.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(
      cancel,
      hasFallback && options.workClass === 'interactive' ? 1500 : 5000
    );
    try {
      const first = Promise.any(
        candidates.map(async candidate => {
          const source = await this.sourceService.processSourceMetadata(candidate.id);
          stop.signal.throwIfAborted();
          if (
            !source ||
            !filterSources([source], options.preferences).length ||
            this.hasFailed(source.id) ||
            !likelyHasAudio(source, language) ||
            !(options.acceptSource?.(source) ?? true)
          )
            throw Error('Unavailable audio match');
          return source;
        })
      ).catch(() => undefined);
      return await Promise.race([
        first,
        new Promise<undefined>(resolve =>
          stop.signal.addEventListener('abort', () => resolve(undefined), { once: true })
        ),
      ]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      stop.abort();
    }
  }

  private async prepareEpisode(
    playable: Extract<PlayableRef, { kind: 'episode' }>,
    options: PreparationOptions
  ): Promise<PreparedPlayable> {
    this.throwIfAborted(options.signal);
    const [show, resolved] = await this.withProfile(
      this.mediaService.getTVShowByMediaId(playable.showMediaId),
      options
    );
    options = resolved;
    if (!show)
      return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
    if (options.through === 'catalog')
      return { playable, source: null, target: null, state: 'metadata', warmup: emptyWarmup() };
    const [season] = await Promise.all([
      this.mediaService.getSeason(playable.showMediaId, playable.seasonNumber),
      options.through !== 'local' ? this.mediaService.markShowAsWatching(show.local.id) : undefined,
    ]);
    this.throwIfAborted(options.signal);
    const episode = season?.episodes.find(item => item.episodeNumber === playable.episodeNumber);
    if (!episode)
      return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
    currentJourney()?.label(
      `${show.local.name} S${String(playable.seasonNumber).padStart(2, '0')}E${String(playable.episodeNumber).padStart(2, '0')}`
    );

    /** The episode's length, else its show's usual one; 0 when neither is known. */
    const runtimeSeconds = (episode.runtime || show.local.episodeRuntime || 0) * 60;
    /** What bitrate limits are held to: a missing length must not lift them. */
    const limitSeconds = runtimeSeconds || UNKNOWN_EPISODE_LIMIT_SECONDS;

    options = this.withDirectOnly(options);
    const activating =
      options.through === 'warm' && options.workClass === 'interactive' && !options.resolveOnly;
    const eligibleMatch = (match: EpisodeSource) =>
      !!match.videoFilePath &&
      // The pinned source is never avoided: a viewer may pick again one that failed before.
      (match.source.id === options.sourceId ||
        !options.avoidSourceIds?.includes(match.source.id)) &&
      (options.acceptSource?.(match.source) ?? true) &&
      filterVideoCodecSources([match.source], options.preferences).length > 0;
    let local: Map<number, EpisodeSource> | undefined;
    const verifiedOpenings = new Set<EpisodeSource>();
    const hasOpening = async (match: EpisodeSource, file: PlayedFile) => {
      if (verifiedOpenings.has(match)) return true;
      if (!(await this.startVerified(match.source.id, file, options.resumeFraction))) return false;
      verifiedOpenings.add(match);
      return true;
    };
    const lookup: Parameters<SourceService['getSourcesForEpisodeWithOnDemandSearch']>[0] = {
      ...(options.through === 'local' ? { localOnly: true } : {}),
      locallyPlayable:
        options.through === 'warm' && !options.resolveOnly
          ? async candidates => {
              const usable = candidates.filter(
                match => eligibleMatch(match) && isUsableSource(match.source)
              );
              if (
                options.selection === 'immediate' &&
                !options.sourceId &&
                usable.some(({ source }) => isHttpSource(source) && this.credible(source, options))
              )
                return true;
              const stored = await this.storedEpisodeMatches(usable);
              // Selection puts a stored or prefetched copy first only within the viewer's limits
              // (a chosen source plays whatever its bitrate): one over them would not be played.
              const maxBitrateKbps = options.preferences.maxBitrateKbps;
              const sizeOf =
                maxBitrateKbps && options.sourceId === undefined
                  ? // Each source by the file selection measures: its stored one, else its first.
                    await this.episodeFileSizes([...stored.values(), ...usable])
                  : undefined;
              const played = (match: EpisodeSource) =>
                options.sourceId !== undefined ||
                withinLimits(match.source, options.preferences, limitSeconds, sizeOf);
              const complete =
                options.sourceId !== undefined
                  ? stored.has(options.sourceId)
                  : [...stored.values()].some(played);
              if (!complete) {
                const slot = this.warmup?.getState?.();
                const focused =
                  slot?.playableKey === playableKey(playable) ? slot.sourceId : undefined;
                const ahead = usable.find(match =>
                  options.sourceId !== undefined
                    ? match.source.id === options.sourceId
                    : (options.preferSourceIds?.includes(match.source.id) ||
                        focused === match.source.id) &&
                      played(match)
                );
                if (!ahead || this.hasFailed(ahead.source.id)) return false;
                const file = (await this.episodeFiles([ahead]))(ahead.source);
                if (!file?.playable || !(await hasOpening(ahead, file))) return false;
              }
              local = stored;
              return true;
            }
          : undefined,
      episodeId: episode.id,
      showMediaId: show.local.mediaId,
      showTitle: show.local.name,
      showTmdbId: show.local.mediaId,
      showYear: show.local.firstAirDate ? Number(show.local.firstAirDate.slice(0, 4)) : null,
      showImdbId: show.local.imdbId ?? null,
      seasonNumber: playable.seasonNumber,
      episodeNumber: playable.episodeNumber,
      episodeTitle: episode.name,
      providerSeasonNumber: episode.providerSeasonNumber,
      providerEpisodeNumber: episode.providerEpisodeNumber,
      airDate: episode.airDate,
      ...(options.preferences.audioLanguage
        ? { audioLanguage: options.preferences.audioLanguage }
        : {}),
      ...(options.acceptSource ? { acceptSource: options.acceptSource } : {}),
    };
    if (options.directOnly) {
      await this.sourceService.searchDirectLinks({ episode: lookup });
      this.throwIfAborted(options.signal);
    }
    const matches = await this.sourceService.getSourcesForEpisodeWithOnDemandSearch(lookup);
    this.throwIfAborted(options.signal);
    /** Every eligible match: the fallbacks when the viewer's choice turns out unplayable. */
    const eligible = matches.filter(eligibleMatch);
    if (eligible.length && !eligible.some(match => isUsableSource(match.source)))
      return exhausted(playable);
    if (options.selection === 'immediate' && !options.sourceId && options.through === 'warm') {
      const exact = eligible.filter(match => match.matchKind === 'single');
      const pool = exact.length ? exact : eligible;
      const stored = local ?? (await this.storedEpisodeMatches(pool));
      const complete = new Set(stored.keys());
      const matchOf = (source: ContentSource) =>
        stored.get(source.id) ?? pool.find(match => match.source.id === source.id)!;
      const targetOf = async (
        source: ContentSource,
        link?: LinkOptions
      ): Promise<PlaybackTarget | null> =>
        this.targets
          ? this.targets.forEpisode(matchOf(source), link)
          : {
              source,
              filePath: matchOf(source).videoFilePath!,
              matchKind: matchOf(source).matchKind,
            };
      const fast = await this.immediate(
        pool.map(match => match.source),
        options,
        limitSeconds,
        complete,
        async source => (await this.episodeFiles([matchOf(source)]))(source),
        targetOf
      );
      if (fast && !options.firstLink?.playing) {
        this.reportAttempt(
          pool.map(match => match.source),
          fast.source,
          options,
          complete
        );
        return { ...fast.result, playable };
      }
      const raced = await this.race(
        playable,
        pool.map(match => match.source),
        options,
        runtimeSeconds,
        async source => (await this.episodeFiles([matchOf(source)]))(source),
        targetOf
      );
      if (raced) {
        if (raced.source)
          this.reportAttempt(
            pool.map(match => match.source),
            raced.source,
            options,
            complete
          );
        return raced;
      }
    }
    if (options.through === 'warm' && eligible.length) {
      // A season pack streams only the episode's file: its own size, once the torrent is known
      const fileOf = await this.episodeFiles(eligible);
      const noRoom = await this.withoutRoom(
        eligible
          .filter(match => isUsableSource(match.source))
          .map(match => {
            const file = fileOf(match.source);
            return { sourceId: match.source.id, bytes: file?.length ?? 0, path: file?.path };
          }),
        options
      );
      if (noRoom.size) {
        recordNoRoom(noRoom);
        const fitting = eligible.filter(match => !noRoom.has(match.source.id));
        if (!fitting.some(match => isUsableSource(match.source)))
          return withoutRoomResult(playable);
        eligible.splice(0, eligible.length, ...fitting);
      }
    }
    const compatible = chosen(
      eligible,
      options.sourceId,
      match => match.source.id,
      match => isUsableSource(match.source)
    );
    // A downloaded episode plays first, even if its swarm was judged failed: the file is here.
    const storedMatches =
      local ??
      (await this.storedEpisodeMatches(
        eligible.filter(match => match.matchKind === 'single' && isUsableSource(match.source))
      ));
    const stored = new Set(storedMatches.keys());
    if (!stored.size)
      this.readyRace(
        eligible.map(match => match.source),
        options,
        () => this.sourceService.searchDirectLinks({ episode: lookup })
      );
    // Each source is measured by the file it would play: its stored one, else its first single
    // match (as the pick below takes it), else its first.
    const knownSize =
      options.preferences.maxBitrateKbps || options.selection === 'quality'
        ? await this.episodeFileSizes([
            ...storedMatches.values(),
            ...eligible.filter(match => match.matchKind === 'single'),
            ...eligible,
          ])
        : undefined;
    /** Files looked up below: the target each resolves to, and its length once known. */
    const lookedUp = new Map<
      number,
      { target: Promise<PlaybackTarget | null>; length: number | null }
    >();
    const released = new Set<number>();
    /**
     * Closes the sources opened only to be measured, except the one chosen: a release lets
     * media-load close a source nobody else uses.
     */
    const releaseMeasured = (chosenId?: number) => {
      for (const [id, { target }] of lookedUp) {
        if (id === chosenId || released.has(id)) continue;
        released.add(id);
        // Once its lookup ends, which could otherwise open it again
        void target
          .catch(() => null)
          .then(() =>
            this.storage?.releaseClaims?.(id, `measure:${playableKey(playable)}`, 'warmup')
          )
          .catch(error =>
            logger.debug('PlayablePreparationService', 'Closing a measured source failed', error)
          );
      }
    };
    const sizeOf: PlayedSize = source =>
      lookedUp.get(source.id)?.length ??
      knownSize?.(source) ??
      (lookedUp.size >= MAX_UNLISTED_LOOKUPS ? source.size || null : null);
    const bitrate: BitrateBudget | undefined = knownSize && {
      runtimeSeconds: limitSeconds,
      sizeOf,
    };
    this.throwIfAborted(options.signal);
    const tried = new Set<number>();
    // The stored and prefetched tiers go first only within the viewer's limits: an over-cap file
    // would stall playback, so the full ranking (which tries those last) decides then.
    const withinCap = (source: ContentSource) =>
      withinLimits(source, options.preferences, bitrate?.runtimeSeconds, bitrate?.sizeOf);
    // The last attempt's result, so running out of candidates still reports the source tried.
    let lastResult: PreparedPlayable | null = null;
    const audioLanguage = options.preferences.audioLanguage;
    /** Its file was probed and has the requested audio language. */
    const confirmed = (source: ContentSource) =>
      !!audioLanguage &&
      (source.audioLangProbed?.includes(streamLanguageCode(audioLanguage)) ?? false);
    for (;;) {
      const untried = (list: typeof eligible) =>
        list.filter(match => !tried.has(match.source.id) && isUsableSource(match.source));
      const preferred = untried(compatible);
      const candidates = preferred.length ? preferred : untried(eligible);
      const exactCandidates = candidates.filter(match => match.matchKind === 'single');
      const usableCandidates = exactCandidates.length ? exactCandidates : candidates;
      const storedInLanguage = (item: EpisodeSource) =>
        stored.has(item.source.id) &&
        withinCap(item.source) &&
        !!audioLanguage &&
        likelyHasAudio(item.source, audioLanguage);
      const languagePrefetch = usableCandidates.find(
        ({ source }) =>
          source.id === options.languagePrefetchSourceId &&
          withinCap(source) &&
          !this.hasFailed(source.id, stored)
      )?.source;
      // The language search's pick may be a fallback that lacks the language: a stored file that
      // has it goes first then (the stored tier below picks it), the fallback otherwise.
      const selected =
        (options.selection === 'quality' && !options.sourceId
          ? this.qualitySource(
              usableCandidates.map(match => match.source),
              options,
              bitrate,
              stored
            )
          : undefined) ??
        (languagePrefetch &&
        (confirmed(languagePrefetch) || !usableCandidates.some(storedInLanguage))
          ? languagePrefetch
          : undefined) ??
        this.select(
          usableCandidates
            .filter(item => stored.has(item.source.id) && withinCap(item.source))
            .map(item => item.source),
          options.preferences,
          false,
          bitrate,
          stored
        ) ??
        // A prefetch whose swarm has since failed is not preferred: the ranking skips it too.
        this.select(
          usableCandidates
            .filter(
              item =>
                options.preferSourceIds?.includes(item.source.id) &&
                withinCap(item.source) &&
                !this.hasFailed(item.source.id, stored)
            )
            .map(item => item.source),
          options.preferences,
          false,
          bitrate,
          stored
        ) ??
        this.select(
          usableCandidates.map(item => item.source),
          options.preferences,
          false,
          bitrate,
          stored
        );
      // A stored source plays the file whose completion was recorded.
      const storedMatch = selected ? storedMatches.get(selected.id) : undefined;
      const match =
        usableCandidates.find(candidate => candidate === storedMatch) ??
        usableCandidates.find(candidate => candidate.source.id === selected?.id);
      if (!selected || !match) {
        if (tried.size && !eligible.some(item => isUsableSource(item.source)))
          return exhausted(playable);
        return (
          lastResult ?? {
            playable,
            source: null,
            target: null,
            state: 'cold',
            warmup: emptyWarmup(),
          }
        );
      }
      // What is fetched ahead is chosen by its real size, looked up here while unknown: playback
      // will know it, and refuses a file over the viewer's limit. Then the choice is made again.
      if (
        options.selection === 'quality' &&
        !options.sourceId &&
        options.through === 'warm' &&
        options.preferences.maxBitrateKbps &&
        this.targets &&
        this.storage?.storedLayout &&
        !knownSize?.(selected) &&
        lookedUp.size < MAX_UNLISTED_LOOKUPS &&
        !lookedUp.has(selected.id)
      ) {
        const lookup = {
          target: this.targets.forEpisode(match),
          length: null as number | null,
        };
        lookedUp.set(selected.id, lookup);
        const found = await lookup.target.catch(() => null);
        const layout =
          found &&
          !options.signal?.aborted &&
          (await this.storage.storedLayout(selected).catch(() => null));
        if (options.signal?.aborted) releaseMeasured();
        this.throwIfAborted(options.signal);
        lookup.length =
          (layout || null)?.files.find(file => file.path === found?.filePath)?.length ?? null;
        if (lookup.length !== null) {
          if (!withinCap(selected))
            logger.info(
              'PlayablePreparationService',
              `Source ${selected.id} is over the viewer's bitrate limit; looking for another`
            );
          continue;
        }
      }
      releaseMeasured(selected.id);
      tried.add(selected.id);
      const target: PlaybackTarget = {
        source: selected,
        filePath: match.videoFilePath!,
        matchKind: match.matchKind,
      };
      options.onSourceSelected?.(selected);
      if (options.through === 'sources')
        return { playable, source: selected, target, state: 'metadata', warmup: emptyWarmup() };
      this.reportAttempt(
        compatible.map(item => item.source),
        selected,
        options,
        stored
      );
      // A verified file already has a resolved torrent path. Adopt it without adding or
      // pausing a torrent in the speculative slot. Session admission and promotion still run.
      if ((activating || options.through === 'local') && match.matchKind === 'single') {
        const file = (await this.episodeFiles([match]))(selected);
        if (file?.playable && (match === storedMatch || (await hasOpening(match, file)))) {
          this.throwIfAborted(options.signal);
          currentJourney()?.activated(selected.id);
          currentJourney()?.event('activation', {
            status: 'local',
            reason: match === storedMatch ? 'stored' : 'opening_verified',
            sourceId: selected.id,
          });
          return {
            playable,
            source: selected,
            target: { ...target, filePath: file.path },
            state: 'ready',
            localStart: match === storedMatch ? 'complete' : 'opening',
            warmup: emptyWarmup('ready'),
          };
        }
      }
      if (options.through === 'local')
        return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
      const result = await this.finish(playable, selected, options, async () =>
        this.targets
          ? (lookedUp.get(selected.id)?.target ?? this.targets.forEpisode(match))
          : target
      );
      lastResult = result;
      const rejected = selected.hasVideo === false || this.hasFailed(selected.id, stored);
      if (result.target || !rejected || tried.size >= MAX_SOURCE_ATTEMPTS) {
        if (!result.target && !eligible.some(item => isUsableSource(item.source)))
          return exhausted(playable);
        return result;
      }
    }
  }

  private withDirectOnly(options: PreparationOptions): PreparationOptions {
    if (!options.directOnly) return options;
    const { acceptSource } = options;
    return {
      ...options,
      acceptSource: source =>
        isHttpSource(source) && this.credible(source, options) && (acceptSource?.(source) ?? true),
    };
  }

  private credible(source: ContentSource, options: PreparationOptions): boolean {
    const language = options.preferences.audioLanguage;
    return !language || likelyHasAudio(source, language);
  }

  private qualitySource(
    sources: ContentSource[],
    options: PreparationOptions,
    bitrate?: BitrateBudget,
    stored?: ReadonlySet<number>
  ): ContentSource | undefined {
    const ranked = this.sortCandidates(sources, options.preferences, false, bitrate, stored);
    const viable = ranked.filter(
      source =>
        this.credible(source, options) &&
        // A torrent nobody seeds never arrives
        (isHttpSource(source) || source.broadcasters !== 0 || stored?.has(source.id)) &&
        withinLimits(source, options.preferences, bitrate?.runtimeSeconds, bitrate?.sizeOf)
    );
    const lengthOf = (source: ContentSource) =>
      (bitrate?.fileLengthOf ?? bitrate?.sizeOf)?.(source);
    const starved = (source: ContentSource) =>
      isStarved(source, bitrate?.runtimeSeconds, lengthOf(source));
    const language = byLanguage(options.preferences);
    const picture = byPicture(options.preferences, source =>
      sourcePictureStep(source, bitrate?.runtimeSeconds, lengthOf(source))
    );
    return viable.sort(
      (a, b) => language(a, b) || Number(starved(a)) - Number(starved(b)) || picture(a, b)
    )[0];
  }

  private async immediate(
    sources: ContentSource[],
    options: PreparationOptions,
    runtimeSeconds: number,
    complete: ReadonlySet<number>,
    fileOf: (source: ContentSource) => Promise<PlayedFile | null>,
    targetOf: (source: ContentSource) => Promise<PlaybackTarget | null>
  ): Promise<{ source: ContentSource; result: Omit<PreparedPlayable, 'playable'> } | undefined> {
    const preferences = options.preferences;
    const ranked = this.sortCandidates(sources, preferences, false, undefined, complete).filter(
      source => this.credible(source, options) && !this.hasFailed(source.id, complete)
    );
    const hints = new Set(options.preferSourceIds);
    const slot = this.warmup?.getState?.();
    if (slot?.sourceId !== undefined) hints.add(slot.sourceId);
    if (this.storage) {
      const states = await this.storage
        .getStorageStates(ranked.map(source => source.id))
        .catch(() => []);
      for (const state of states) {
        if (state.verifiedBytes > 0) hints.add(state.sourceId);
      }
    }
    const ready: Array<{ source: ContentSource; file: PlayedFile | null; readiness: number }> = [];
    // A direct link proves itself in the race: many are dead, or slower than a torrent.
    const direct = (source: ContentSource) => isHttpSource(source) && !this.raceDriver();
    for (const source of ranked) {
      let stored = complete.has(source.id);
      if (!stored && !hints.has(source.id) && !direct(source)) continue;
      const file = await fileOf(source);
      if (file?.absent) continue;
      stored = complete.has(source.id);
      if (this.hasFailed(source.id, complete)) continue;
      if (
        !withinLimits(
          source,
          preferences,
          runtimeSeconds || undefined,
          () => file?.length ?? source.size
        )
      )
        continue;
      const verified =
        !stored &&
        file?.playable &&
        (await this.startVerified(source.id, file, options.resumeFraction));
      const readiness = stored && file?.playable ? 0 : verified ? 1 : direct(source) ? 2 : 3;
      if (readiness < 3) ready.push({ source, file, readiness });
    }
    const language = byLanguage(preferences);
    const files = new Map(ready.map(({ source, file }) => [source.id, file]));
    const picture = byPicture(preferences, source =>
      sourcePictureStep(source, runtimeSeconds, files.get(source.id)?.length)
    );
    const starved = ({ source, file }: (typeof ready)[number]) =>
      isStarved(source, runtimeSeconds, file?.length);
    ready.sort(
      (a, b) =>
        language(a.source, b.source) ||
        a.readiness - b.readiness ||
        Number(starved(a)) - Number(starved(b)) ||
        picture(a.source, b.source)
    );
    currentJourney()?.event('selection', {
      status: 'immediate',
      data: {
        complete: ready.filter(item => item.readiness === 0).length,
        opening: ready.filter(item => item.readiness === 1).length,
        http: ready.filter(item => item.readiness === 2).length,
        total: sources.length,
      },
    });
    for (const { source, file, readiness } of ready) {
      this.throwIfAborted(options.signal);
      if (
        (
          await this.withoutRoom(
            [{ sourceId: source.id, bytes: file?.length ?? source.size, path: file?.path }],
            options
          )
        ).size
      )
        continue;
      const target = await targetOf(source).catch(() => null);
      if (!target || (readiness < 2 && target.filePath !== file?.path)) continue;
      options.onSourceSelected?.(source);
      currentJourney()?.activated(source.id);
      return {
        source,
        result: {
          source,
          target,
          state: readiness === 2 ? 'cold' : 'ready',
          ...(readiness === 0
            ? { localStart: 'complete' }
            : readiness === 1
              ? { localStart: 'opening' }
              : {}),
          warmup: emptyWarmup(),
        },
      };
    }
  }

  /** Wait for a search until it ends or stores a direct link this start can use. */
  private async firstDirectLink(
    searched: Promise<void>,
    options: PreparationOptions,
    stored: () => Promise<ContentSource[]>
  ): Promise<void> {
    let over = false;
    const ended = searched.finally(() => (over = true));
    const found = async () => {
      while (!over && !options.signal?.aborted) {
        const sources = await stored();
        if (
          sources.some(
            source =>
              (options.acceptSource?.(source) ?? true) &&
              !options.avoidSourceIds?.includes(source.id)
          )
        )
          return;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    };
    await Promise.race([ended, found()]);
    // Left running when a link came first: its failure is no longer this start's
    ended.catch(() => undefined);
  }

  /** What a race needs of media-load; null when a start tries one source at a time. */
  private raceDriver() {
    const storage = this.storage;
    if (
      this.raceSize() < 2 ||
      !storage?.getPlaybackHealth ||
      !storage.getRangeProgress ||
      !storage.releaseClaims ||
      !storage.warmSource
    )
      return null;
    return storage as Parameters<typeof raceSources>[0]['driver'] & PreparationStorage;
  }

  /** The sources a race tries, in turn; `warming` is the one already being downloaded. */
  private raceField(
    sources: ContentSource[],
    options: PreparationOptions,
    warming?: number
  ): ContentSource[] {
    const { preferences } = options;
    const decodesHevc = preferences.decodesHevc ?? preferences.allowHevc;
    const last = (source: ContentSource) =>
      namedForConversion(source, decodesHevc) ||
      madeForOtherLanguage(source, viewerLanguages(preferences));
    const first = (source: ContentSource) =>
      last(source)
        ? -1
        : source.id === warming || options.preferSourceIds?.includes(source.id)
          ? 3
          : asksFor(preferences, source)
            ? 2
            : isHttpSource(source) || knowsFiles(source)
              ? 1
              : 0;
    const field = this.sortCandidates(sources, preferences, false).filter(
      source =>
        isUsableSource(source) &&
        this.credible(source, options) &&
        !this.hasFailed(source.id) &&
        // A torrent nobody seeds never arrives
        (isHttpSource(source) || source.broadcasters !== 0)
    );
    // Stable: the ranking decides among those equally quick to open
    field.sort((a, b) => first(b) - first(a));
    if (!this.sourceService.preferHttp?.()) return alternate(field);
    // Torrents stay in for when no link works
    const leads = (source: ContentSource) => Number(isHttpSource(source) && !last(source));
    return field.sort((a, b) => leads(b) - leads(a));
  }

  /**
   * While a title's details are open, get what a race needs before Watch: the torrent files of
   * the sources it would try, and the title's direct links. Nothing waits for it.
   */
  private readyRace(
    sources: ContentSource[],
    options: PreparationOptions,
    searchDirectLinks: () => Promise<void>
  ): void {
    if (
      !this.raceDriver() ||
      options.through !== 'warm' ||
      options.selection !== 'quality' ||
      options.workClass !== 'background' ||
      options.resolveOnly ||
      options.directOnly ||
      options.sourceId
    )
      return;
    const torrents = this.raceField(sources, options).filter(source => !isHttpSource(source));
    const failed = (error: unknown) =>
      logger.debug('PlayablePreparationService', 'Getting ready for a race failed', error);
    void this.sourceService.fetchTorrentFiles(torrents.slice(0, this.raceSize())).catch(failed);
    void searchDirectLinks().catch(failed);
  }

  /**
   * Try several sources at once and play the one that fills its file fastest. Undefined when there
   * is nothing to race or no source delivered: the usual order decides then. A start limited to
   * direct links ends without a source instead, since none of them works.
   */
  private async race(
    playable: PlayableRef,
    sources: ContentSource[],
    options: PreparationOptions,
    runtimeSeconds: number,
    fileOf: (source: ContentSource) => Promise<PlayedFile | null>,
    targetOf: RaceOptions['targetOf'],
    more?: () => Promise<ContentSource[]>
  ): Promise<PreparedPlayable | undefined> {
    const driver = this.raceDriver();
    if (!driver) return undefined;
    const { firstLink, preferences } = options;
    /** Without a winner the usual order decides, unless only links are asked for or one plays. */
    const noWinner = () => {
      if (options.directOnly || firstLink?.playing) return coldResult(playable);
      if (firstLink) firstLink.raced = true;
      return undefined;
    };
    /** Whether the picture beats that of the link playing meanwhile, as far as labels tell. */
    const worthwhile = (source: ContentSource) => {
      if (!firstLink?.playing) return true;
      const playing = qualityRank(firstLink.playing);
      return source.id !== firstLink.playing.id && (playing < 0 || qualityRank(source) > playing);
    };
    const limitSeconds =
      runtimeSeconds || (playable.kind === 'episode' ? UNKNOWN_EPISODE_LIMIT_SECONDS : undefined);
    const size = this.raceSize();
    const slot = this.warmup?.getState?.();
    const warming = slot?.playableKey === playableKey(playable) ? slot.sourceId : undefined;
    const fieldOf = (list: ContentSource[]) => this.raceField(list, options, warming);
    let queue = fieldOf(sources);
    if (!queue.length) return noWinner();
    const seen = new Set<number>();
    /** Sources whose link was refused, tried again once the others ran out. */
    const refused: ContentSource[] = [];
    const limit = Math.max(size * 3, MAX_SOURCE_ATTEMPTS);
    let entered = 0;
    let checking = 0;
    let starved = false;
    let lookups = 0;
    const next = async (signal: AbortSignal): Promise<ContentSource | undefined> => {
      while (!signal.aborted && entered < limit) {
        const source = queue.shift();
        if (!source) {
          if (refused.length) return refused.shift();
          // Only starved ones were found: the usual order picks one, rather than after the whole wait
          if (starved && !entered && !checking) return undefined;
          // The search may still be finding sources: a title nobody looked for starts with few.
          if (!more || ++lookups > size * 3) return undefined;
          await new Promise(resolve => setTimeout(resolve, 1_000));
          if (signal.aborted) return undefined;
          if (!queue.length) queue = fieldOf(await more()).filter(item => !seen.has(item.id));
          continue;
        }
        if (seen.has(source.id)) continue;
        seen.add(source.id);
        if (!worthwhile(source)) continue;
        checking++;
        try {
          const file = await fileOf(source);
          if (file?.absent) continue;
          const bytes = file?.length ?? source.size;
          if (!withinLimits(source, preferences, limitSeconds, () => bytes)) continue;
          // Too little data for its picture: a small file, so it would win on speed
          if (isStarved(source, runtimeSeconds, file?.length)) {
            starved = true;
            continue;
          }
          if (
            (await this.withoutRoom([{ sourceId: source.id, bytes, path: file?.path }], options))
              .size
          )
            continue;
          entered++;
          return source;
        } finally {
          checking--;
        }
      }
      return signal.aborted ? undefined : refused.shift();
    };
    // Whatever else was being warmed would take its part of the line. Never waited for: the slot
    // is held while its torrent opens, which takes a dead one most of a minute.
    const letGo = (held: NonNullable<typeof slot>) =>
      void this.warmup
        ?.pause(held.leaseKey, held.generation)
        .catch(error =>
          logger.warn('PlayablePreparationService', 'Pausing the preload failed', error)
        );
    if (slot && slot.sourceId !== warming) letGo(slot);
    const event = currentJourney()?.span('selection', {
      status: 'race',
      data: { size, field: queue.length },
    });
    const ownerKey = options.ownerKey ?? playableKey(playable);
    let result: Awaited<ReturnType<typeof raceSources>>;
    try {
      result = await raceSources({
        size,
        driver,
        next,
        targetOf,
        later: source => refused.push(source),
        runtimeSeconds: runtimeSeconds || DEFAULT_RUNTIME_SECONDS[playable.kind],
        targetBytes: driver.getWarmupTargetBytes?.() ?? 64 * 1024 * 1024,
        ...(options.resumeFraction ? { startFraction: options.resumeFraction } : {}),
        ownerKey,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(firstLink
          ? {
              firstLink: {
                playing: () => !!firstLink.playing,
                hold: ({ id }) => {
                  firstLink.held.set(id, (firstLink.held.get(id) ?? 0) + 1);
                },
                letGo: ({ id }) => {
                  const others = (firstLink.held.get(id) ?? 1) - 1;
                  firstLink.held.set(id, others);
                  return others === 0;
                },
                play: target => {
                  if (firstLink.playing) return false;
                  firstLink.playing = target.source;
                  if (slot && warming !== undefined && warming !== target.source.id) letGo(slot);
                  const journey = currentJourney();
                  journey?.event('selection', {
                    status: 'race',
                    reason: 'first_link',
                    sourceId: target.source.id,
                  });
                  journey?.activated(target.source.id);
                  firstLink.found(warmingResult(playable, target));
                  return true;
                },
                // Only a file of its own can be moved to a better one (see BetterVideoService)
                accepts: target => target.matchKind === 'movie' || target.matchKind === 'single',
                worthwhile,
                ownerKey: `${UPGRADE_CLAIM_PREFIX}${crypto.randomUUID()}`,
              },
            }
          : {}),
      });
    } catch (error) {
      event?.end({ status: 'race', reason: options.signal?.aborted ? 'aborted' : 'error' });
      this.throwIfAborted(options.signal);
      logger.warn('PlayablePreparationService', 'The race between sources failed', error);
      return noWinner();
    }
    const { target, standings, dropped } = result;
    event?.end({
      status: 'race',
      reason: target ? 'won' : 'no_winner',
      sourceId: target?.source.id ?? null,
      data: { size, standings, dropped },
    });
    if (!target) return noWinner();
    // Behind a link: the viewer isn't on it yet
    if (firstLink?.playing) return warmingResult(playable, target);
    // The preload's own claim would keep a source that lost downloading beside the winner
    if (slot && warming !== undefined && warming !== target.source.id) letGo(slot);
    options.onSourceSelected?.(target.source);
    currentJourney()?.activated(target.source.id);
    return warmingResult(playable, target);
  }

  /**
   * The sources whose file cannot fit in storage even once everything evictable is freed. A size
   * still unknown (0), or an engine that cannot tell, rules nothing out: admission still decides.
   */
  private async withoutRoom(
    items: Array<{ sourceId: number; bytes: number; path?: string }>,
    { userId }: Pick<PreparationOptions, 'userId'>
  ): Promise<Set<number>> {
    const sized = items.filter(item => item.bytes > 0);
    const fits = this.storage?.playbackFits ? await this.storage.playbackFits(sized, userId) : null;
    if (!fits) return new Set();
    const tooLarge = new Set(
      sized.filter((_, index) => fits[index] === false).map(i => i.sourceId)
    );
    if (tooLarge.size)
      logger.info(
        'PlayablePreparationService',
        `Skipping ${tooLarge.size} of ${items.length} source(s): not enough storage to play them`
      );
    return tooLarge;
  }

  /**
   * The sources whose video is already stored here, as media-load recorded it (`downloaded` is
   * rounded, so it doesn't count). An unreachable engine has no local copy to offer: playback
   * falls back to the swarm.
   */
  private async storedSourceIds(sourceIds: number[]): Promise<Set<number>> {
    if (!this.storage || !sourceIds.length) return new Set();
    const states = await this.storage.getStorageStates(sourceIds).catch(() => []);
    return new Set(
      states.filter(state => state.videoComplete || state.localOnly).map(state => state.sourceId)
    );
  }

  /**
   * The matches whose file of the episode is stored here, by source (a source linked by two files
   * keeps the complete one). The file must be known from the torrent: a torrent whose only video
   * it is counts by its recorded completion; in a season pack, whose completion covers the files
   * claimed so far, the file itself must be complete.
   */
  private async storedEpisodeMatches(
    matches: EpisodeSource[]
  ): Promise<Map<number, EpisodeSource>> {
    if (!this.storage || !matches.length) return new Map();
    const states = await this.storage
      .getStorageStates([...new Set(matches.map(match => match.source.id))])
      .catch(() => []);
    const stateOf = new Map(states.map(state => [state.sourceId, state]));
    // Each match's own file: a source linked by two files has one per link.
    const known = (
      await Promise.all(
        matches
          .filter(match => stateOf.has(match.source.id))
          .map(async match => {
            const file = (await this.episodeFiles([match], states))(match.source);
            return file ? [{ match, file }] : [];
          })
      )
    ).flat();
    if (!known.length) return new Map();
    const complete = await Promise.all(
      known.map(async ({ match, file }) => {
        const sourceId = match.source.id;
        const state = stateOf.get(sourceId);
        if (!state) return false;
        if (file.onlyVideo && (state.videoComplete || state.localOnly)) return true;
        return (
          (await this.storage?.isFileComplete?.(sourceId, file.path).catch(() => false)) ?? false
        );
      })
    );
    const stored = new Map<number, EpisodeSource>();
    known.forEach(({ match }, index) => {
      if (complete[index] && !stored.has(match.source.id)) stored.set(match.source.id, match);
    });
    return stored;
  }

  /**
   * A failure judges the swarm (it stopped delivering), so it does not count against a source
   * whose video is already stored. Fakes are ruled out by `hasVideo` instead.
   */
  private hasFailed(sourceId: number, stored?: ReadonlySet<number>): boolean {
    return !stored?.has(sourceId) && (this.sourceHealth?.hasFailed(sourceId) ?? false);
  }

  /** Tell the caller which candidate is tried, counting the ones already ruled out. */
  /**
   * Record in the current journey the candidates a source was picked from: their rank, what
   * ruled the others out, and why this one was picked.
   */
  private recordSelection(
    sources: ContentSource[],
    source: ContentSource,
    options: PreparationOptions,
    stored?: ReadonlySet<number>
  ): void {
    const journey = currentJourney();
    if (!journey) return;
    const compatible = new Set(
      filterVideoCodecSources([...sources], options.preferences).map(item => item.id)
    );
    const ranked = this.sortCandidates(sources, options.preferences, false, undefined, stored);
    const rankOf = new Map(ranked.map((item, index) => [item.id, index + 1]));
    const excluded = (item: ContentSource): string | null =>
      !compatible.has(item.id)
        ? 'codec'
        : item.hasVideo === false
          ? 'no_video'
          : this.hasFailed(item.id, stored)
            ? 'failed_before'
            : !isUsableSource(item)
              ? 'unusable'
              : null;
    const picked =
      options.sourceId === source.id
        ? 'viewer_choice'
        : stored?.has(source.id)
          ? 'stored'
          : options.languagePrefetchSourceId === source.id
            ? 'language_search'
            : options.preferSourceIds?.includes(source.id)
              ? 'prefetched'
              : this.warmup?.getState?.()?.sourceId === source.id
                ? 'warm_slot'
                : 'rank';
    const candidates = sources
      .map(item => ({
        id: item.id,
        rank: rankOf.get(item.id) ?? null,
        excluded: excluded(item),
        provider: item.source,
        quality: item.quality,
        codec: item.videoCodec,
        size: item.size,
        seeders: item.broadcasters ?? null,
        leechers: item.watchers ?? null,
        score: item.streamingScore,
        hasVideo: item.hasVideo,
        stored: stored?.has(item.id) ?? false,
        hasFile: !!item.file,
        languages: item.languages ?? null,
      }))
      .sort((left, right) => (left.rank ?? 1e9) - (right.rank ?? 1e9))
      .slice(0, 30);
    journey.event('selection', {
      status: options.through,
      reason: picked,
      sourceId: source.id,
      data: {
        workClass: options.workClass,
        ...(options.resolveOnly ? { resolveOnly: true } : {}),
        pickedProvider: source.source,
        pickedRank: rankOf.get(source.id) ?? null,
        total: sources.length,
        ...(options.avoidSourceIds?.length ? { avoided: [...options.avoidSourceIds] } : {}),
        preferences: {
          quality: options.preferences.quality,
          allowHevc: options.preferences.allowHevc,
          ...(options.preferences.audioLanguage
            ? { audioLanguage: options.preferences.audioLanguage }
            : {}),
          ...(options.preferences.maxBitrateKbps
            ? { maxBitrateKbps: options.preferences.maxBitrateKbps }
            : {}),
          ...(options.preferences.maxVideoQuality
            ? { maxVideoQuality: options.preferences.maxVideoQuality }
            : {}),
        },
        candidates,
      },
    });
  }

  private reportAttempt(
    sources: ContentSource[],
    source: ContentSource,
    options: PreparationOptions,
    stored?: ReadonlySet<number>
  ): void {
    this.recordSelection(sources, source, options, stored);
    if (!options.onSourceAttempt) return;
    const compatible = filterVideoCodecSources([...sources], options.preferences);
    const ruledOut = compatible.filter(
      candidate =>
        candidate.id !== source.id &&
        (!isUsableSource(candidate) || this.hasFailed(candidate.id, stored))
    ).length;
    const total = Math.max(compatible.length, ruledOut + 1);
    options.onSourceAttempt({ sourceId: source.id, position: ruledOut + 1, total });
  }

  /** Movie targets need the source's file list; a missing resolver or file list leaves it unknown. */
  private async resolveMovieTarget(
    movieId: number,
    source: ContentSource,
    link?: LinkOptions
  ): Promise<PlaybackTarget | null> {
    if (!this.targets) return null;
    return this.targets.forMovie(movieId, source, link);
  }

  /**
   * Notify the caller of the selected source and optionally request payload warmup.
   * Return warmup byte counts and percentage when available. Warmup failures become a cold result
   * unless aborted; callback errors, cancellation, and failures while pausing on abort propagate.
   */
  private async finish(
    playable: PlayableRef,
    source: ContentSource,
    options: PreparationOptions,
    resolveTarget: (source: ContentSource) => Promise<PlaybackTarget | null>
  ): Promise<PreparedPlayable> {
    options.onSourceSelected?.(source);
    if (options.through !== 'warm') {
      return { playable, source, target: null, state: 'ready', warmup: emptyWarmup() };
    }
    const journey = currentJourney();
    if (!options.resolveOnly) journey?.activated(source.id);
    const activation = journey?.span('activation', {
      status: 'resolving',
      sourceId: source.id,
      data: { hasFile: !!source.file, ...(options.resolveOnly ? { resolveOnly: true } : {}) },
    });
    const result = await this.warmTarget(playable, source, options, resolveTarget).catch(
      (error: unknown) => {
        activation?.end({
          status: 'failed',
          reason: options.signal?.aborted ? 'aborted' : 'error',
          data: { error: error instanceof Error ? error.message : String(error) },
        });
        throw error;
      }
    );
    activation?.end({
      status: result.target ? result.warmup.state : 'failed',
      reason: result.target
        ? (result.localStart ?? result.state)
        : result.unresolved
          ? 'file_unresolved'
          : source.hasVideo === false
            ? 'no_video'
            : 'file_unavailable',
      data: {
        verifiedBytes: result.warmup.verifiedBytes,
        targetBytes: result.warmup.targetBytes,
        ...(result.target ? { matchKind: result.target.matchKind } : {}),
      },
    });
    return result;
  }

  private async warmTarget(
    playable: PlayableRef,
    source: ContentSource,
    options: PreparationOptions,
    resolveTarget: (source: ContentSource) => Promise<PlaybackTarget | null>
  ): Promise<PreparedPlayable> {
    let target: PlaybackTarget | null;
    try {
      target = await resolveTarget(source);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      logger.warn(
        'PlayablePreparationService',
        `Source ${source.id} file could not be resolved`,
        error
      );
      // Without the source's file list nothing can be warmed or played yet.
      const ruledOut =
        error instanceof ErrorWithStatus && error.status === 'source_file_unavailable';
      return {
        playable,
        source,
        target: null,
        state: 'cold',
        warmup: emptyWarmup('failed'),
        ...(ruledOut ? { ruledOut: true } : { unresolved: true }),
      };
    }
    this.throwIfAborted(options.signal);
    if (!this.warmup || !target || options.resolveOnly) {
      return { playable, source, target, state: 'cold', warmup: emptyWarmup() };
    }
    let slot: Awaited<ReturnType<SourceWarmupController['warm']>>;
    try {
      slot = await this.warmup.warm(
        target,
        options.ownerKey ?? playableKey(playable),
        playableKey(playable),
        {
          ...(options.preferences.subtitleLanguage
            ? { subtitleLanguage: options.preferences.subtitleLanguage }
            : {}),
          ...(options.resumeFraction ? { startFraction: options.resumeFraction } : {}),
        }
      );
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // Payload warming is optional. Keep the exact prepared source available
      // so Watch can use the normal cold streaming path.
      return { playable, source, target, state: 'cold', warmup: emptyWarmup('failed') };
    }
    if (options.signal?.aborted) {
      // With its claim: a replacement that reused the slot since keeps it warming.
      await this.warmup.pause(
        options.ownerKey ?? playableKey(playable),
        slot.generation,
        slot.claim
      );
      this.throwIfAborted(options.signal);
    }
    if (slot.state === 'ready') {
      return {
        playable,
        source,
        target,
        state: 'ready',
        warmup: {
          state: 'ready',
          progress: slot.progress,
          verifiedBytes: slot.verifiedBytes,
          targetBytes: slot.targetVerifiedBytes,
        },
      };
    }
    if (
      slot.state === 'warming' ||
      slot.state === 'adding_torrent' ||
      slot.state === 'resolving_store'
    ) {
      return {
        playable,
        source,
        target,
        state: 'warming',
        warmup: {
          state: 'warming',
          progress: slot.progress,
          verifiedBytes: slot.verifiedBytes,
          targetBytes: slot.targetVerifiedBytes,
        },
      };
    }
    if (slot.state === 'paused') {
      return {
        playable,
        source,
        target,
        state: 'cold',
        warmup: {
          state: 'paused',
          progress: slot.progress,
          verifiedBytes: slot.verifiedBytes,
          targetBytes: slot.targetVerifiedBytes,
        },
      };
    }
    return {
      playable,
      source,
      target,
      state: 'cold',
      warmup: {
        state: 'failed',
        progress: slot.progress,
        verifiedBytes: slot.verifiedBytes,
        targetBytes: slot.targetVerifiedBytes,
      },
    };
  }

  /** `bitrate`, the playable's runtime and size, lets the client's bitrate cap rank them. */
  private select(
    sources: ContentSource[],
    preferences: PlaybackPreferences,
    requireFile = true,
    bitrate?: BitrateBudget,
    stored?: ReadonlySet<number>,
    warmSourceId?: number
  ): ContentSource | null {
    const compatible = this.sortCandidates(
      sources,
      preferences,
      requireFile,
      bitrate,
      stored,
      warmSourceId
    );
    if (!compatible.length) return null;
    if (preferences.quality === 'auto') return compatible[0];
    // As `sortCandidates` ranks them: the chosen audio language first of all, even in a release
    // made for another market, then the bitrate cap (an over-cap match would stall playback),
    // then releases in the viewer's language. The requested quality is looked for in what's left.
    const { audioLanguage } = preferences;
    const wanted = audioLanguage
      ? compatible.filter(source => likelyHasAudio(source, audioLanguage))
      : [];
    const group = wanted.length ? wanted : compatible;
    const within = (limits: SourceLimits) =>
      group.filter(source =>
        withinLimits(source, limits, bitrate?.runtimeSeconds, bitrate?.sizeOf)
      );
    const { maxBitrateKbps, maxVideoQuality } = preferences;
    // Within both limits; else within the bitrate (a stall is worse than a picture above the
    // class); else within the class.
    const capped =
      [{ maxBitrateKbps, maxVideoQuality }, { maxBitrateKbps }, { maxVideoQuality }]
        .map(within)
        .find(sources => sources.length) ?? group;
    const understood = capped.filter(
      source => !madeForOtherLanguage(source, viewerLanguages(preferences))
    );
    const pool = understood.length ? understood : capped;
    return pool.find(source => asksFor(preferences, source)) ?? pool[0]!;
  }

  private sortCandidates(
    sources: ContentSource[],
    preferences: PlaybackPreferences,
    requireFile: boolean,
    bitrate?: BitrateBudget,
    stored?: ReadonlySet<number>,
    warmSourceId?: number
  ): ContentSource[] {
    const compatible = requireFile
      ? filterSources([...sources], preferences)
      : filterVideoCodecSources([...sources], preferences).sort(byPlaybackRank());
    // Known fakes are never picked. A source that failed during playback is skipped while any
    // other candidate remains, unless its video is already stored here.
    const real = compatible.filter(isUsableSource);
    const healthy = real.filter(source => !this.hasFailed(source.id, stored));
    const ranked = healthy.length ? healthy : real;
    // Keep the live buffer ahead of a better score, subject to all playback preferences below.
    if (warmSourceId !== undefined) {
      const index = ranked.findIndex(source => source.id === warmSourceId);
      if (index > 0) ranked.unshift(...ranked.splice(index, 1));
    }
    // Stable within each transport. Audio, device compatibility and bitrate still take precedence.
    if (this.sourceService.preferHttp?.())
      ranked.sort((a, b) => Number(isHttpSource(b)) - Number(isHttpSource(a)));
    // Releases named as needing video conversion (Hi10P, H.265 the client does not decode) go
    // after the rest. A release made for another language's market (a French dub) plays last,
    // whatever its quality or bitrate: the viewer may not understand it.
    const playable = conversionLast(ranked, preferences.decodesHevc ?? preferences.allowHevc);
    // Releases likely in the viewer's chosen audio language go first of all.
    // Within the viewer's picture class first, then within the bitrate cap (a stall is worse).
    const withinQuality = preferences.maxVideoQuality
      ? preferWithinQuality(playable, preferences.maxVideoQuality)
      : playable;
    return wantedAudioFirst(
      viewerLanguageFirst(
        preferences.maxBitrateKbps && bitrate
          ? preferWithinBitrate(
              withinQuality,
              preferences.maxBitrateKbps,
              bitrate.runtimeSeconds,
              bitrate.sizeOf
            )
          : withinQuality,
        viewerLanguages(preferences)
      ),
      preferences.audioLanguage
    );
  }

  /**
   * Each candidate's episode file size, from its torrent file; null while the torrent is unknown.
   * A season pack's size is the whole season, so it cannot stand for the episode.
   */
  /**
   * The movie's video, as playback picks it (`absent` for a pack without the movie), or null while
   * the torrent's files are unknown: fetching them is left to playback.
   */
  private async movieFile(movieId: number, source: ContentSource): Promise<PlayedFile | null> {
    if (!source.file) return null;
    const key = `${source.id}:movie:${movieId}`;
    let played = this.episodeFileSizeCache.get(key);
    if (played === undefined) {
      try {
        const torrent = await parseTorrent(source.file);
        const files = torrent.files ?? [];
        let path: string | null;
        try {
          path = this.movieFiles
            ? await this.movieFiles.pathIn(movieId, files)
            : mainVideoPath(files);
        } catch (error) {
          // The movie's names could not be had now: nothing is known of the pack, so ask again.
          logger.debug(
            'PlayablePreparationService',
            `The movie's file in source ${source.id} is not known yet`,
            error
          );
          return null;
        }
        const file = files.find(item => item.path === path);
        const absent = !file && containsPlayableVideo(files);
        played = file
          ? {
              path: file.path,
              length: file.length,
              offset: file.offset,
              pieceLength: torrent.pieceLength,
              playable: containsPlayableVideo(files),
              onlyVideo: files.filter(item => isVideoFile(item.path)).length === 1,
            }
          : absent
            ? { path: '', length: 0, absent }
            : null;
      } catch {
        played = null;
      }
      if (this.episodeFileSizeCache.size >= EPISODE_FILE_SIZES_LIMIT)
        this.episodeFileSizeCache.clear();
      this.episodeFileSizeCache.set(key, played);
    }
    return played;
  }

  /**
   * Whether a source recorded as complete has the movie: completion covers the files that were
   * asked for, which in a pack may be another film's. An unknown file list can't tell.
   */
  private async coversMovie(
    sourceId: number,
    file: PlayedFile | null,
    complete: ReadonlySet<number>
  ): Promise<boolean> {
    if (!complete.has(sourceId)) return false;
    if (file?.absent) return false;
    if (!file || file.onlyVideo || !this.storage?.isFileComplete) return true;
    return this.storage.isFileComplete(sourceId, file.path).catch(() => false);
  }

  /** Each movie source's main video length, null while its torrent's files are unknown. */
  private async movieFileLengths(movieId: number, sources: ContentSource[]): Promise<PlayedSize> {
    const lengths = new Map<number, number>();
    for (const source of sources) {
      const file = await this.movieFile(movieId, source);
      if (file && !file.absent) lengths.set(source.id, file.length);
    }
    return source => lengths.get(source.id) ?? null;
  }

  /**
   * Whether playback can start from stored bytes: the opening, or, for a viewer who resumes,
   * enough time from there on by the file's own index.
   */
  private async startVerified(
    sourceId: number,
    file: PlayedFile,
    resumeFraction?: number
  ): Promise<boolean> {
    if (!resumeFraction) return this.openingVerified(sourceId, file);
    try {
      const coverage = await this.storage?.getTimeCoverage?.(
        sourceId,
        file.path,
        { fraction: resumeFraction },
        RESUME_READY_SECONDS
      );
      return coverage?.covered ?? false;
    } catch {
      return false;
    }
  }

  /** Check the opening buffer and the final piece (container indexes can live at EOF). */
  private async openingVerified(sourceId: number, file: PlayedFile): Promise<boolean> {
    const { offset, pieceLength, length, path } = file;
    if (!this.storage?.isRangeVerified || offset === undefined || !pieceLength || length <= 0)
      return false;
    const first = Math.floor(offset / pieceLength);
    const last = Math.floor((offset + length - 1) / pieceLength);
    const buffer = this.storage.getWarmupTargetBytes?.() ?? 64 * 1024 * 1024;
    if (!(buffer > 0)) return false;
    const end = Math.floor((offset + Math.min(length, buffer) - 1) / pieceLength);
    try {
      return (
        (await this.storage.isRangeVerified(sourceId, path, first, end)) &&
        (end === last || (await this.storage.isRangeVerified(sourceId, path, last, last)))
      );
    } catch {
      return false;
    }
  }

  private async episodeFileSizes(matches: EpisodeSource[]): Promise<PlayedSize> {
    const fileOf = await this.episodeFiles(matches);
    return source => fileOf(source)?.length ?? null;
  }

  /**
   * Each candidate's episode file in its torrent (a source's first match), null while the torrent
   * is unknown. The torrent file is often not kept here: media-load knows the files of what it
   * stores, a finished download's included. `states` are its records, when already read.
   */
  private async episodeFiles(
    matches: EpisodeSource[],
    states?: Awaited<ReturnType<PreparationStorage['getStorageStates']>>
  ): Promise<(source: ContentSource) => PlayedFile | null> {
    const played = new Map<number, PlayedFile | null>();
    const keyOf = (match: EpisodeSource) => `${match.source.id}:${match.videoFilePath ?? ''}`;
    const unknown = this.storage?.storedLayout
      ? matches.filter(match => !match.source.file && !this.episodeFileSizeCache.has(keyOf(match)))
      : [];
    if (unknown.length)
      states ??= await this.storage!.getStorageStates([
        ...new Set(unknown.map(match => match.source.id)),
      ]).catch(() => []);
    // With bytes stored its files are on record: asking doesn't open the torrent
    const recorded = new Set(
      unknown.length
        ? states!
            .filter(state => state.verifiedBytes > 0 || state.videoComplete || state.localOnly)
            .map(state => state.sourceId)
        : []
    );
    for (const match of matches) {
      // A source linked by two files: its first match stands for it.
      if (played.has(match.source.id)) continue;
      const key = keyOf(match);
      let entry = this.episodeFileSizeCache.get(key);
      const layout =
        entry === undefined && !match.source.file && recorded.has(match.source.id)
          ? await this.storage?.storedLayout?.(match.source).catch(() => null)
          : null;
      if (entry === undefined && (match.source.file || layout?.files.length)) {
        try {
          const torrent = layout ?? (await parseTorrent(match.source.file!));
          const files = torrent.files ?? [];
          const videos = files.filter(file => isVideoFile(file.path));
          const exact = match.videoFilePath
            ? files.find(item => item.path === match.videoFilePath)
            : undefined;
          // A provider-relative path lacks the torrent's root folder; only a unique suffix counts.
          const suffixed = match.videoFilePath
            ? files.filter(item => item.path.endsWith('/' + match.videoFilePath))
            : [];
          const file = match.videoFilePath
            ? (exact ?? (suffixed.length === 1 ? suffixed[0] : undefined))
            : videos.length === 1
              ? videos[0]
              : undefined;
          entry = file
            ? {
                ...playedFile(file)!,
                playable: isVideoFile(file.path) && containsPlayableVideo(files),
                offset: file.offset,
                pieceLength: torrent.pieceLength,
                onlyVideo: videos.length === 1,
              }
            : null;
        } catch {
          entry = null;
        }
        if (this.episodeFileSizeCache.size >= EPISODE_FILE_SIZES_LIMIT)
          this.episodeFileSizeCache.clear();
        this.episodeFileSizeCache.set(key, entry);
      }
      played.set(match.source.id, entry ?? null);
    }
    return source => played.get(source.id) ?? null;
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new DOMException('Preparation cancelled', 'AbortError');
  }
}

/** The file playback streams from a torrent: its path there (as media-load records it) and length. */
interface PlayedFile {
  path: string;
  length: number;
  /** The torrent holds no other video: its completion is this file's. */
  onlyVideo?: boolean;
  playable?: boolean;
  /** The torrent is a pack of films without this one: there is nothing to play in it. */
  absent?: boolean;
  offset?: number;
  pieceLength?: number;
}

/** Whether a source has the picture quality the viewer asked for; none is asked for with 'auto'. */
const asksFor = ({ quality }: PlaybackPreferences, source: ContentSource): boolean =>
  quality !== 'auto' && source.quality?.toLowerCase() === quality.toLowerCase();

/** Orders sources by picture: the quality the viewer asked for first, then the best-looking. */
const byPicture =
  (preferences: PlaybackPreferences, stepOf: (source: ContentSource) => number) =>
  (a: ContentSource, b: ContentSource) =>
    Number(asksFor(preferences, b)) - Number(asksFor(preferences, a)) || stepOf(b) - stepOf(a);

/** Orders sources by language: those made for another one's market than the viewer's last. */
const byLanguage = (preferences: PlaybackPreferences) => {
  const other = (source: ContentSource) =>
    Number(madeForOtherLanguage(source, viewerLanguages(preferences)));
  return (a: ContentSource, b: ContentSource) => other(a) - other(b);
};

const playedFile = (file?: { path: string; length: number }): PlayedFile | null =>
  file ? { path: file.path, length: file.length } : null;

/** Every source found for the playable proved fake. */
function exhausted(playable: PlayableRef): PreparedPlayable {
  return {
    playable,
    source: null,
    target: null,
    state: 'cold',
    warmup: emptyWarmup(),
    exhausted: true,
  };
}

/**
 * Direct links and torrents by turns, each in their order, led by the first of all: an addon can
 * list a dozen links that open nothing, which would keep the torrents out of a race.
 */
function alternate(sources: ContentSource[]): ContentSource[] {
  const lead = sources[0];
  const groups = [sources.filter(isHttpSource), sources.filter(source => !isHttpSource(source))];
  if (lead && !isHttpSource(lead)) groups.reverse();
  return sources.flatMap((_, index) =>
    groups.flatMap(group => (group[index] ? [group[index]] : []))
  );
}

/** Nothing to play for now. */
function coldResult(playable: PlayableRef): PreparedPlayable {
  return { playable, source: null, target: null, state: 'cold', warmup: emptyWarmup() };
}

/** A race's pick, already downloading. */
function warmingResult(playable: PlayableRef, target: PlaybackTarget): PreparedPlayable {
  return {
    playable,
    source: target.source,
    target,
    state: 'warming',
    warmup: emptyWarmup('warming'),
  };
}

/** Sources exist, but none fits in storage. */
function withoutRoomResult(playable: PlayableRef): PreparedPlayable {
  return {
    playable,
    source: null,
    target: null,
    state: 'cold',
    warmup: emptyWarmup(),
    noRoom: true,
  };
}

/** Create a warmup snapshot with zero measured progress and byte counts. */
function emptyWarmup(state: PreloadWarmupState = 'not_requested'): PreloadWarmupSnapshot {
  return { state, progress: 0, verifiedBytes: 0, targetBytes: 0 };
}

function playableKey(playable: PlayableRef): string {
  if (playable.kind === 'movie') return `m:${playable.mediaId}`;
  return `e:${playable.showMediaId}:${playable.seasonNumber}:${playable.episodeNumber}`;
}
