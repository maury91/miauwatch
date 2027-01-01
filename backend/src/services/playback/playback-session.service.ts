import { createHash, randomBytes } from 'node:crypto';

import { logger } from '@logger';
import {
  type PlaybackHealth,
  type RemuxStatus,
  UPGRADE_CLAIM_PREFIX,
} from '@miauwatch/service-contracts';
import { type Quality, VideoCodec } from '@miauwatch/source-metadata-extractor';

import type { Database } from '@database/database';
import type { ContentSource } from '@entities/content-source.entity';
import type { PlaybackGrant } from '@entities/playback-grant.entity';
import { AuthError } from '@errors/auth.errors';
import type { ConfigService } from '@mytypes/configuration';
import { MAX_AVOIDED_SOURCES, type PlayableRef } from '@mytypes/playable.types';
import type { ProgressUpdateRequest } from '@mytypes/progress.types';
import type { ContentSourceRepository } from '@repositories/content-source.repository';
import type { PlaybackGrantRepository } from '@repositories/playback-grant.repository';
import type { ProgressRepository } from '@repositories/progress.repository';
import type { UserRepository } from '@repositories/user.repository';
import {
  AHEAD_SECONDS,
  type BetterVideoFind,
  type BetterVideoRequest,
  type BetterVideoService,
} from '@services/av-sync/better-video.service';
import type { SyncPairingService } from '@services/av-sync/sync-pairing.service';
import {
  type DualSourceOffer,
  qualityLabel,
  type SyncedTracksService,
} from '@services/av-sync/synced-tracks.service';
import {
  currentJourney,
  type SourceJourneyHandle,
  type SourceJourneyRecorder,
  withJourney,
} from '@services/diagnostics/source-journey.recorder';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import type { PlaybackTarget } from '@services/playback/playback-target';
import type {
  PlayablePreparationService,
  PlaybackPreferences,
  SourceAttempt,
  SourceUpgrade,
} from '@services/preload/playable-preparation.service';
import type { SourceWarmupController } from '@services/preload/source-warmup.controller';
import { findResumeFraction } from '@services/progress/resume-fraction';
import type { SourceHealthService } from '@services/source/source-health.service';
import type { SourcesClientService } from '@services/sources-client/sources-client.service';
import {
  expectedAudioLanguage,
  likelyHasAudio,
  viewerLanguages,
} from '@utils/release-language.util';
import { probedLanguages, streamLanguageCode } from '@utils/stream-language.util';

import {
  type AudioHuntService,
  audioVerdict,
  PLAYING_HUNT,
  PRELOAD_HUNT,
} from './audio-hunt.service';
import {
  AudioConversionRequiredError,
  AudioPlaybackError,
  type AudioPlaybackPreferences,
  type AudioPlaybackService,
  type AudioStreamStage,
  type ExternalSkip,
  mergeExternalSkip,
  type PlaybackDelivery,
  type ProbeResult,
  type SkipTimes,
  UnplayableSourcesError,
} from './audio-playback.service';
import { ClamAvUnavailableError } from './clamav.service';
import {
  namedForConversion,
  namedStandIn,
  standsIn,
  type VideoSize,
} from './conversion-alternatives';
import { SourceRecovery } from './source-recovery';
import { supplyOutlook, viewerReader } from './starvation';
import { assessSwarm, type SwarmSample } from './swarm-health';
import {
  codecsPlayable,
  remuxCodecs,
  remuxDelivery,
  remuxPlayable,
  remuxReplaces,
  type RemuxRequest,
  type TvRemuxService,
} from './tv-remux.service';
import {
  MAX_CLAMAV_SCAN_BYTES,
  WatchOnceRejectedError,
  type WatchOnceService,
  WatchOnceSizeRejectedError,
  WatchOnceTimeoutError,
} from './watch-once.service';

/** How often live sessions' sources are sampled. */
const HEALTH_SAMPLE_MS = 1_000;
/** Files whose health is looked up at once in a cycle, so one slow file does not stall the rest. */
const HEALTH_LOOKUP_CONCURRENCY = 4;
const SAMPLE_HISTORY = 15;
/** A session whose stream has not opened yet is watched this long (it may be waiting on metadata). */
const STARTUP_WINDOW_MS = 60_000;
/**
 * Uninterrupted streaming without starving that proves a source plays; it is then recorded once
 * per session as a ranking signal.
 */
const PROVEN_PLAY_MS = 180_000;
/**
 * A stream that delivers nothing for this long (backpressure, pause) starts its proof over; the
 * proof only completes when bytes are still reaching the viewer at its end.
 */
const PROVEN_PLAY_DELIVERY_MS = 30_000;
/** The primary must deliver this long before its backup torrent is released. */
const HEDGE_RELEASE_MS = 10_000;
/** Stored video that shows a playback was fine: only its loss is a warning, not a slow start. */
const COMFORTABLE_SECONDS = 60;
/** Running out within this: another source gets ready. The hedge goes once it is twice as far. */
const PREPARE_WITHIN_SECONDS = 5 * 60;
/** Running out within this: the viewer moves to their standby, which has the same picture. */
const STANDBY_WITHIN_SECONDS = 2 * 60;
/** Running out within this: they move to whatever is ready. */
const LEAVE_WITHIN_SECONDS = 45;
/** How long the outlook must stay bad: one slow moment is not a source going away. */
const RISK_CONFIRM_MS = 10_000;
/** Speed samples (one a second) an outlook needs. */
const MIN_SUPPLY_SAMPLES = 10;
/** The viewer moved this far from where they were expected: they seeked. */
const SEEK_SECONDS = 30;
/** What was checked for a viewer holds while they are this near to where they were. */
const CHECK_DRIFT_SECONDS = 5;
/** A backup's opening follows the viewer this often. */
const HEDGE_REWARM_MS = 30_000;
/** A standby is looked for once playback has gone well for this long, and again after a failure. */
const STANDBY_AFTER_MS = 60_000;
const STANDBY_RETRY_MS = 10 * 60_000;
/** How much of the standby is kept past the viewer, and how often it follows them. */
const STANDBY_SECONDS = 150;
const STANDBY_REWARM_MS = 15_000;
/** It must have this much past the viewer to take over. */
const STANDBY_READY_SECONDS = 45;
/** Found short this many times in a row while playback was fine, it is no standby. */
const STANDBY_MISSES = 4;
/** A player that did not take the standby by now won't. */
const STANDBY_OFFER_MS = 15_000;
/** Bitrate assumed before a file's size is known. */
const DEFAULT_REQUIRED_BYTES_PER_SECOND = 512 * 1024;
const DEFAULT_DURATION_SECONDS = { movie: 7_200, episode: 2_700 } as const;

export interface PlaybackSessionSource {
  id: number;
  quality: Quality | '3D' | null;
  size: number;
  videoCodec: VideoCodec | null;
  broadcasters: number | null;
  watchers: number | null;
}

/**
 * The delivery found once a session's background probe finishes. `recreate` means the
 * optimistic source cannot play here; the client asks for a new session, which now knows why.
 * `unprobed` means the probe gave up: the direct stream stands, so a direct-stream failure the
 * client held while waiting is now final.
 */
export interface PlaybackDeliveryUpdate {
  userId: string;
  sessionId?: string;
  playbackId: string;
  /**
   * `audio-found`: another source has audio in the viewer's language, which this one lacks.
   * `recreate` with `sourceFailed`: the session's source stopped delivering data, so a new session
   * should not ask for it again, even when the viewer chose it.
   * `skip-times`: the playing file's intro and credits, known after its delivery was sent.
   * `better-video`: a source with a better picture plays this audio synced (found by the
   * background search the viewer's setting asks for), or, as its `standby`, one as good takes over
   * from a source running out: the player switches to it.
   */
  update:
    | { type: 'audio-found'; sourceId: number; language: string }
    | { type: 'better-video'; offer: DualSourceOffer }
    | { type: 'delivery'; delivery: PlaybackDelivery; streamUrl: string }
    | { type: 'recreate'; reason: string; sourceFailed?: boolean }
    | { type: 'skip-times'; times: SkipTimes }
    | { type: 'unprobed' };
}

/** A session that may still be playing, for per-playback pushes. */
export interface LivePlayback {
  transfer?: PlaybackHealth['transfer'];
  playbackId: string;
  userId: string;
  sessionId?: string;
  sourceId: number;
  /** The played file; unknown until the stream route resolves it. */
  filePath?: string;
}

/** Where a playback's converted stream is while its player waits for it (after a seek, say). */
export interface PlaybackStreamStage {
  userId: string;
  sessionId?: string;
  playbackId: string;
  stage: AudioStreamStage;
}

/** A candidate source being checked while a viewer waits for playback to start. */
export interface PlaybackSourceAttempt {
  userId: string;
  sessionId?: string;
  playable: PlayableRef;
  attempt: SourceAttempt;
}

export interface CreateSessionOptions {
  previousPlaybackId?: string;
  showSourceStats?: boolean;
  /**
   * Look for a better picture with this audio synced onto it, while the viewer watches in a
   * language other than the original (their setting).
   */
  dualSourceOffer?: boolean;
  avoidSourceIds?: readonly number[];
  /** The source the viewer chose; played while it is a candidate. */
  sourceId?: number;
  deferDownload?: boolean;
  prebufferKey?: string;
  onStage?: (name: string) => void;
  sessionId?: string;
}

const RUNNING_OUT = 'The source is too slow and its stored video runs out.';

/** A fixed code for why a viewer was told to start a new session, from the message they get. */
function recreateReason(message: string): string {
  if (message === 'The source stopped delivering data.') return 'source_failed';
  if (message === RUNNING_OUT) return 'running_out';
  if (message === 'A TV version of this file is ready.') return 'remux_ready';
  if (message.startsWith('The source needs')) return 'needs_conversion';
  return 'other';
}

/** No session could be created: no source exists, or every source proved fake. */
export class PlaybackUnavailableError extends Error {
  constructor(readonly reason: 'exhausted' | 'insufficient_storage' | 'not_found') {
    super(
      reason === 'exhausted'
        ? 'Every source found for this title is fake'
        : reason === 'insufficient_storage'
          ? 'There is not enough storage to play any source of this title'
          : 'No playable source available'
    );
  }
}

/** Waits before inspecting a playing source's audio again after a failed inspection. */
const INSPECTION_RETRY_DELAYS_MS = [5_000, 15_000];

/** Other sources checked for one that plays without converting audio, before converting. */
const MAX_CONVERSION_ALTERNATIVES = 3;
/** Those whose file can't be opened (a dead link) don't count as checked, up to this many. */
const MAX_UNRESOLVED_ALTERNATIVES = 8;
/** Sources a start tries when this client can't play the ones picked, even converted. */
const MAX_DELIVERY_ATTEMPTS = 4;
/** How long a stand-in's file may take to probe before its name alone decides. */
const STAND_IN_PROBE_MS = 10_000;
/** How long the whole look for a stand-in may take before the source is converted instead. */
const STAND_IN_SEARCH_MS = 20_000;
/**
 * How long a viewer waiting for playback to start is kept for a source that needs no conversion.
 * Past it the file plays converted, and the search goes on behind it.
 */
const STARTING_STAND_IN_SEARCH_MS = 2_000;
/** A file whose search behind playback ended is not searched for again this soon. */
const STAND_IN_RETRY_MS = 10 * 60_000;
/** How long provider skip times may take. Playback never waits for them: late ones follow it. */
const SKIP_RESOLVE_TIMEOUT_MS = 10_000;

/** Searches for a better picture per session: one whose viewer moved away meanwhile may run again. */
const MAX_BETTER_VIDEO_SEARCHES = 3;
/** Wait before searching again, longer than a switch the viewer's player takes up needs. */
const BETTER_VIDEO_RETRY_MS = 60_000;
/** Players report every ten seconds while playing: one silent for longer is gone. */
const PLAYING_REPORT_MS = 30_000;
/** A paused player reports nothing more: its viewer is expected back for this long. */
const PAUSED_REPORT_MS = 10 * 60_000;
/** A playing viewer is taken to have moved on since their last report, by no more than this. */
const MAX_PLAYHEAD_LEAD_SECONDS = 15;

/** Provider skip times being looked up, and what they are once `times` settled. */
interface PendingSkip {
  times: Promise<ExternalSkip | undefined>;
  known?: ExternalSkip;
}

interface LiveSession {
  /** Hash of the session's streaming key, to tell which playback a stream request serves. */
  keyHash: string;
  showSourceStats?: boolean;
  /**
   * The viewer wants a better picture looked for (their setting): the playing file, until the
   * search starts once the file's delivery is known.
   */
  betterVideo?: {
    target: PlaybackTarget;
    preferences: AudioPlaybackPreferences;
    /** Sources the viewer's player already failed to play. */
    avoidSourceIds: readonly number[];
    searches: number;
    /** The race behind the link the session started on: its winner is tried first. */
    upgrade?: SourceUpgrade;
    /** No search before this time (ms). */
    notBefore: number;
  };
  upgradeDelivery?: PlaybackDelivery;
  /**
   * What the session plays, for viewers whose setting lets the player change source by itself: a
   * standby or a recovered source is checked against it.
   */
  playing?: Pick<
    NonNullable<LiveSession['betterVideo']>,
    'avoidSourceIds' | 'preferences' | 'target'
  >;
  /** Searches for another picture under way. */
  searching?: number;
  /** How the stored video ahead of the viewer develops. */
  supply?: {
    fraction: number;
    speeds: number[];
    /** It once had COMFORTABLE_SECONDS since the viewer last seeked. */
    comfortable: boolean;
    riskSince?: number;
  };
  /** Seconds of video stored ahead at the worst moment after it was comfortable. */
  lowestBufferSeconds?: number;
  /** A source as good as the playing one, checked and kept ahead of the viewer to take over. */
  standby?: {
    target: PlaybackTarget;
    language: string;
    ownerKey: string;
    warmedAt: number;
    misses: number;
    offeredAt?: number;
  };
  /** No standby is looked for before this time (ms). */
  standbyNotBefore?: number;
  /** Being moved off its source before the stored video runs out. */
  leaving?: boolean;
  /** The delivery the client was given, which late skip times are merged into. */
  delivery?: PlaybackDelivery;
  /** Provider skip times that came before the delivery did. */
  externalSkip?: ExternalSkip;
  playhead?: {
    fraction: number;
    positionSeconds: number;
    at: number;
    playing: boolean;
    advancing: boolean;
    durationSeconds: number;
    language?: string;
  };
  /** Where the viewer last read the file (0–1), from health checks. */
  readFraction?: number;
  transfer?: PlaybackHealth['transfer'];
  /** The source journey the session belongs to, when one is recorded. */
  journey?: SourceJourneyHandle;
  /** What the health samples saw over the session, summarised in its journey when it ends. */
  observed?: {
    samples: number;
    speedSum: number;
    maxPeers: number;
    weakVerdicts: number;
    /** Sum of the speeds left without the fastest peer, and how many samples told it. */
    reliableSpeedSum?: number;
    reliableSamples?: number;
    firstByteAt?: number;
    lastByteAt?: number;
    deliveringSince?: number;
    proven?: boolean;
    streamSeen: boolean;
  };
  sourceId: number;
  userId: string;
  sessionId?: string;
  expiresAt: number;
  createdAt: number;
  playable: PlayableRef;
  /** The preferences the session's source was selected with, reused for its backup. */
  preferences: AudioPlaybackPreferences & PlaybackPreferences;
  /** The sources its request avoided, when there were any. */
  avoided?: readonly number[];
  filePath?: string;
  durationSeconds?: number;
  samples: SwarmSample[];
  /**
   * When its source was first observed with the viewer waiting on it (a torrent fetching the file
   * list, or an open stream). Startup starvation counts from here, not from `createdAt`: time
   * spent preparing the source on the server is not the swarm's fault.
   */
  watchedSince?: number;
  healthySince?: number;
  /**
   * When the engine's connection last came back after an outage. Starvation counts from here at
   * the earliest: a stall while the engine was fenced off is not the swarm's fault.
   */
  networkRestoredAt?: number;
  /** The engine was last seen fenced off the network (its VPN down). */
  networkDown?: boolean;
  /**
   * When the current unstarved, delivering stretch began; cleared when the stream starves,
   * closes, or delivers nothing for PROVEN_PLAY_DELIVERY_MS.
   */
  provenSince?: number;
  /** The source was recorded as proven playable for this session. */
  provenRecorded?: boolean;
  /** Its file started reaching the viewer. */
  started?: boolean;
  /** Ends the race behind the link the session started on. */
  stopUpgrade?: () => void;
  /** A second source warming in case this one fails; `sourceId` once its claim exists. */
  hedge?: {
    ownerKey: string;
    sourceId?: number;
    target?: PlaybackTarget;
    range?: { firstPiece: number; lastPiece: number };
    /** Where in the file `range` starts (0–1): it says nothing of the rest. */
    fraction?: number;
    warmedAt?: number;
  };
  /**
   * Plays converted audio while its file's TV remux is built; recreated once the remux is ready
   * where the viewer is.
   */
  awaitingRemux?: boolean;
  /**
   * Told to move to another source: still streaming until its player switches, but no longer a
   * reason to keep its source for the viewer, so the replacement's admission can reclaim it.
   */
  retiring?: boolean;
  /** The viewer chose the source: it plays as chosen, converted when it needs it. */
  chosenSource?: boolean;
  /**
   * Prepared ahead (the next episode) with its download deferred: nobody waits on its source
   * until a stream opens, so a swarm that has not started yet is not starving anyone.
   */
  deferred?: boolean;
  /**
   * Plays unprobed because its probe failed: what gives it its delivery once a background retry
   * probes the file (see AudioPlaybackService.onProbed).
   */
  unprobed?: {
    target: PlaybackTarget;
    preferences: AudioPlaybackPreferences;
    session: { userId: string; sessionId?: string; playbackId: string; streamingKey: string };
  };
}

/**
 * What a source played instead of one needing conversion must avoid: any conversion (when the
 * client asked to avoid converting audio) or only video conversion.
 */
type ConversionAvoided = 'any' | 'video';

/** The source that needs converting, which another must stand in for (see `standsIn`). */
/** The stream a viewer watches, as `liveStream` reports it. */
export interface LiveStream {
  playbackId: string;
  userId: string;
  sessionId?: string;
  playable: PlayableRef;
  preferences: AudioPlaybackPreferences & PlaybackPreferences;
  sourceId: number;
  /** The file played; unknown until the stream route resolves it. */
  filePath?: string;
  /** The viewer's source journey of it, when one is recorded. */
  journey?: SourceJourneyHandle;
}

interface ConversionReference {
  source: Parameters<typeof standsIn>[0]['reference'] & { id: number };
  avoid: ConversionAvoided;
  /** The client decodes H.265 itself, without conversion. */
  decodesHevc: boolean;
  /** The converted file: its probed frame size is what a stand-in is compared with. */
  target?: PlaybackTarget;
  /**
   * The audio language the viewer chose the source for: a stand-in must likely have it, since an
   * English release (which `namedStandIn` always accepts) would undo the viewer's choice.
   */
  audioLanguage?: string;
}

export interface PlaybackSession {
  playbackId: string;
  streamingKey: string;
  streamUrl: string;
  delivery?: PlaybackDelivery;
  /** Streams start before the file is probed; the delivery follows over realtime. */
  deliveryPending?: boolean;
  episodeMatchKind?: 'combined' | 'single';
  source: PlaybackSessionSource;
  /** Which of the compatible sources this session plays. */
  sourceAttempt?: { position: number; total: number };
  preparation: {
    state: 'cold' | 'warm' | 'warming';
    localStart?: 'complete' | 'opening';
    verifiedBytes: number;
    allocatedBytes: number;
  };
  expiresAt: string;
}

export interface PlaybackSessionServiceOptions {
  db: Database;
  preparation: PlayablePreparationService;
  config: ConfigService;
  warmup?: SourceWarmupController;
  storage?: Pick<MediaLoadClientService, 'getStorageState'>;
  audioPlaybackService?: AudioPlaybackService;
  sourceHealth?: Partial<Pick<SourceHealthService, 'forgive'>> &
    Pick<SourceHealthService, 'hasFailed' | 'markFailed' | 'onFailed'>;
  downloads?: Partial<Pick<MediaLoadClientService, 'getRangeProgress' | 'getTimeCoverage'>> &
    Pick<
      MediaLoadClientService,
      'getPlaybackHealth' | 'getWarmupTargetBytes' | 'releaseClaims' | 'warmSource'
    >;
  progress?: Pick<ProgressRepository, 'findByKey'>;
  playedSources?: Pick<ContentSourceRepository, 'recordPlayed'>;
  remux?: Pick<TvRemuxService, 'existing' | 'onChange' | 'request' | 'status' | 'usable'>;
  watchOnce?: WatchOnceService;
  users?: Pick<UserRepository, 'findPlaybackAccess'>;
  /** Looks for a source with the viewer's audio language when the chosen one lacks it. */
  audioHunt?: Pick<AudioHuntService, 'hunt'>;
  /** Records each Watch as a source journey, for diagnosing slow or failed starts. */
  journeys?: Pick<SourceJourneyRecorder, 'beginPlay' | 'forPlayback'>;
  /** Resolves an http source's link for its provider-supplied skip times. */
  sourcesClient?: Pick<SourcesClientService, 'resolveHttp'>;
  /** Better pictures carrying a playing file's audio, synced (dual-source playback). */
  dualSource?: Pick<SyncedTracksService, 'offerFor'>;
  /** Looks for such a picture while the viewer watches a dub. */
  betterVideo?: Pick<BetterVideoService, 'search'>;
  /** Viewers' reports of a combined track out of sync. */
  syncReports?: Pick<SyncPairingService, 'report'>;
}

/** The source a viewer's next episode is downloading on; see `notePrefetched`. */
interface PrefetchedSource {
  sourceId: number;
  expiresAt: number;
  audioLanguage?: string;
  /** The preferences it was found to play with as it is; unset while that is not settled. */
  settledFor?: AudioPlaybackPreferences & PlaybackPreferences;
}

/**
 * The source a search found that plays without conversion; `incomplete` when the search could not
 * finish, null when it finished without one.
 */
type ConversionFreeSearch = { incomplete: true } | { sourceId: number; avoided: number[] } | null;

/** Lists whose order is a priority (the first language wins), kept as they are. */
const ORDERED_PREFERENCES = new Set(['audioLanguages']);

/**
 * A value with its keys sorted and lists of names in order (codecs, containers: sets), unset fields
 * dropped. A priority list keeps its order.
 */
const canonical = (value: unknown, key?: string): unknown => {
  if (Array.isArray(value))
    return value.every(item => typeof item === 'string') && !ORDERED_PREFERENCES.has(key ?? '')
      ? [...value].sort()
      : value.map(item => canonical(item));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, field]) => field !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, field]) => [name, canonical(field, name)])
    );
  return value;
};

/** Whether two clients' playback preferences are the same, whatever their order. */
const samePreferences = (left: object, right: object): boolean =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

export class PlaybackSessionService {
  private readonly grants: PlaybackGrantRepository;
  private readonly deliveryListeners = new Set<(event: PlaybackDeliveryUpdate) => void>();
  private readonly attemptListeners = new Set<(event: PlaybackSourceAttempt) => void>();
  private readonly stageListeners = new Set<(event: PlaybackStreamStage) => void>();
  /** Sessions that may still be streaming, so a failed source can move them elsewhere. */
  /**
   * When a viewer's title may be searched for a stand-in behind playback again (ms), and what the
   * search found for the source that was converted: the session it moves them to plays that.
   */
  private readonly searchedBehind = new Map<
    string,
    {
      until: number;
      found?: { sourceId: number; avoided: number[]; from: number; preferences: object };
    }
  >();
  /** Until when a viewer is not moved again from a source to a direct link. */
  private readonly movedToDirect = new Map<string, { sourceId: number; until: number }>();
  private readonly liveSessions = new Map<string, LiveSession>();
  /** Aborted by `endUser`, by user. */
  private readonly access = new Map<string, AbortController>();
  /** How many times a user's access ended, to notice one that did during a read. */
  private endedUsers = 0;
  /**
   * The source each viewer's next episode is downloading on, by `userId` and playable key, so
   * the session started when it plays opens on that download rather than ranking afresh.
   */
  private readonly prefetchedSources = new Map<string, PrefetchedSource>();
  /** Sessions whose viewer position is being compared with their remux's progress. */
  private readonly checkingRemux = new Set<string>();
  /** The latest remux status heard while a session was being checked, checked next. */
  private readonly nextRemuxStatus = new Map<string, RemuxStatus>();
  private healthTimer: ReturnType<typeof setInterval> | undefined;
  private checkingHealth = false;
  private readonly ttlMs: number;

  private readonly preparation: PlayablePreparationService;
  private readonly warmup?: SourceWarmupController;
  private readonly storage?: Pick<MediaLoadClientService, 'getStorageState'>;
  private readonly audioPlaybackService?: AudioPlaybackService;
  private readonly sourceHealth?: PlaybackSessionServiceOptions['sourceHealth'];
  private readonly downloads?: PlaybackSessionServiceOptions['downloads'];
  /** Torrents viewers were moved off, given a chance to catch up. */
  private readonly recovery?: SourceRecovery;
  /**
   * Watched claims to release once `recovery` has its own on the source, by source and owner.
   * Forgotten once the viewer plays the source again: the claim is that session's then.
   */
  private readonly handingOver = new Map<string, symbol>();
  /**
   * Session starts promoted to a source and not over yet, by source and owner. They share the
   * watched claim, so its release waits for them (`release`): it goes if none plays the source.
   */
  private readonly admitting = new Map<
    string,
    { sourceId: number; admissions: Set<symbol>; release: boolean }
  >();
  private readonly progress?: Pick<ProgressRepository, 'findByKey'>;
  private readonly playedSources?: Pick<ContentSourceRepository, 'recordPlayed'>;
  private readonly remux?: Pick<
    TvRemuxService,
    'existing' | 'onChange' | 'request' | 'status' | 'usable'
  >;
  private readonly watchOnce?: WatchOnceService;
  private readonly users?: Pick<UserRepository, 'findPlaybackAccess'>;
  private readonly audioHunt?: Pick<AudioHuntService, 'hunt'>;
  private readonly journeys?: Pick<SourceJourneyRecorder, 'beginPlay' | 'forPlayback'>;
  private readonly sourcesClient?: Pick<SourcesClientService, 'resolveHttp'>;
  private readonly dualSource?: Pick<SyncedTracksService, 'offerFor'>;
  private readonly betterVideo?: Pick<BetterVideoService, 'search'>;
  private readonly syncReports?: Pick<SyncPairingService, 'report'>;

  constructor({
    db,
    preparation,
    config,
    warmup,
    storage,
    audioPlaybackService,
    sourceHealth,
    downloads,
    progress,
    playedSources,
    remux,
    watchOnce,
    users,
    audioHunt,
    journeys,
    sourcesClient,
    dualSource,
    betterVideo,
    syncReports,
  }: PlaybackSessionServiceOptions) {
    this.dualSource = dualSource;
    this.betterVideo = betterVideo;
    this.syncReports = syncReports;
    this.journeys = journeys;
    this.preparation = preparation;
    this.warmup = warmup;
    this.storage = storage;
    this.audioPlaybackService = audioPlaybackService;
    this.sourceHealth = sourceHealth;
    this.downloads = downloads;
    if (downloads?.getRangeProgress)
      this.recovery = new SourceRecovery(
        {
          getPlaybackHealth: (...args) => downloads.getPlaybackHealth(...args),
          getRangeProgress: (...args) => downloads.getRangeProgress!(...args),
          releaseClaims: (...args) => downloads.releaseClaims(...args),
          warmSource: (...args) => downloads.warmSource(...args),
        },
        (viewer, target) => this.searchRecovered(viewer, target)
      );
    this.progress = progress;
    this.playedSources = playedSources;
    this.remux = remux;
    this.watchOnce = watchOnce;
    this.users = users;
    this.audioHunt = audioHunt;
    this.sourcesClient = sourcesClient;
    this.grants = db.getPlaybackGrantRepository();
    this.ttlMs = config.getOrThrow('STREAM_TOKEN_EXPIRATION');
    sourceHealth?.onFailed(sourceId => this.failOver(sourceId));
    remux?.onChange(
      status => this.remuxChanged(status),
      () => void this.resyncRemuxes()
    );
    audioPlaybackService?.onProbed?.(target => this.probedLate(target));
    this.onDeliveryUpdate(event => {
      if (event.update.type !== 'recreate') return;
      const journey = this.liveSessions.get(event.playbackId)?.journey;
      (journey ?? this.journeys?.forPlayback(event.playbackId))?.event('recreate', {
        reason: recreateReason(event.update.reason),
        data: { message: event.update.reason },
      });
    });
  }

  /** A file a session plays unprobed was probed at last: give the session its delivery. */
  private probedLate(target: PlaybackTarget): void {
    for (const live of this.liveSessions.values()) {
      const unprobed = live.unprobed;
      if (
        !unprobed ||
        unprobed.target.source.id !== target.source.id ||
        unprobed.target.filePath !== target.filePath ||
        live.expiresAt <= Date.now()
      )
        continue;
      live.unprobed = undefined;
      this.deliverWhenProbed(unprobed.target, unprobed.preferences, unprobed.session);
    }
  }

  // The TV may read an already stored file before Play. No watched grant, health
  // monitoring or progress until create() independently admits this exact file.
  private readonly buffers = new Map<
    string,
    {
      userId: string;
      sessionId: string;
      playableKey: string;
      playableKind: PlayableRef['kind'];
      sourceId: number;
      filePath: string;
      expiresAt: number;
      resumeFraction?: number;
      activating?: boolean;
      preferences: AudioPlaybackPreferences & PlaybackPreferences;
    }
  >();

  async prebuffer(
    userId: string,
    sessionId: string,
    playable: PlayableRef,
    preferences: AudioPlaybackPreferences & PlaybackPreferences
  ) {
    if (!sessionId || !preferences.nativeAudioTracks) return null;
    const access = this.accessSignal(userId);
    const [user, resumeFraction] = await Promise.all([
      this.users?.findPlaybackAccess(userId),
      findResumeFraction(this.progress, userId, playable),
    ]);
    if (user?.watchOnce || (user && user.status !== 'active')) return null;
    const ahead = this.prefetchedSource(userId, playable, [], preferences.audioLanguage);
    const prepared = await this.preparation.prepare(playable, {
      through: 'local',
      userId,
      workClass: 'background',
      preferences,
      resumeFraction,
      ...(ahead ? { preferSourceIds: [ahead.sourceId] } : {}),
      ...(ahead?.audioLanguage ? { languagePrefetchSourceId: ahead.sourceId } : {}),
    });
    const target = prepared.target;
    if (!prepared.localStart || !target || target.matchKind === 'combined') return null;
    const delivery = await this.audioPlaybackService
      ?.inspect(target, preferences, true)
      .catch(() => null);
    if (delivery?.mode !== 'direct' || !(delivery.durationSeconds > 0)) return null;
    // Access ended while the file was prepared: a key made now would outlive it
    if (access.aborted) return null;
    const now = Date.now();
    // Focus requests can finish out of order. Keep the last two keys per TV
    // and never interrupt a grant being written for an admitted player.
    let previous: string | undefined;
    for (const [hash, item] of this.buffers) {
      if (item.activating) continue;
      if (item.expiresAt <= now) this.buffers.delete(hash);
      else if (item.sessionId === sessionId && item.userId === userId) {
        if (previous) this.buffers.delete(previous);
        previous = hash;
      }
    }
    const key = randomBytes(32).toString('base64url');
    const lifetime = Math.min(this.ttlMs, 45 * 60_000);
    this.buffers.set(this.hash(key), {
      userId,
      sessionId,
      playableKey: this.playableKey(playable),
      playableKind: playable.kind,
      sourceId: target.source.id,
      filePath: target.filePath,
      expiresAt: now + lifetime,
      resumeFraction,
      preferences,
    });
    return {
      key,
      streamUrl: this.streamUrl(key),
      lifetime,
      startSeconds: Math.min(
        (resumeFraction ?? 0) * delivery.durationSeconds,
        Math.max(0, delivery.durationSeconds - 1)
      ),
    };
  }

  prebufferTarget(key: string) {
    const item = this.buffers.get(this.hash(key));
    return item && item.expiresAt > Date.now() ? item : undefined;
  }

  /**
   * Provider-supplied skip times for an http source, from its resolved link. Undefined for
   * torrent sources and whenever the resolve fails or stalls past
   * `SKIP_RESOLVE_TIMEOUT_MS`: skip metadata never blocks playback, so the chapter-derived
   * windows stand. The returned promise is what `create()` caches per source, so a timed-out
   * resolve is never re-waited. The sealed reference is never logged.
   */
  private async resolveExternalSkip(source: ContentSource): Promise<ExternalSkip | undefined> {
    if (source.transport !== 'http' || !source.url || !this.sourcesClient) return undefined;
    try {
      const link = await beforeDeadline(
        this.sourcesClient.resolveHttp(source.url),
        Date.now() + SKIP_RESOLVE_TIMEOUT_MS
      );
      if (!link.skip?.intro && !link.skip?.credits) return undefined;
      const externalSkip: ExternalSkip = {
        ...(link.skip.intro
          ? { introStartSeconds: link.skip.intro.start, introEndSeconds: link.skip.intro.end }
          : {}),
        ...(link.skip.credits
          ? {
              creditsStartSeconds: link.skip.credits.start,
              creditsEndSeconds: link.skip.credits.end,
            }
          : {}),
      };
      return Object.keys(externalSkip).length ? externalSkip : undefined;
    } catch {
      logger.warn(
        'PlaybackSessionService',
        `Could not resolve skip times for source ${source.id}; using chapter values`
      );
      return undefined;
    }
  }

  /**
   * A full list of avoided sources had no room for the client's oldest ones: they come from what
   * the playback before it avoided. Only those: the client leaves out the oldest first, so one
   * missing further on was taken back (a retry tries again what failed for a passing reason).
   */
  private withEarlierAvoided(
    userId: string,
    playable: PlayableRef,
    options: CreateSessionOptions
  ): CreateSessionOptions {
    const { avoidSourceIds, previousPlaybackId } = options;
    if (!previousPlaybackId || (avoidSourceIds?.length ?? 0) < MAX_AVOIDED_SOURCES) return options;
    const before = this.liveSessions.get(previousPlaybackId);
    if (
      !before?.avoided ||
      before.userId !== userId ||
      JSON.stringify(before.playable) !== JSON.stringify(playable)
    )
      return options;
    const listed = new Set(avoidSourceIds);
    const cut = before.avoided.slice(
      0,
      Math.max(
        0,
        before.avoided.findIndex(id => listed.has(id))
      )
    );
    return cut.length ? { ...options, avoidSourceIds: [...cut, ...listed] } : options;
  }

  /**
   * Create a playback session on the best source for the viewer. Recorded as a step of the
   * viewer's source journey (see `SourceJourneyRecorder`), except a deferred next episode's,
   * whose journey starts once its stream is asked for.
   */
  async create(
    userId: string,
    playable: PlayableRef,
    preferences: AudioPlaybackPreferences & PlaybackPreferences,
    options: CreateSessionOptions = {}
  ): Promise<PlaybackSession | null> {
    options = this.withEarlierAvoided(userId, playable, options);
    const journey = options.deferDownload
      ? undefined
      : this.journeys?.beginPlay(userId, playable, options.previousPlaybackId, options.sessionId);
    if (!journey) return this.admitSession(userId, playable, preferences, options);
    const span = journey.span('session', {
      status: 'creating',
      data: {
        ...(options.avoidSourceIds?.length ? { avoided: [...options.avoidSourceIds] } : {}),
        ...(options.sourceId ? { chosenSource: options.sourceId } : {}),
        quality: preferences.quality,
        allowHevc: preferences.allowHevc,
        ...(preferences.audioLanguage ? { audioLanguage: preferences.audioLanguage } : {}),
        ...(preferences.maxBitrateKbps ? { maxBitrateKbps: preferences.maxBitrateKbps } : {}),
        ...(preferences.maxVideoQuality ? { maxVideoQuality: preferences.maxVideoQuality } : {}),
      },
    });
    const stages: Record<string, number> = {};
    const startedAt = Date.now();
    const onStage = (name: string) => {
      stages[name] = Date.now() - startedAt;
      options.onStage?.(name);
    };
    try {
      const session = await withJourney(journey, () =>
        this.admitSession(userId, playable, preferences, { ...options, onStage })
      );
      if (!session) {
        span.end({ status: 'failed', reason: 'no_source', data: { stages } });
        journey.failed('no_source');
        return null;
      }
      span.end({
        status: 'created',
        reason: session.preparation.localStart ?? session.preparation.state,
        sourceId: session.source.id,
        data: {
          stages,
          delivery: session.delivery?.mode ?? (session.deliveryPending ? 'pending' : null),
          ...(session.sourceAttempt ? { attempt: session.sourceAttempt } : {}),
          verifiedBytes: session.preparation.verifiedBytes,
          quality: session.source.quality,
          seeders: session.source.broadcasters,
        },
      });
      journey.sessionCreated(session.playbackId, session.source.id);
      return session;
    } catch (error) {
      const reason =
        error instanceof PlaybackUnavailableError
          ? error.reason
          : error instanceof AudioPlaybackError
            ? 'needs_conversion'
            : 'error';
      span.end({
        status: 'failed',
        reason,
        data: { stages, error: error instanceof Error ? error.message : String(error) },
      });
      journey.failed(reason);
      throw error;
    }
  }

  private async admitSession(
    userId: string,
    playable: PlayableRef,
    preferences: AudioPlaybackPreferences & PlaybackPreferences,
    options: CreateSessionOptions
  ): Promise<PlaybackSession | null> {
    const admission = Symbol();
    try {
      return await this.createSession(userId, playable, preferences, options, admission);
    } finally {
      this.admissionOver(admission, this.watchOwnerKey(userId, playable));
    }
  }

  private async createSession(
    userId: string,
    playable: PlayableRef,
    preferences: AudioPlaybackPreferences & PlaybackPreferences,
    options: CreateSessionOptions,
    admission: symbol
  ): Promise<PlaybackSession | null> {
    const access = this.accessSignal(userId);
    // Prefetches never download or download-verify a file, so watch-once does not apply to them.
    const [user, resumeFraction] = await Promise.all([
      options.deferDownload ? undefined : this.users?.findPlaybackAccess(userId),
      options.deferDownload ? undefined : findResumeFraction(this.progress, userId, playable),
    ]);
    if (user && user.status !== 'active') throw new AuthError();
    options.onStage?.('profile');
    const watchOnce = user?.watchOnce === true ? this.watchOnce : undefined;
    const watchOwner = this.watchOwnerKey(userId, playable);
    let lastAttempt: SourceAttempt | undefined;
    const avoidSourceIds = [...(options.avoidSourceIds ?? [])];
    /** Tried here, in a format this client can't play. */
    const unplayable = new Set<number>();
    // With the antivirus scan on, a file over its ceiling can never be admitted. Sources are not
    // sorted by size, so filter the oversized ones out up front: otherwise the three source
    // attempts a session gets can all land on files the scan will reject. A movie's torrent size
    // is its file size; a season pack's is not, so leave episodes to the per-file check.
    const acceptSource =
      watchOnce?.avScanActive && playable.kind === 'movie'
        ? (source: ContentSource) => source.size <= MAX_CLAMAV_SCAN_BYTES
        : undefined;
    const prefetchedEntry = options.deferDownload
      ? undefined
      : this.prefetchedSource(userId, playable, avoidSourceIds, preferences.audioLanguage);
    const prefetched = prefetchedEntry?.sourceId;
    // The links found to work for this viewer instead of sources that did not start
    const provenLinks = avoidSourceIds.flatMap(id => {
      const moved = this.movedToDirect.get(`${userId}:${id}`);
      return moved && moved.until > Date.now() ? [moved.sourceId] : [];
    });
    // `sourceId` pins a source validated as a stand-in, which the plain ranking may not pick.
    // An upgrade needs the viewer's setting, and a watch-once file is verified whole first
    const playFirstLink =
      !!options.dualSourceOffer && !!this.betterVideo && !watchOnce && !options.deferDownload;
    /** The race going on behind the link chosen, until its session takes it over. */
    let upgrade: SourceUpgrade | undefined;
    const prepare = async (
      allowHevc: boolean,
      avoid: readonly number[] = avoidSourceIds,
      sourceId = options.sourceId
    ) => {
      upgrade?.stop();
      upgrade = undefined;
      const preferred = [...(prefetched !== undefined ? [prefetched] : []), ...provenLinks].filter(
        id => !avoid.includes(id)
      );
      const result = await this.preparation.prepare(playable, {
        through: options.deferDownload ? 'sources' : 'warm',
        ...(!sourceId && !options.deferDownload ? { selection: 'immediate' as const } : {}),
        userId,
        onProfileAudio: audioLanguage => {
          preferences = { ...preferences, audioLanguage };
        },
        ...(resumeFraction ? { resumeFraction } : {}),
        ...(avoid.length ? { avoidSourceIds: avoid } : {}),
        ...(sourceId ? { sourceId } : playFirstLink ? { playFirstLink } : {}),
        ...(preferred.length ? { preferSourceIds: preferred } : {}),
        ...(prefetched !== undefined &&
        !avoid.includes(prefetched) &&
        prefetchedEntry?.audioLanguage
          ? { languagePrefetchSourceId: prefetched }
          : {}),
        ...(acceptSource ? { acceptSource } : {}),
        preferences: { ...preferences, allowHevc, decodesHevc },
        workClass: 'interactive',
        ownerKey: this.playableKey(playable),
        onSourceAttempt: attempt => {
          lastAttempt = attempt;
          if (options.deferDownload) return;
          for (const listener of this.attemptListeners)
            listener({ userId, sessionId: options.sessionId, playable, attempt });
        },
      });
      upgrade = result.upgrade;
      return result;
    };
    const decodesHevc =
      preferences.allowHevc || preferences.supportedMseVideoCodecs?.includes('hevc') === true;
    let allowHevc = decodesHevc || (this.audioPlaybackService?.canConvertHevc?.() ?? false);
    let verifiedTarget: PlaybackTarget | undefined;
    // This admission's watched claim is shared with the viewer's other tabs and sessions on the
    // source: it is only released once none of them uses it.
    const dropClaim = (target: PlaybackTarget) =>
      this.watchOnce!.releaseClaim(target, watchOwner, () =>
        this.ownerPlays(target.source.id, watchOwner)
      );
    /**
     * Watch-once never serves bytes from an unverified file. Every target chosen for a session
     * passes here, including replacements picked by the audio-fallback/switch paths below.
     */
    const admit = async (result: Awaited<ReturnType<typeof prepare>>, hevc: boolean) => {
      // A previous admission claimed a source that is now being replaced (HEVC/audio fallback).
      // That claim never becomes a grant, so retire it before switching or it pins storage
      // forever. A same-target re-admission keeps the claim it already holds.
      if (verifiedTarget && !sameTarget(verifiedTarget, result.target))
        await dropClaim(verifiedTarget);
      // Same target: it is claimed again below, which counts it again; settle this count first.
      else if (verifiedTarget) watchOnce?.claimSettled(verifiedTarget, watchOwner);
      verifiedTarget = undefined;
      if (!watchOnce) return result;
      for (let failures = 0; ; ) {
        if (!result.target) {
          // No file resolved to verify: fail closed instead of serving unverified bytes later.
          throw new PlaybackUnavailableError('not_found');
        }
        // Whether this attempt counted a claim: a failure before it has none of its own to drop,
        // and dropping one would settle another admission's count.
        let claimed = false;
        try {
          // Before claiming: an oversized file can never pass the scan, so download nothing.
          await watchOnce.checkSize(result.target);
          claimed = true;
          await watchOnce.claim(result.target, watchOwner);
          const admission = currentJourney()?.span('admission', {
            status: 'verifying',
            sourceId: result.source?.id ?? null,
          });
          try {
            await watchOnce.verify(result.target);
          } catch (error) {
            admission?.end({
              status: 'rejected',
              reason:
                error instanceof WatchOnceSizeRejectedError
                  ? 'av_size'
                  : error instanceof ClamAvUnavailableError
                    ? 'av_unavailable'
                    : error instanceof WatchOnceTimeoutError
                      ? 'download_timeout'
                      : error instanceof WatchOnceRejectedError
                        ? 'rejected'
                        : 'error',
              data: { error: error instanceof Error ? error.message : String(error) },
            });
            throw error;
          }
          admission?.end({ status: 'passed' });
          verifiedTarget = result.target;
          return result;
        } catch (error) {
          if (error instanceof WatchOnceSizeRejectedError) {
            // Storage is shared with other profiles: skip the source instead of deleting it. The
            // pre-claim check usually throws before claiming, but the post-claim re-check can too.
            const skippedId = result.source?.id;
            if (!claimed)
              currentJourney()?.event('admission', {
                status: 'rejected',
                reason: 'av_size',
                sourceId: skippedId ?? null,
              });
            if (skippedId === undefined) throw new PlaybackUnavailableError('not_found');
            if (result.target && claimed) await dropClaim(result.target);
            logger.info(
              'PlaybackSessionService',
              `Source ${skippedId} is larger than the antivirus scan limit; skipping it`
            );
            if (!avoidSourceIds.includes(skippedId)) avoidSourceIds.push(skippedId);
            if (++failures >= 3) throw new PlaybackUnavailableError('not_found');
            result = await prepare(hevc);
            if (result.exhausted) throw new PlaybackUnavailableError('exhausted');
            if (result.noRoom) throw new PlaybackUnavailableError('insufficient_storage');
            continue;
          }
          if (error instanceof ClamAvUnavailableError) {
            // A scanner outage is infrastructure: keep the file, skip the source, never delete it.
            // The watched claim never expires, so drop it or this source pins storage forever.
            const failedId = result.source?.id;
            if (failedId === undefined || !result.target)
              throw new PlaybackUnavailableError('not_found');
            await dropClaim(result.target);
            logger.warn(
              'PlaybackSessionService',
              `ClamAV scan of source ${failedId} failed: ${error.message}`
            );
            if (!avoidSourceIds.includes(failedId)) avoidSourceIds.push(failedId);
            if (++failures >= 3) throw new PlaybackUnavailableError('not_found');
            result = await prepare(hevc);
            if (result.exhausted) throw new PlaybackUnavailableError('exhausted');
            if (result.noRoom) throw new PlaybackUnavailableError('insufficient_storage');
            continue;
          }
          if (error instanceof WatchOnceTimeoutError) {
            // A download timeout only means the swarm is slow: the file may be fine and another
            // profile may be watching it, so keep it and skip the source instead of deleting it.
            const timedOutId = result.source?.id;
            if (timedOutId === undefined || !result.target)
              throw new PlaybackUnavailableError('not_found');
            await dropClaim(result.target);
            logger.warn(
              'PlaybackSessionService',
              `Download of source ${timedOutId} timed out; skipping it`
            );
            if (!avoidSourceIds.includes(timedOutId)) avoidSourceIds.push(timedOutId);
            if (++failures >= 3) throw new PlaybackUnavailableError('not_found');
            result = await prepare(hevc);
            if (result.exhausted) throw new PlaybackUnavailableError('exhausted');
            if (result.noRoom) throw new PlaybackUnavailableError('insufficient_storage');
            continue;
          }
          // Infrastructure failures are not rejections: they must not delete an in-flight file.
          if (!(error instanceof WatchOnceRejectedError)) {
            // Any other error (e.g. media-load unreachable during the isFileComplete poll) must
            // drop the claim we took, or the non-expiring `watched` claim pins storage forever and
            // `inFlight` blocks the sweep until a restart.
            if (result.target && claimed) await dropClaim(result.target);
            throw error;
          }
          if (!result.source) throw new PlaybackUnavailableError('not_found');
          const rejectedId = result.source.id;
          // A season pack holds other episodes in the same storage: deleting it for this file
          // would take them too, so only this admission's claim goes and the source is skipped.
          const pack =
            result.target.matchKind === 'combined' ||
            (await watchOnce.hasSiblingVideoFiles(rejectedId).catch(() => true));
          if (pack) await dropClaim(result.target);
          else {
            const removal = await watchOnce.release(rejectedId).catch(() => null);
            // Kept (still streamed, its files could not be deleted, media-load unreachable): its
            // claim goes instead, so the rejected file is not held forever.
            if (removal?.status === 'removed' || removal?.status === 'not_found')
              watchOnce.claimSettled(result.target, watchOwner);
            else await dropClaim(result.target);
          }
          if (!avoidSourceIds.includes(rejectedId)) avoidSourceIds.push(rejectedId);
          if (++failures >= 3) throw new PlaybackUnavailableError('not_found');
          result = await prepare(hevc);
          if (result.exhausted) throw new PlaybackUnavailableError('exhausted');
          if (result.noRoom) throw new PlaybackUnavailableError('insufficient_storage');
        }
      }
    };
    // Provider skip times are resolved per selected source, once per create, beside everything
    // else: a delivery carries them when they are there by then, else they follow it.
    const skips = new Map<number, PendingSkip>();
    const skipOf = (source: ContentSource) => {
      let skip = skips.get(source.id);
      if (!skip) {
        const started: PendingSkip = { times: this.resolveExternalSkip(source) };
        void started.times.then(times => (started.known = times));
        skips.set(source.id, (skip = started));
      }
      return skip;
    };
    const withSkip = (
      source: ContentSource | null | undefined,
      prefs: AudioPlaybackPreferences & PlaybackPreferences
    ) => {
      const externalSkip = source ? skipOf(source).known : undefined;
      return externalSkip ? { ...prefs, externalSkip } : prefs;
    };
    let prepared: Awaited<ReturnType<typeof prepare>>;
    let storage: Awaited<ReturnType<MediaLoadClientService['getStorageState']>> | null | undefined;
    let streamingKey: string;
    let expiresAt: Date;
    let delivery: PlaybackDelivery | undefined;
    let pendingTarget: PlaybackTarget | undefined;
    let awaitingRemux = false;
    let searchBehind: ConversionReference | undefined;
    try {
      prepared = await prepare(allowHevc);
      options.onStage?.('prepare');
      if (prepared.exhausted) throw new PlaybackUnavailableError('exhausted');
      if (prepared.noRoom) throw new PlaybackUnavailableError('insufficient_storage');
      if (!prepared.source) return null;
      skipOf(prepared.source);
      prepared = await admit(prepared, allowHevc);
      options.onStage?.('admit');
      // Each viewer keeps what they started watching; another viewer's claim is independent.
      const ownerKey = watchOwner;
      if (prepared.target && (prepared.state === 'ready' || prepared.state === 'warming')) {
        await this.keepWatched(prepared.target, ownerKey, admission);
      }
      options.onStage?.('promote');
      for (let attempt = 0; !options.deferDownload && attempt < MAX_DELIVERY_ATTEMPTS; attempt++) {
        const { source, target } = prepared;
        if (!source) return null;
        // Without a resolved file the stream route resolves it later; deliver directly.
        if (!target) break;
        try {
          // Only a finished probe is consulted: an unknown file streams directly at once and
          // is probed in the background (see deliverWhenProbed).
          const known = await this.audioPlaybackService?.knownDelivery(
            target,
            withSkip(source, preferences)
          );
          if (known === null) pendingTarget = target;
          else delivery = known;
          break;
        } catch (error) {
          if (error instanceof AudioConversionRequiredError) {
            logger.warn('PlaybackSessionService', `Source ${source.id}: ${error.message}`);
            if (!error.temporary) unplayable.add(source.id);
            let all = false;
            // A source chosen for its audio language is only replaced by one likely to have it
            // (the search below): falling back to H.264 might pick any language.
            const chosenForLanguage = !!options.sourceId && !!preferences.audioLanguage;
            if (
              attempt === 0 &&
              !chosenForLanguage &&
              (source.videoCodec === VideoCodec.X265 || source.videoCodec === VideoCodec.X265_10BIT)
            ) {
              const fallback = await prepare(false);
              currentJourney()?.event('delivery', {
                status: fallback.source ? 'switched' : 'kept',
                reason: 'hevc_fallback',
                sourceId: fallback.source?.id ?? null,
                data: { from: source.id, error: error.message },
              });
              if (fallback.source) {
                allowHevc = false;
                prepared = await admit(fallback, false);
                if (prepared.target && prepared.state !== 'cold') {
                  await this.keepWatched(prepared.target, ownerKey, admission);
                }
                continue;
              }
            }
            // Not converted (disabled, no CPU to spare, a codec nothing converts): another source
            // that plays without converting video. A source the viewer chose stays theirs, unless
            // it was chosen for its audio language: then a source likely to have it plays instead.
            const alternative =
              attempt === 0 && (!options.sourceId || chosenForLanguage) && this.audioPlaybackService
                ? await this.conversionFreeCandidate(
                    playable,
                    { ...preferences, allowHevc },
                    [...avoidSourceIds, source.id],
                    'interactive',
                    {
                      source,
                      avoid: 'video',
                      decodesHevc,
                      target: prepared.target ?? undefined,
                      ...(chosenForLanguage ? { audioLanguage: preferences.audioLanguage } : {}),
                    },
                    // Otherwise any other source plays, below: no need to look for long
                    chosenForLanguage ? STAND_IN_SEARCH_MS : STARTING_STAND_IN_SEARCH_MS
                  )
                : null;
            if (alternative) await this.releaseWatched(source.id, ownerKey, { admission });
            const switched =
              alternative && (await prepare(allowHevc, alternative.avoided, alternative.sourceId));
            currentJourney()?.event('delivery', {
              status: switched?.source?.id === alternative?.sourceId ? 'switched' : 'kept',
              reason: 'conversion_unavailable',
              sourceId: switched?.source?.id ?? null,
              data: { from: source.id, found: alternative?.sourceId ?? null },
            });
            if (switched?.source && switched.source.id === alternative?.sourceId) {
              logger.info(
                'PlaybackSessionService',
                `Source ${source.id} cannot be converted now; playing source ${switched.source.id} instead`
              );
              prepared = await admit(switched, allowHevc);
              if (prepared.target && prepared.state !== 'cold')
                await this.keepWatched(prepared.target, ownerKey, admission);
              continue;
            }
            // Start as if the source weren't there: one that needs converting beats none. It
            // stays left out, or a stored copy would be picked again on every try.
            if (!options.sourceId && attempt < MAX_DELIVERY_ATTEMPTS - 1) {
              if (!avoidSourceIds.includes(source.id)) avoidSourceIds.push(source.id);
              const other = await prepare(allowHevc);
              if (other.source && other.source.id !== source.id) {
                currentJourney()?.event('delivery', {
                  status: 'switched',
                  reason: 'conversion_unavailable',
                  sourceId: other.source.id,
                  data: { from: source.id, error: error.message },
                });
                await this.releaseWatched(source.id, ownerKey, { admission });
                prepared = await admit(other, allowHevc);
                if (prepared.target && prepared.state !== 'cold')
                  await this.keepWatched(prepared.target, ownerKey, admission);
                continue;
              }
              all =
                !other.source &&
                !other.exhausted &&
                !other.noRoom &&
                !acceptSource &&
                avoidSourceIds.every(
                  id => unplayable.has(id) || !!options.avoidSourceIds?.includes(id)
                );
            }
            throw new UnplayableSourcesError(error.message, { ids: [...unplayable], all });
          }
          logger.warn(
            'PlaybackSessionService',
            'Audio inspection failed; using direct delivery',
            error
          );
          break;
        }
      }
      // A TV plays a file's remux natively instead of converted audio, once it is ready. Where the
      // viewer resumes depends on the file played, so it is worked out for the delivery at hand.
      const startOf = (current: PlaybackDelivery) =>
        (resumeFraction ?? 0) * (current.durationSeconds ?? 0);
      if (remuxReplaces(delivery) && preferences.playsRemux && prepared.target) {
        const existing = await this.remux?.existing(prepared.target);
        if (existing && remuxFits(existing, preferences, startOf(delivery)))
          delivery = remuxDelivery(
            delivery,
            existing.plan,
            existing.probe,
            preferences.supportedAudioCodecs
          );
      }
      // A source the viewer chose plays as chosen, converted when it needs it. Otherwise a source
      // that needs no conversion is preferred: of audio when the client asks, of video when
      // conversion is automatic.
      const avoid = this.avoidedConversion(delivery, preferences);
      // The prefetch already looked for a source that plays as it is and kept this one, for a
      // client that plays what this one does (another client still opens on its download).
      const settledAhead =
        !!prefetchedEntry?.settledFor &&
        prepared.source?.id === prefetched &&
        samePreferences(prefetchedEntry.settledFor, { ...preferences, allowHevc, decodesHevc });
      if (
        avoid &&
        !settledAhead &&
        !options.sourceId &&
        prepared.source &&
        this.audioPlaybackService &&
        !(await this.hasUsableRemux(prepared.target, delivery, preferences))
      ) {
        const converting = prepared.source.id;
        const reference: ConversionReference = {
          source: prepared.source,
          avoid,
          decodesHevc,
          target: prepared.target ?? undefined,
        };
        const found =
          this.foundBehind(
            userId,
            playable,
            converting,
            { ...preferences, allowHevc, decodesHevc },
            avoidSourceIds
          ) ??
          (await this.conversionFreeSearch(
            playable,
            { ...preferences, allowHevc },
            [...avoidSourceIds, converting],
            'interactive',
            reference,
            STARTING_STAND_IN_SEARCH_MS
          ));
        const alternative = found && 'sourceId' in found ? found : null;
        if (found && !alternative) searchBehind = reference;
        // Candidate lookup does not warm the file. Release our old claim before the replacement
        // asks for space, so its admission can reclaim the abandoned source.
        const released =
          alternative && (await this.releaseWatched(converting, ownerKey, { admission }));
        const switched =
          alternative && (await prepare(allowHevc, alternative.avoided, alternative.sourceId));
        currentJourney()?.event('delivery', {
          status:
            switched && switched.source?.id === alternative.sourceId && switched.target
              ? 'switched'
              : 'kept',
          reason: avoid === 'video' ? 'avoid_video_conversion' : 'avoid_audio_conversion',
          sourceId: switched ? (switched.source?.id ?? null) : converting,
          data: { from: converting, found: alternative ? alternative.sourceId : null },
        });
        if (switched && switched.source?.id === alternative.sourceId && switched.target) {
          prepared = await admit(switched, allowHevc);
          logger.info(
            'PlaybackSessionService',
            `Source ${converting} needs ${avoid === 'video' ? 'video' : 'audio'} conversion; playing source ${alternative.sourceId} instead`
          );
          const target = prepared.target!;
          if (prepared.state === 'ready' || prepared.state === 'warming')
            await this.keepWatched(target, ownerKey, admission);
          const known = await this.audioPlaybackService
            .knownDelivery(target, withSkip(prepared.source, preferences))
            .catch(() => null);
          delivery = known ?? undefined;
          pendingTarget = known ? undefined : target;
        } else if (
          released &&
          prepared.target &&
          (prepared.state === 'ready' || prepared.state === 'warming')
        ) {
          await this.keepWatched(prepared.target, ownerKey, admission);
        }
      }
      if (remuxReplaces(delivery) && preferences.playsRemux && prepared.target) {
        const requested = await this.remux?.request(prepared.target, 'watching');
        if (requested && remuxFits(requested, preferences, startOf(delivery)))
          delivery = remuxDelivery(
            delivery,
            requested.plan,
            requested.probe,
            preferences.supportedAudioCodecs
          );
        else awaitingRemux = !!requested && remuxFits(requested, preferences);
      }
      if (!prepared.source) return null;
      options.onStage?.('delivery');
      // Download state is informational here: an unreachable engine reports nothing stored.
      const storageState = this.storage?.getStorageState(prepared.source.id).catch(() => null);

      const key = options.prebufferKey;
      const buffer = key && this.prebufferTarget(key);
      if (
        key &&
        buffer &&
        !buffer.activating &&
        !options.deferDownload &&
        !user?.watchOnce &&
        delivery?.mode === 'direct' &&
        buffer.userId === userId &&
        buffer.sessionId === options.sessionId &&
        buffer.playableKey === this.playableKey(playable) &&
        buffer.sourceId === prepared.source.id &&
        buffer.filePath === prepared.target?.filePath &&
        buffer.resumeFraction === resumeFraction &&
        samePreferences(buffer.preferences, preferences)
      ) {
        streamingKey = key;
        // Keep serving speculative range requests until the durable grant is visible.
        buffer.activating = true;
      } else streamingKey = randomBytes(32).toString('base64url');
      expiresAt = new Date(Date.now() + this.ttlMs);
      const keyHash = this.hash(streamingKey);
      try {
        await this.grants.create({
          keyHash,
          userId,
          sourceId: prepared.source.id,
          playableKind: playable.kind,
          playableKey: this.playableKey(playable),
          expiresAt,
          watchOnce: verifiedTarget !== undefined && verifiedTarget === prepared.target,
          matchKind: prepared.target?.matchKind ?? 'single',
        });
      } finally {
        if (key === streamingKey) this.buffers.delete(keyHash);
      }
      options.onStage?.('grant');
      storage = await storageState;
      // Access ended while the session was prepared, maybe before its grant could be expired too
      if (access.aborted) {
        try {
          await this.grants.expire(keyHash);
        } finally {
          await this.releaseWatched(prepared.source.id, watchOwner, { admission });
        }
        throw new AuthError();
      }
      options.onStage?.('storage');
    } catch (error) {
      // The admitted source never got its grant: its non-expiring watched claim would pin it.
      if (verifiedTarget) {
        const claimed = verifiedTarget;
        verifiedTarget = undefined;
        await dropClaim(claimed);
      }
      upgrade?.stop();
      throw error;
    }
    if (verifiedTarget) watchOnce?.claimSettled(verifiedTarget, watchOwner);

    const playbackId = randomBytes(16).toString('hex');
    const journey = currentJourney();
    this.rememberSession(playbackId, {
      keyHash: this.hash(streamingKey),
      showSourceStats: options.showSourceStats,
      ...(options.dualSourceOffer &&
      !options.sourceId &&
      prepared.target &&
      (prepared.target.matchKind === 'movie' || prepared.target.matchKind === 'single')
        ? {
            betterVideo: {
              target: prepared.target,
              preferences: { ...preferences, allowHevc },
              avoidSourceIds: options.avoidSourceIds ?? [],
              searches: 0,
              ...(upgrade ? { upgrade } : {}),
              notBefore: 0,
            },
          }
        : {}),
      ...(options.dualSourceOffer &&
      prepared.target &&
      (prepared.target.matchKind === 'movie' || prepared.target.matchKind === 'single')
        ? {
            playing: {
              target: prepared.target,
              preferences: { ...preferences, allowHevc },
              avoidSourceIds: options.avoidSourceIds ?? [],
            },
          }
        : {}),
      ...(journey ? { journey } : {}),
      ...(upgrade ? { stopUpgrade: upgrade.stop } : {}),
      sourceId: prepared.source.id,
      userId,
      sessionId: options.sessionId,
      expiresAt: expiresAt.getTime(),
      createdAt: Date.now(),
      playable,
      preferences: { ...preferences, allowHevc, decodesHevc },
      ...(options.avoidSourceIds?.length ? { avoided: options.avoidSourceIds } : {}),
      filePath: prepared.target?.filePath,
      ...(options.sourceId ? { chosenSource: true } : {}),
      ...(options.deferDownload ? { deferred: true } : {}),
      durationSeconds: delivery?.durationSeconds,
      ...(delivery ? { delivery } : {}),
      samples: [],
      ...(awaitingRemux ? { awaitingRemux } : {}),
    });
    // The remux may have progressed while the session was set up, with no event left to hear.
    if (awaitingRemux) void this.recheckRemux(playbackId);
    if (options.deferDownload)
      void this.huntAudioAhead(playable, prepared.target ?? null, {
        ...preferences,
        allowHevc,
        decodesHevc,
      });
    else if (delivery && !pendingTarget) {
      this.huntAudio(playbackId, delivery);
      this.searchBetterVideo(playbackId, delivery);
    }
    if (pendingTarget) {
      const target = pendingTarget;
      this.deliverWhenProbed(target, withSkip(target.source, preferences), {
        userId,
        sessionId: options.sessionId,
        playbackId,
        streamingKey,
      });
    }
    if (!options.deferDownload && prepared.target) {
      void skipOf(prepared.source).times.then(times => {
        if (times) this.noteSkipTimes(playbackId, times);
      });
    }
    if (searchBehind) void this.standInBehind(playbackId, searchBehind);

    return {
      playbackId,
      streamingKey,
      streamUrl: this.streamUrl(streamingKey, delivery),
      delivery,
      ...(pendingTarget ? { deliveryPending: true } : {}),
      episodeMatchKind:
        prepared.target && prepared.target.matchKind !== 'movie'
          ? prepared.target.matchKind
          : undefined,
      ...(lastAttempt?.sourceId === prepared.source.id
        ? { sourceAttempt: { position: lastAttempt.position, total: lastAttempt.total } }
        : {}),
      source: {
        id: prepared.source.id,
        quality: prepared.source.quality,
        size: prepared.source.size,
        videoCodec: prepared.source.videoCodec,
        broadcasters: prepared.source.broadcasters ?? null,
        watchers: prepared.source.watchers ?? null,
      },
      preparation: {
        state:
          prepared.state === 'ready' ? 'warm' : prepared.state === 'warming' ? 'warming' : 'cold',
        ...(prepared.localStart ? { localStart: prepared.localStart } : {}),
        verifiedBytes: storage?.verifiedBytes ?? 0,
        allocatedBytes: storage?.allocatedBytes ?? 0,
      },
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * The viewer heard the combined track from `fromSourceId` in `language` out of sync, in their
   * playback `playbackId`. False when the playback isn't theirs or no such map plays.
   */
  async reportOutOfSync(
    userId: string,
    playbackId: string,
    fromSourceId: number,
    language: string
  ): Promise<boolean> {
    const live = this.liveSessions.get(playbackId);
    if (!live || live.userId !== userId || !live.filePath || !this.syncReports) return false;
    const outcome = await this.syncReports.report(
      {
        sourceId: live.sourceId,
        filePath: live.filePath,
        matchKind: live.playable.kind === 'movie' ? 'movie' : 'single',
      },
      fromSourceId,
      language
    );
    return outcome !== null;
  }

  /**
   * The viewer wants a better picture looked for: once they watch, search in the background, and
   * switch them once one plays in their language. Once per session, unless the viewer moved away
   * (or their player did not take the switch): then again as they watch on, a few times.
   */
  private searchBetterVideo(playbackId: string, delivery: PlaybackDelivery): void {
    const live = this.liveSessions.get(playbackId);
    if (live) live.upgradeDelivery = delivery;
    const wanted = live?.betterVideo;
    if (!this.betterVideo || !live || !wanted || live.retiring) return;
    if (!live.playhead?.advancing || Date.now() < wanted.notBefore) return;
    // Asked again with every progress report: the race knows which source arrives fast
    if (wanted.upgrade && !wanted.upgrade.over) return;
    live.betterVideo = undefined;
    const language = this.playingLanguage(live, wanted.target);
    if (!language) return;
    const again = () => {
      if (wanted.searches + 1 < MAX_BETTER_VIDEO_SEARCHES)
        live.betterVideo = {
          ...wanted,
          searches: wanted.searches + 1,
          notBefore: Date.now() + BETTER_VIDEO_RETRY_MS,
        };
    };
    void this.switchToBetterVideo(
      playbackId,
      live,
      wanted,
      language,
      wanted.upgrade?.sourceId ? { firstSourceId: wanted.upgrade.sourceId } : {},
      again
    );
  }

  /**
   * The language the session's audio plays in, when a copy in it could take over: null for a
   * synced track, or an untagged one its release doesn't tell.
   */
  private playingLanguage(live: LiveSession, target: PlaybackTarget): string | null {
    const delivery = live.upgradeDelivery;
    const playing = delivery?.audioTracks?.find(
      track => track.index === delivery.defaultAudioTrackIndex
    );
    if (!playing || playing.synced) return null;
    if (streamLanguageCode(playing.language ?? undefined) !== 'und') return playing.language!;
    // An untagged track can only be told by its release, and only when it is the file's one track
    const alone = delivery!.audioTracks!.filter(track => !track.synced).length === 1;
    return alone ? expectedAudioLanguage(target.source, live.preferences.audioLanguage) : null;
  }

  /** Whether the viewer still watches the session, in `language`. */
  private isWatching(playbackId: string, live: LiveSession, language: string): boolean {
    return (
      this.liveSessions.get(playbackId) === live &&
      !live.retiring &&
      !!live.playhead &&
      Date.now() - live.playhead.at <=
        (live.playhead.playing ? PLAYING_REPORT_MS : PAUSED_REPORT_MS) &&
      (!live.playhead.language ||
        streamLanguageCode(live.playhead.language) === streamLanguageCode(language))
    );
  }

  /** One search for another source to play instead of the session's, as `options` narrow it. */
  private async findSource(
    playbackId: string,
    live: LiveSession,
    playing: NonNullable<LiveSession['playing']>,
    language: string,
    options: Partial<
      Pick<BetterVideoRequest, 'firstSourceId' | 'recoveredSourceId' | 'standby'>
    > = {}
  ): Promise<BetterVideoFind | null> {
    if (!this.betterVideo) return null;
    const { source, filePath } = playing.target;
    const current = () => this.isWatching(playbackId, live, language);
    const purpose = options.standby
      ? ':standby'
      : options.recoveredSourceId
        ? `:recovered-${options.recoveredSourceId}`
        : '';
    live.searching = (live.searching ?? 0) + 1;
    try {
      return await this.betterVideo.search({
        key: `${playbackId}:${source.id}:${filePath}:${streamLanguageCode(language)}${purpose}`,
        viewer: live.userId,
        playable: live.playable,
        b: playing.target,
        language,
        preferences: live.preferences,
        avoidSourceIds: playing.avoidSourceIds,
        ...options,
        position: async () => (current() ? this.playheadOf(live) : Number.NaN),
        wanted: current,
      });
    } finally {
      live.searching--;
    }
  }

  /** Look for a better picture and move the viewer to it; `again` when they were elsewhere. */
  private async switchToBetterVideo(
    playbackId: string,
    live: LiveSession,
    playing: NonNullable<LiveSession['playing']>,
    language: string,
    options: Pick<BetterVideoRequest, 'firstSourceId' | 'recoveredSourceId'>,
    again: () => void = () => {}
  ): Promise<void> {
    const found = await this.findSource(playbackId, live, playing, language, options);
    if (!found) {
      if (!this.isWatching(playbackId, live, language)) again();
      return;
    }
    const inside = () => {
      if (!this.isWatching(playbackId, live, language) || !live.playhead?.playing) return false;
      const at = this.playheadOf(live) * live.playhead.durationSeconds;
      return at >= found.window.startSeconds - 1 && at <= found.window.endSeconds - AHEAD_SECONDS;
    };
    if (!inside()) return again();
    const offer = found.native
      ? await this.nativeOffer(found.target, language, playing.preferences)
      : await this.dualSourceOffer(playing.target, language, playing.preferences, found.target);
    if (!offer) return;
    again();
    if (!inside()) return;
    this.offerSource(playbackId, live, {
      ...offer,
      window: found.window,
      ...(found.pieces ? { timeline: found.pieces } : {}),
    });
  }

  private offerSource(playbackId: string, live: LiveSession, offer: DualSourceOffer): void {
    for (const listener of this.deliveryListeners)
      listener({
        userId: live.userId,
        ...(live.sessionId ? { sessionId: live.sessionId } : {}),
        playbackId,
        update: { type: 'better-video', offer },
      });
  }

  /** A source the viewer was moved off downloads well again: check it, and move them back. */
  private searchRecovered(viewer: string, target: PlaybackTarget): void {
    this.sourceHealth?.forgive?.(target.source.id);
    for (const [playbackId, live] of this.liveSessions) {
      if (this.watchOwnerKey(live.userId, live.playable) !== viewer || !live.playing) continue;
      if (live.sourceId === target.source.id) continue;
      const language = this.playingLanguage(live, live.playing.target);
      if (!language || !this.isWatching(playbackId, live, language)) continue;
      void this.switchToBetterVideo(playbackId, live, live.playing, language, {
        recoveredSourceId: target.source.id,
      });
      return;
    }
  }

  /** Where the viewer is by now (0–1): their last report, moved on while they play. */
  private playheadOf(live: LiveSession): number {
    const { playing, fraction, positionSeconds, durationSeconds, at } = live.playhead!;
    if (!playing) return fraction;
    const lead = Math.min((Date.now() - at) / 1000, MAX_PLAYHEAD_LEAD_SECONDS);
    return Math.min(1, (positionSeconds + lead) / durationSeconds);
  }

  /**
   * A better picture that has this session's audio language itself: its own track in that
   * language, as this client's delivery of the file lists it, or its only one, untagged, when its
   * release is in that language (as the search takes it). Never throws.
   */
  private async nativeOffer(
    target: PlaybackTarget,
    language: string,
    preferences: AudioPlaybackPreferences
  ): Promise<DualSourceOffer | null> {
    try {
      const code = streamLanguageCode(language);
      const delivery = await this.audioPlaybackService?.knownDelivery(target, preferences);
      const own = (delivery?.audioTracks ?? []).filter(track => !track.synced);
      const expected = own.length === 1 ? expectedAudioLanguage(target.source) : null;
      const tracks = own.filter(track => {
        const tagged = streamLanguageCode(track.language ?? undefined);
        return (tagged === 'und' ? expected : tagged) === code;
      });
      const track = tracks.find(item => item.isDefault) ?? tracks[0];
      if (!track) return null;
      const probe = (await this.audioPlaybackService?.knownProbe(target)) ?? null;
      const quality = qualityLabel(probe, target.source);
      return {
        sourceId: target.source.id,
        filePath: target.filePath,
        audioTrackIndex: track.index,
        ownAudio: true,
        video: { quality, language: code },
        audio: { quality, language: code },
      };
    } catch (error) {
      logger.debug('PlaybackSessionService', 'No better-video offer', error);
      return null;
    }
  }

  /**
   * `a`, the better picture the search checked, playing this session's audio language synced:
   * only from a map from `a` itself (never another file's, which no one checked for this viewer),
   * and only when this client's delivery of `a` lists the synced track where the offer says.
   * Never throws.
   */
  private async dualSourceOffer(
    target: PlaybackTarget,
    language: string,
    preferences: AudioPlaybackPreferences,
    a: PlaybackTarget
  ): Promise<DualSourceOffer | null> {
    try {
      const offer = await this.dualSource?.offerFor(target, language, {
        sourceId: a.source.id,
        filePath: a.filePath,
      });
      if (!offer) return null;
      const better = await this.audioPlaybackService?.knownDelivery(
        {
          source: { id: offer.sourceId } as ContentSource,
          filePath: offer.filePath,
          matchKind: target.matchKind,
        },
        preferences
      );
      const track = better?.audioTracks?.find(item => item.index === offer.audioTrackIndex);
      return track?.synced ? offer : null;
    } catch (error) {
      logger.debug('PlaybackSessionService', 'No dual-source offer', error);
      return null;
    }
  }

  private rememberSession(playbackId: string, session: LiveSession): void {
    const now = Date.now();
    for (const [id, live] of this.liveSessions) if (live.expiresAt <= now) this.forget(id, live);
    this.liveSessions.set(playbackId, session);
    if (this.downloads && !this.healthTimer) {
      this.healthTimer = setInterval(() => {
        void this.checkHealth().catch(error =>
          logger.warn('PlaybackSessionService', 'Playback health check failed', error)
        );
      }, HEALTH_SAMPLE_MS);
      this.healthTimer.unref?.();
    }
  }

  private forget(playbackId: string, live: LiveSession): void {
    this.liveSessions.delete(playbackId);
    live.stopUpgrade?.();
    this.releaseHedge(live);
    this.releaseStandby(live);
    this.endJourneySession(playbackId, live, 'expired');
  }

  /** Summarise a session's time on its source in its journey, which it no longer keeps open. */
  private endJourneySession(playbackId: string, live: LiveSession, reason: string): void {
    const journey = live.journey;
    if (!journey) return;
    live.journey = undefined;
    const observed = live.observed;
    journey.event('playback', {
      status: 'ended',
      reason,
      sourceId: live.sourceId,
      data: {
        durationMs: Date.now() - live.createdAt,
        proven: !!observed?.proven,
        ...(observed
          ? {
              samples: observed.samples,
              averageSpeed: observed.samples ? Math.round(observed.speedSum / observed.samples) : 0,
              maxPeers: observed.maxPeers,
              weakVerdicts: observed.weakVerdicts,
              ...(observed.reliableSamples
                ? {
                    averageSpeedWithoutFastestPeer: Math.round(
                      observed.reliableSpeedSum! / observed.reliableSamples
                    ),
                  }
                : {}),
              ...(live.lowestBufferSeconds !== undefined
                ? { lowestBufferSeconds: Math.round(live.lowestBufferSeconds) }
                : {}),
            }
          : {}),
      },
    });
    journey.sessionEnded(playbackId);
  }

  /**
   * Judge each watched source from what its viewers experience. A weak source gets a backup
   * warming in parallel; a failed one is reported, which moves its viewers to another source.
   */
  async checkHealth(now = Date.now()): Promise<void> {
    const downloads = this.downloads;
    if (!downloads || this.checkingHealth) return;
    this.checkingHealth = true;
    try {
      // Viewers of one file share its observations: ask media-load once per file each cycle. An
      // unresolved file path is its own lookup, never merged with a resolved file of the source.
      const files = new Map<string, { sourceId: number; filePath?: string; viewers: string[] }>();
      for (const [playbackId, live] of [...this.liveSessions]) {
        if (live.expiresAt <= now) {
          this.forget(playbackId, live);
          continue;
        }
        const key =
          live.filePath === undefined ? `${live.sourceId}` : `${live.sourceId}/${live.filePath}`;
        const file = files.get(key);
        if (file) file.viewers.push(playbackId);
        else
          files.set(key, {
            sourceId: live.sourceId,
            filePath: live.filePath,
            viewers: [playbackId],
          });
      }
      await forEachConcurrently([...files.values()], HEALTH_LOOKUP_CONCURRENCY, async file => {
        const includeTransfer = file.viewers.some(id => this.liveSessions.get(id)?.showSourceStats);
        const health = await downloads
          .getPlaybackHealth(file.sourceId, file.filePath, includeTransfer)
          .catch(error => {
            logger.debug(
              'PlaybackSessionService',
              `Could not sample source ${file.sourceId}`,
              error
            );
            return null;
          });
        // The lookup took time: a session that expired meanwhile is not judged.
        const answeredAt = Math.max(now, Date.now());
        for (const playbackId of file.viewers) {
          // Looked up while sessions changed: a session failed over, replaced or forgotten
          // meanwhile (or by a verdict just applied to another viewer) is no longer judged.
          const live = this.liveSessions.get(playbackId);
          if (
            !live ||
            live.expiresAt <= answeredAt ||
            live.sourceId !== file.sourceId ||
            live.filePath !== file.filePath
          )
            continue;
          try {
            if (live.showSourceStats) live.transfer = health?.transfer;
            if (health && !health.local) this.assessHealth(playbackId, live, health, now);
          } catch (error) {
            logger.warn('PlaybackSessionService', `Could not judge ${playbackId}`, error);
          }
        }
      });
      await this.recovery?.check((viewer, sourceId) => this.positionOf(viewer, sourceId), now);
    } finally {
      this.checkingHealth = false;
      if (!this.liveSessions.size && !this.recovery?.size && this.healthTimer) {
        clearInterval(this.healthTimer);
        this.healthTimer = undefined;
      }
    }
  }

  /** Judge one viewer's session from its file's health; startup, history and hedging stay its own. */
  private assessHealth(
    playbackId: string,
    live: LiveSession,
    health: PlaybackHealth,
    now: number
  ): void {
    if (health.networkProtected === false) {
      // Every source starves while the engine is fenced off: judge none, start over after.
      live.networkDown = true;
      live.samples = [];
      live.watchedSince = undefined;
      live.healthySince = undefined;
      live.provenSince = undefined;
      return;
    }
    if (live.networkDown) {
      live.networkDown = false;
      live.networkRestoredAt = now;
    }
    const startup = health.lastDeliveryAt === null || health.lastDeliveryAt < live.createdAt;
    // Before the stream opens, only a missing file list can be what the viewer waits on, and
    // only when the viewer pressed play: a deferred session downloads nothing until then.
    const watched =
      health.streaming ||
      (!live.deferred &&
        startup &&
        !health.hasMetadata &&
        now - live.createdAt < STARTUP_WINDOW_MS);
    if (!watched) {
      live.provenSince = undefined;
      return;
    }
    live.watchedSince ??= now;
    if (live.journey) {
      const observed = (live.observed ??= {
        samples: 0,
        speedSum: 0,
        maxPeers: 0,
        weakVerdicts: 0,
        streamSeen: false,
      });
      observed.samples++;
      observed.speedSum += health.downloadSpeed;
      observed.maxPeers = Math.max(observed.maxPeers, health.peers);
      if (health.fastestPeerSpeed !== undefined && health.downloadSpeed > 0) {
        observed.reliableSpeedSum =
          (observed.reliableSpeedSum ?? 0) +
          Math.max(0, health.downloadSpeed - health.fastestPeerSpeed);
        observed.reliableSamples = (observed.reliableSamples ?? 0) + 1;
      }
    }
    live.samples.push({ at: now, peers: health.peers, downloadSpeed: health.downloadSpeed });
    if (health.readFraction !== null) live.readFraction = health.readFraction;
    if (live.samples.length > SAMPLE_HISTORY) live.samples.shift();
    const blockedSince =
      health.blockedSince === null
        ? null
        : Math.max(health.blockedSince, live.networkRestoredAt ?? 0);
    const starvedSince = startup ? live.watchedSince : blockedSince;
    if (!startup) live.started = true;
    if (starvedSince === null) {
      live.healthySince ??= now;
      this.trackProvenPlay(live, health.lastDeliveryAt, now);
      const runningOut = this.assessSupply(playbackId, live, health, now);
      if (!runningOut && live.hedge && now - live.healthySince >= HEDGE_RELEASE_MS)
        this.releaseHedge(live);
      return;
    }
    live.healthySince = undefined;
    live.provenSince = undefined;
    const verdict = assessSwarm({
      samples: live.samples,
      starvedForMs: now - starvedSince,
      requiredBytesPerSecond: this.requiredRate(live, health.fileLength),
      hedging: Boolean(live.hedge),
    });
    if (verdict !== 'healthy' && live.observed) live.observed.weakVerdicts++;
    if (verdict === 'failed' || (verdict === 'weak' && !live.hedge))
      live.journey?.event(verdict === 'failed' ? 'failover' : 'hedge', {
        status: verdict,
        reason: startup ? 'startup_starved' : 'stalled',
        sourceId: live.sourceId,
        data: {
          starvedForMs: now - starvedSince,
          peers: health.peers,
          downloadSpeed: health.downloadSpeed,
          requiredBytesPerSecond: Math.round(this.requiredRate(live, health.fileLength)),
          hasMetadata: health.hasMetadata,
        },
      });
    if (verdict !== 'healthy' && !startup) this.offerStandby(playbackId, live, now);
    if (verdict === 'weak' && !live.hedge) {
      this.startHedge(playbackId, live, health.readFraction);
      if (startup && !live.chosenSource) void this.directInstead(playbackId, live);
    } else if (verdict === 'failed' && this.sourceHealth) {
      // A failure is announced once while remembered: a session started on the source again (the
      // viewer chose it) would starve on, so it is moved here instead.
      const announced = this.sourceHealth.hasFailed(live.sourceId);
      this.sourceHealth.markFailed(live.sourceId);
      if (announced) this.failOver(live.sourceId);
    }
  }

  /**
   * Foresee a stall while playback is still fine: how long the stored video lasts at the speed the
   * source downloads now. Well before it runs out another source gets ready; shortly before, the
   * viewer moves to it. True while the source is running out, so its backup is kept.
   */
  private assessSupply(
    playbackId: string,
    live: LiveSession,
    health: PlaybackHealth,
    now: number
  ): boolean {
    const { playhead } = live;
    // Whether its backup is ready is being checked
    if (live.leaving) return true;
    // Nobody is moved on a guess: a paused viewer, or one not heard of, uses up nothing
    if (!playhead?.playing || now - playhead.at > PLAYING_REPORT_MS || live.retiring) {
      live.supply = undefined;
      return false;
    }
    const fraction = this.playheadOf(live);
    const reader = viewerReader(health.readers ?? [], fraction);
    if (!reader) return false;
    const { durationSeconds } = playhead;
    let supply = live.supply;
    if (!supply || Math.abs(fraction - supply.fraction) * durationSeconds > SEEK_SECONDS)
      supply = live.supply = { fraction, speeds: [], comfortable: false };
    supply.fraction = fraction;
    // With nothing to fetch, or held back, its speed is no measure of it
    if (!reader.fetching || health.paused) supply.speeds = [];
    else supply.speeds = [...supply.speeds, health.downloadSpeed].slice(-SAMPLE_HISTORY);
    const { speeds } = supply;
    const required = this.requiredRate(live, health.fileLength);
    const downloadSpeed = speeds.length
      ? speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length
      : 0;
    const { bufferedSeconds, starvesInSeconds } = supplyOutlook({
      reader,
      downloadSpeed,
      requiredBytesPerSecond: required,
      // A direct file is read as it plays, give or take its bitrate; a converter runs ahead
      ...(live.delivery && live.delivery.mode !== 'direct'
        ? { convertedSeconds: (reader.fraction - fraction) * durationSeconds }
        : {}),
    });
    supply.comfortable ||= bufferedSeconds >= COMFORTABLE_SECONDS || reader.toEnd;
    if (supply.comfortable)
      live.lowestBufferSeconds = Math.min(live.lowestBufferSeconds ?? Infinity, bufferedSeconds);
    const known = supply.comfortable && (speeds.length >= MIN_SUPPLY_SAMPLES || !reader.fetching);
    if (!known || starvesInSeconds > PREPARE_WITHIN_SECONDS) {
      supply.riskSince = undefined;
      if (known && !reader.toEnd) this.keepStandby(playbackId, live, now);
      return known && starvesInSeconds <= 2 * PREPARE_WITHIN_SECONDS;
    }
    supply.riskSince ??= now;
    if (now - supply.riskSince < RISK_CONFIRM_MS) return true;
    if (starvesInSeconds <= STANDBY_WITHIN_SECONDS) this.offerStandby(playbackId, live, now);
    const { standby } = live;
    if (standby && (!standby.offeredAt || now - standby.offeredAt < STANDBY_OFFER_MS)) {
      this.followWithStandby(live, now);
      return true;
    }
    if (!live.hedge) {
      logger.info(
        'PlaybackSessionService',
        `Source ${live.sourceId} runs out in ${Math.round(starvesInSeconds)} s (${Math.round(bufferedSeconds)} s stored, ${Math.round(downloadSpeed / 1024)} of ${Math.round(required / 1024)} KB/s from ${health.peers} peers)`
      );
      live.journey?.event('hedge', {
        status: 'weak',
        reason: 'running_out',
        sourceId: live.sourceId,
        data: {
          bufferedSeconds: Math.round(bufferedSeconds),
          starvesInSeconds: Math.round(starvesInSeconds),
          downloadSpeed: Math.round(downloadSpeed),
          requiredBytesPerSecond: Math.round(required),
          peers: health.peers,
          ...(health.fastestPeerSpeed !== undefined
            ? { fastestPeerSpeed: Math.round(health.fastestPeerSpeed) }
            : {}),
        },
      });
      this.startHedge(playbackId, live, fraction);
    } else if (starvesInSeconds <= LEAVE_WITHIN_SECONDS) void this.leaveEarly(playbackId, live);
    else this.followWithHedge(live, fraction, now);
    return true;
  }

  /** Where the viewer is by now, in seconds. */
  private secondsOf(live: LiveSession): number {
    return live.playhead ? this.playheadOf(live) * live.playhead.durationSeconds : 0;
  }

  /** Whether the viewer is no longer where something was checked for them. */
  private movedFrom(live: LiveSession, seconds: number): boolean {
    return Math.abs(this.secondsOf(live) - seconds) > CHECK_DRIFT_SECONDS;
  }

  /** Move the viewer to their backup while there is still video to play, if it is ready. */
  private async leaveEarly(playbackId: string, live: LiveSession): Promise<void> {
    const { hedge } = live;
    if (!hedge?.target || live.leaving || !live.playhead) return;
    const { source, filePath } = hedge.target;
    const from = this.secondsOf(live);
    live.leaving = true;
    try {
      const warmedFor = (hedge.fraction ?? 0) * live.playhead.durationSeconds;
      if (source.transport !== 'http' && Math.abs(from - warmedFor) > SEEK_SECONDS) {
        await this.warmHedge(live, hedge, hedge.target, this.playheadOf(live));
        hedge.warmedAt = Date.now();
      }
      const ready =
        // A direct link starts at once
        source.transport === 'http' ||
        (!!hedge.range &&
          !!(
            await this.downloads
              ?.getRangeProgress?.(
                source.id,
                filePath,
                hedge.range.firstPiece,
                hedge.range.lastPiece
              )
              .catch(() => null)
          )?.isComplete);
      if (!ready || this.liveSessions.get(playbackId) !== live || live.retiring) return;
      // Its next check judges a viewer who paused, or went elsewhere meanwhile, anew
      if (live.hedge !== hedge || !live.playhead.playing || this.movedFrom(live, from)) return;
      this.moveAway(playbackId, live, RUNNING_OUT, 'running_out');
    } catch (error) {
      logger.debug('PlaybackSessionService', 'Backup could not take over', error);
    } finally {
      live.leaving = false;
    }
  }

  /** Keep the backup's opening where the viewer will be when they need it. */
  private followWithHedge(live: LiveSession, readFraction: number, now: number): void {
    const { hedge } = live;
    if (!hedge?.target || !hedge.warmedAt || now - hedge.warmedAt < HEDGE_REWARM_MS) return;
    hedge.warmedAt = now;
    void this.warmHedge(live, hedge, hedge.target, readFraction).catch(error =>
      logger.debug('PlaybackSessionService', 'Backup could not follow its viewer', error)
    );
  }

  private async warmHedge(
    live: LiveSession,
    hedge: NonNullable<LiveSession['hedge']>,
    target: PlaybackTarget,
    readFraction: number
  ): Promise<void> {
    const downloads = this.downloads!;
    const range = await downloads.warmSource(
      target,
      downloads.getWarmupTargetBytes(),
      hedge.ownerKey,
      readFraction
    );
    hedge.sourceId = target.source.id;
    hedge.target = target;
    hedge.range = range;
    hedge.fraction = readFraction;
    // Released while it was starting: drop the claim it just made.
    if (live.hedge !== hedge) this.releaseClaim(hedge);
  }

  /** Where the viewer's playback of another source than `sourceId` is, in seconds. */
  private positionOf(viewer: string, sourceId: number): number | undefined {
    for (const live of this.liveSessions.values())
      if (
        live.playhead &&
        live.sourceId !== sourceId &&
        !live.retiring &&
        Date.now() - live.playhead.at <=
          (live.playhead.playing ? PLAYING_REPORT_MS : PAUSED_REPORT_MS) &&
        this.watchOwnerKey(live.userId, live.playable) === viewer
      )
        return this.playheadOf(live) * live.playhead.durationSeconds;
    return undefined;
  }

  /**
   * While a torrent plays well, have another as good ready to take over: looked for once nothing
   * better is, then kept a little ahead of the viewer. Its download waits for the playback's.
   */
  private keepStandby(playbackId: string, live: LiveSession, now: number): void {
    const { playing, standby } = live;
    if (standby) {
      if (!standby.offeredAt) this.followWithStandby(live, now, true);
      // The player stayed, and its source keeps up again: another may be looked for later
      else if (now - standby.offeredAt >= STANDBY_OFFER_MS) this.releaseStandby(live);
      return;
    }
    if (
      !playing ||
      !this.betterVideo ||
      !this.downloads?.getTimeCoverage ||
      playing.target.source.transport === 'http' ||
      live.betterVideo ||
      live.searching ||
      !live.playhead?.advancing ||
      now < (live.standbyNotBefore ?? 0) ||
      now - (live.healthySince ?? now) < STANDBY_AFTER_MS
    )
      return;
    const language = this.playingLanguage(live, playing.target);
    if (!language) return;
    live.standbyNotBefore = now + STANDBY_RETRY_MS;
    void this.findSource(playbackId, live, playing, language, { standby: true })
      .then(found => {
        if (!found || !this.isWatching(playbackId, live, language) || live.standby) return;
        live.standby = {
          target: found.target,
          language,
          ownerKey: `${UPGRADE_CLAIM_PREFIX}standby:${playbackId}`,
          warmedAt: 0,
          misses: 0,
        };
        live.journey?.event('hedge', {
          status: 'ready',
          reason: 'standby',
          sourceId: found.target.source.id,
        });
        this.followWithStandby(live, Date.now());
      })
      .catch(error => logger.warn('PlaybackSessionService', 'No standby could be found', error));
  }

  /** What the standby has stored from the viewer on; null when too little to take over. */
  private async standbyWindow(
    live: LiveSession,
    target: PlaybackTarget
  ): Promise<{ startSeconds: number; endSeconds: number } | null> {
    if (!live.playhead) return null;
    const seconds = this.secondsOf(live);
    const coverage = await this.downloads
      ?.getTimeCoverage?.(target.source.id, target.filePath, { seconds }, STANDBY_READY_SECONDS)
      .catch(() => null);
    if (!coverage) return null;
    const through = coverage.verifiedThroughSeconds ?? 0;
    if (!coverage.covered && through - seconds < STANDBY_READY_SECONDS) return null;
    return { startSeconds: seconds, endSeconds: through };
  }

  /** Claim the standby's next stretch; with `judge`, let go of one that can't keep it filled. */
  private followWithStandby(live: LiveSession, now: number, judge = false): void {
    const { standby, playhead, downloads } = { ...live, downloads: this.downloads };
    if (!standby || !playhead || !downloads || now - standby.warmedAt < STANDBY_REWARM_MS) return;
    const first = standby.warmedAt === 0;
    standby.warmedAt = now;
    const { source, filePath } = standby.target;
    void (async () => {
      if (judge && !first) {
        const enough = await this.standbyWindow(live, standby.target);
        standby.misses = enough ? 0 : standby.misses + 1;
        if (standby.misses >= STANDBY_MISSES) {
          logger.info(
            'PlaybackSessionService',
            `Source ${source.id} can't keep up as the standby of source ${live.sourceId}`
          );
          if (live.standby === standby) this.releaseStandby(live);
          return;
        }
      }
      const health = await downloads.getPlaybackHealth(source.id, filePath).catch(() => null);
      const rate =
        ((health?.fileLength ?? source.size) || DEFAULT_REQUIRED_BYTES_PER_SECOND * 7_200) /
        playhead.durationSeconds;
      await downloads.warmSource(
        standby.target,
        // The claim starts a little before the viewer, by this much at most
        Math.ceil(rate * STANDBY_SECONDS) + downloads.getWarmupTargetBytes(),
        standby.ownerKey,
        this.playheadOf(live)
      );
      if (live.standby !== standby) this.releaseStandbyClaim(standby);
    })().catch(error =>
      logger.debug('PlaybackSessionService', 'Standby could not follow its viewer', error)
    );
  }

  /** Move the viewer to their standby, once, if it has enough stored; else it is let go. */
  private offerStandby(playbackId: string, live: LiveSession, now: number): void {
    const { standby, playing } = live;
    if (!standby || !playing || standby.offeredAt) return;
    standby.offeredAt = now;
    const from = this.secondsOf(live);
    void (async () => {
      const window = await this.standbyWindow(live, standby.target);
      const offer =
        window && (await this.nativeOffer(standby.target, standby.language, playing.preferences));
      if (live.standby !== standby) return;
      if (this.movedFrom(live, from)) {
        // It was checked where they no longer are: fetched there first, then checked again
        standby.offeredAt = undefined;
        standby.warmedAt = 0;
        this.followWithStandby(live, Date.now());
        return;
      }
      if (!offer || !this.isWatching(playbackId, live, standby.language))
        return this.releaseStandby(live);
      logger.info(
        'PlaybackSessionService',
        `Source ${live.sourceId} runs out; moving to its standby ${offer.sourceId}`
      );
      live.journey?.event('failover', {
        status: 'standby',
        reason: 'running_out',
        sourceId: live.sourceId,
        data: { to: offer.sourceId },
      });
      this.offerSource(playbackId, live, { ...offer, window, standby: true });
    })().catch(error => {
      logger.warn('PlaybackSessionService', 'Standby could not take over', error);
      if (live.standby === standby) this.releaseStandby(live);
    });
  }

  private releaseStandby(live: LiveSession): void {
    const { standby } = live;
    live.standby = undefined;
    if (standby) this.releaseStandbyClaim(standby);
  }

  private releaseStandbyClaim(standby: NonNullable<LiveSession['standby']>): void {
    void this.downloads
      ?.releaseClaims(standby.target.source.id, standby.ownerKey, 'warmup')
      .catch(error => logger.warn('PlaybackSessionService', 'Failed to release standby', error));
  }

  /**
   * Measure the unstarved stretch in elapsed time, up to the latest delivery, so a stalled reader
   * adds nothing and sparse samples or bursty reads do not slow the proof down.
   */
  private trackProvenPlay(live: LiveSession, lastDeliveryAt: number | null, now: number): void {
    if (lastDeliveryAt === null || now - lastDeliveryAt > PROVEN_PLAY_DELIVERY_MS) {
      live.provenSince = undefined;
      return;
    }
    live.provenSince ??= now;
    if (!live.provenRecorded && lastDeliveryAt - live.provenSince >= PROVEN_PLAY_MS)
      this.recordProvenPlay(live, now);
  }

  /**
   * Remember that the source streamed well, as a ranking boost for later selections. Best effort:
   * a failed write is logged and never reaches playback.
   */
  private recordProvenPlay(live: LiveSession, now: number): void {
    live.provenRecorded = true;
    if (!this.playedSources) return;
    Promise.resolve()
      .then(() => this.playedSources!.recordPlayed(live.sourceId, now))
      .catch(error =>
        logger.warn(
          'PlaybackSessionService',
          `Could not record source ${live.sourceId} as played`,
          error
        )
      );
  }

  private requiredRate(live: LiveSession, fileLength: number | null): number {
    if (!fileLength) return DEFAULT_REQUIRED_BYTES_PER_SECOND;
    return fileLength / (live.durationSeconds ?? DEFAULT_DURATION_SECONDS[live.playable.kind]);
  }

  /**
   * Warm the next-best source where the viewer is reading (`readFraction` of the file, 0 before
   * the first seek or read past the header) so a fail-over starts on warm data.
   */
  private startHedge(playbackId: string, live: LiveSession, readFraction: number | null): void {
    const downloads = this.downloads;
    if (!downloads) return;
    const hedge: NonNullable<LiveSession['hedge']> = { ownerKey: `hedge:${playbackId}` };
    live.hedge = hedge;
    void withJourney(live.journey, () =>
      this.preparation.prepare(live.playable, {
        through: 'warm',
        resolveOnly: true,
        avoidSourceIds: [live.sourceId],
        preferences: live.preferences,
        workClass: 'background',
        ownerKey: hedge.ownerKey,
      })
    )
      .then(async prepared => {
        if (!prepared.target || live.hedge !== hedge) return;
        await this.warmHedge(live, hedge, prepared.target, readFraction ?? 0);
        hedge.warmedAt = Date.now();
        logger.info(
          'PlaybackSessionService',
          `Source ${live.sourceId} is weak; warming source ${hedge.sourceId} as a backup`
        );
      })
      .catch(error =>
        logger.warn('PlaybackSessionService', `Backup for ${playbackId} could not start`, error)
      );
  }

  /**
   * Look for a direct link while a torrent fails to start, and move the viewer to it if they are
   * still waiting: trying one dead swarm after another takes far longer. Once in a while per
   * source, should the new session end up on it again.
   */
  private async directInstead(playbackId: string, live: LiveSession): Promise<void> {
    const key = `${live.userId}:${live.sourceId}`;
    const now = Date.now();
    for (const [moved, { until }] of this.movedToDirect)
      if (until <= now) this.movedToDirect.delete(moved);
    if (this.movedToDirect.has(key)) return;
    // Its own: others prepare the title too, under a claim they share
    const ownerKey = `direct:${playbackId}`;
    try {
      const direct = await withJourney(live.journey, () =>
        this.preparation.prepare(live.playable, {
          through: 'warm',
          resolveOnly: true,
          selection: 'immediate',
          directOnly: true,
          playFirstLink: true,
          avoidSourceIds: [live.sourceId],
          preferences: live.preferences,
          workClass: 'interactive',
          ownerKey,
        })
      );
      if (!direct.target) return;
      if (
        this.liveSessions.get(playbackId) !== live ||
        live.retiring ||
        live.networkDown ||
        // A torrent that has just sped up still has a piece to finish; the link plays at once
        live.started
      ) {
        this.releaseClaim({ ownerKey, sourceId: direct.target.source.id });
        return;
      }
      // Kept as a backup's is: the new session most likely starts on it
      this.movedToDirect.set(key, {
        sourceId: direct.target.source.id,
        until: now + STAND_IN_RETRY_MS,
      });
      live.retiring = true;
      logger.info(
        'PlaybackSessionService',
        `Source ${live.sourceId} does not start; moving to direct source ${direct.target.source.id}`
      );
      live.journey?.event('recreate', { reason: 'direct_link', sourceId: live.sourceId });
      for (const listener of this.deliveryListeners)
        listener({
          userId: live.userId,
          ...(live.sessionId ? { sessionId: live.sessionId } : {}),
          playbackId,
          update: {
            type: 'recreate',
            reason: 'A direct link plays instead of a source that does not start.',
            sourceFailed: true,
          },
        });
    } catch (error) {
      logger.warn('PlaybackSessionService', `No direct link for ${playbackId}`, error);
    }
  }

  private releaseHedge(live: LiveSession): void {
    const hedge = live.hedge;
    live.hedge = undefined;
    if (hedge) this.releaseClaim(hedge);
  }

  private releaseClaim(hedge: NonNullable<LiveSession['hedge']>): void {
    if (hedge.sourceId === undefined) return;
    void this.downloads
      ?.releaseClaims(hedge.sourceId, hedge.ownerKey, 'warmup')
      .catch(error => logger.warn('PlaybackSessionService', 'Failed to release backup', error));
  }

  /** Whether one of the owner's live sessions plays the source. */
  private ownerPlays(sourceId: number, ownerKey: string): boolean {
    const now = Date.now();
    for (const live of this.liveSessions.values())
      if (
        live.expiresAt > now &&
        !live.retiring &&
        live.sourceId === sourceId &&
        this.watchOwnerKey(live.userId, live.playable) === ownerKey
      )
        return true;
    return false;
  }

  /** Keep the source a viewer is about to play for them. */
  private async keepWatched(
    target: PlaybackTarget,
    ownerKey: string,
    admission: symbol
  ): Promise<void> {
    if (!this.warmup) return;
    const sourceId = target.source.id;
    const key = `${sourceId}|${ownerKey}`;
    const entry = this.admitting.get(key) ?? { sourceId, admissions: new Set(), release: false };
    entry.admissions.add(admission);
    this.admitting.set(key, entry);
    await this.warmup.promote(target, ownerKey);
  }

  /** A session start is over, its session live or not: do the releases that waited for it. */
  private admissionOver(admission: symbol, ownerKey: string): void {
    for (const [key, entry] of this.admitting) {
      if (!entry.admissions.delete(admission)) continue;
      if (this.ownerPlays(entry.sourceId, ownerKey)) {
        entry.release = false;
        this.handingOver.delete(key);
      }
      if (entry.admissions.size) continue;
      this.admitting.delete(key);
      if (entry.release) void this.releaseWatched(entry.sourceId, ownerKey);
    }
  }

  /**
   * Stop keeping a source this viewer was promoted to and no longer plays, so it does not take
   * room from the source played instead. Kept while another of their sessions still plays it
   * (unless it `failed`, which moves them all), or is starting on it: `admission` is the caller's.
   */
  private async releaseWatched(
    sourceId: number,
    ownerKey: string,
    { admission, failed = false }: { admission?: symbol; failed?: boolean } = {}
  ): Promise<boolean> {
    if (!this.downloads) return false;
    if (!failed && this.ownerPlays(sourceId, ownerKey)) return false;
    const starting = this.admitting.get(`${sourceId}|${ownerKey}`);
    if (starting && [...starting.admissions].some(other => other !== admission)) {
      starting.release = true;
      return false;
    }
    // A watch-once admission between its claim and its grant; it drops the claim if it fails
    if (this.watchOnce?.ownerInFlight(sourceId, ownerKey)) return false;
    try {
      await this.downloads.releaseClaims(sourceId, ownerKey, 'watched');
      return true;
    } catch (error) {
      logger.warn('PlaybackSessionService', `Failed to release source ${sourceId}`, error);
      return false;
    }
  }

  /**
   * A failed source: move its viewers to a new session and source, and stop keeping it for them.
   * What it can still download may serve them later (see `SourceRecovery`).
   */
  private failOver(sourceId: number): void {
    const released = new Set<string>();
    for (const [playbackId, live] of this.liveSessions) {
      if (live.sourceId !== sourceId) continue;
      const ownerKey = this.watchOwnerKey(live.userId, live.playable);
      this.moveAway(
        playbackId,
        live,
        'The source stopped delivering data.',
        'source_failed',
        !released.has(ownerKey)
      );
      released.add(ownerKey);
    }
  }

  /** End a session on a source that lets its viewer down, and have their player start another. */
  private moveAway(
    playbackId: string,
    live: LiveSession,
    message: string,
    reason: 'running_out' | 'source_failed',
    release = true
  ): void {
    const { sourceId } = live;
    const now = Date.now();
    // The backup's claim is kept: the new session most likely starts on it.
    this.liveSessions.delete(playbackId);
    live.stopUpgrade?.();
    this.releaseStandby(live);
    // The session is gone before its viewer is told: its journey hears of the recreate here.
    const journey = live.journey;
    this.endJourneySession(playbackId, live, reason);
    const expired = live.expiresAt <= now;
    const ownerKey = this.watchOwnerKey(live.userId, live.playable);
    if (release) {
      const { playing, playhead } = live;
      const chance =
        this.recovery && playing && playhead && !expired
          ? this.recovery.begin(
              ownerKey,
              playing.target,
              this.playheadOf(live) * playhead.durationSeconds,
              playhead.durationSeconds
            )
          : null;
      const letGo = async () => {
        // Their other sessions on a failed source are being moved off it as well
        if (!chance)
          return this.releaseWatched(sourceId, ownerKey, { failed: reason === 'source_failed' });
        const key = `${sourceId}|${ownerKey}`;
        const handing = Symbol();
        this.handingOver.set(key, handing);
        await chance.catch(() => undefined);
        // Their next session may have played this source since: the claim is its own
        if (this.handingOver.get(key) !== handing) return;
        this.handingOver.delete(key);
        await this.releaseWatched(sourceId, ownerKey);
      };
      void letGo();
    }
    if (expired) return;
    logger.warn(
      'PlaybackSessionService',
      `Source ${sourceId} ${reason === 'running_out' ? 'runs out' : 'failed'}; recreating ${playbackId}`
    );
    journey?.event('recreate', { reason, sourceId });
    for (const listener of this.deliveryListeners)
      listener({
        userId: live.userId,
        sessionId: live.sessionId,
        playbackId,
        update: { type: 'recreate', reason: message, sourceFailed: true },
      });
  }

  /** Unexpired sessions: who watches which file of which source. */
  livePlaybacks(now = Date.now()): LivePlayback[] {
    const playbacks: LivePlayback[] = [];
    for (const [playbackId, live] of this.liveSessions)
      if (live.expiresAt > now)
        playbacks.push({
          playbackId,
          userId: live.userId,
          sessionId: live.sessionId,
          sourceId: live.sourceId,
          filePath: live.filePath,
          ...(live.transfer ? { transfer: live.transfer } : {}),
        });
    return playbacks;
  }

  /** Subscribe to the candidates tried while sessions are created; returns the unsubscribe. */
  onSourceAttempt(listener: (event: PlaybackSourceAttempt) => void): () => void {
    this.attemptListeners.add(listener);
    return () => this.attemptListeners.delete(listener);
  }

  /** Subscribe to the stages of streams being started; returns the unsubscribe function. */
  onStreamStage(listener: (event: PlaybackStreamStage) => void): () => void {
    this.stageListeners.add(listener);
    return () => this.stageListeners.delete(listener);
  }

  /**
   * A stream of the session was asked for (not its prefetch). A prepared next episode is watched
   * from now on, before its file is resolved: the wait for its file list is the viewer's, and
   * its startup counts from here.
   */
  noteStreamRequested(streamingKey: string): (() => void) | undefined {
    const keyHash = this.hash(streamingKey);
    for (const [playbackId, live] of this.liveSessions) {
      if (live.keyHash !== keyHash) continue;
      if (live.deferred) {
        live.deferred = false;
        live.createdAt = Date.now();
        // The next episode prepared ahead is played now: its journey starts here.
        const journey = this.journeys?.beginPlay(
          live.userId,
          live.playable,
          undefined,
          live.sessionId
        );
        if (journey) {
          live.journey = journey;
          journey.event('session', {
            status: 'created',
            reason: 'prepared_ahead',
            sourceId: live.sourceId,
          });
          journey.sessionCreated(playbackId, live.sourceId);
        }
      }
      const observed = live.journey
        ? (live.observed ??= {
            samples: 0,
            speedSum: 0,
            maxPeers: 0,
            weakVerdicts: 0,
            streamSeen: false,
          })
        : undefined;
      if (observed && !observed.streamSeen) {
        observed.streamSeen = true;
        live.journey!.streamOpened();
        live.journey!.event('stream', {
          status: 'opened',
          sourceId: live.sourceId,
          data: { sinceSessionMs: Date.now() - live.createdAt },
        });
      }
      if (observed ? observed.proven : live.started) return;
      // Only bytes from this grant count, including local files and remux segments.
      return () => {
        // Known at once, not at the next health check: a link found meanwhile must not move them
        live.started = true;
        const journey = live.journey;
        if (!journey || !observed || observed.proven) return;
        const now = Date.now();
        if (observed.firstByteAt === undefined) {
          observed.firstByteAt = now;
          journey.firstByte(now);
          journey.event('stream', {
            status: 'first_byte',
            sourceId: live.sourceId,
            data: { waitedMs: now - live.createdAt },
          });
        }
        if (
          observed.lastByteAt === undefined ||
          now - observed.lastByteAt > PROVEN_PLAY_DELIVERY_MS
        )
          observed.deliveringSince = now;
        observed.lastByteAt = now;
        if (
          observed.deliveringSince !== undefined &&
          now - observed.deliveringSince >= PROVEN_PLAY_MS
        ) {
          observed.proven = true;
          journey.proven(live.sourceId);
          journey.event('proven', {
            sourceId: live.sourceId,
            data: { sinceSessionMs: now - live.createdAt },
          });
        }
      };
    }
  }

  /**
   * The file a session's stream resolved to: a session created before its file was known (a
   * season pack whose file list was still being fetched) learns it here.
   */
  noteStreamFile(streamingKey: string, filePath: string): void {
    const keyHash = this.hash(streamingKey);
    for (const live of this.liveSessions.values()) {
      if (live.keyHash !== keyHash) continue;
      live.filePath ??= filePath;
      return;
    }
  }

  /** Progress is keyed by the authenticated stream, even when two tabs watch the same title. */
  noteProgress(userId: string, update: ProgressUpdateRequest): void {
    if (!update.streamingKey) return;
    const keyHash = this.hash(update.streamingKey);
    for (const [playbackId, live] of this.liveSessions) {
      if (
        live.keyHash !== keyHash ||
        live.userId !== userId ||
        this.playableKey(live.playable) !== this.playableKey(update.playable)
      )
        continue;
      const previous = live.playhead;
      live.playhead = {
        fraction: update.positionSeconds / update.durationSeconds,
        positionSeconds: update.positionSeconds,
        durationSeconds: update.durationSeconds,
        at: Date.now(),
        playing: update.state === 'playing',
        advancing:
          update.state === 'playing' &&
          previous !== undefined &&
          update.positionSeconds > previous.positionSeconds,
        language: update.audioLanguage,
      };
      if (live.upgradeDelivery) this.searchBetterVideo(playbackId, live.upgradeDelivery);
      return;
    }
  }

  /** Tell the viewer of the playback a streaming key belongs to where its stream is. */
  reportStreamStage(streamingKey: string, stage: AudioStreamStage): void {
    const keyHash = this.hash(streamingKey);
    for (const [playbackId, live] of this.liveSessions) {
      if (live.keyHash !== keyHash) continue;
      const event = { userId: live.userId, sessionId: live.sessionId, playbackId, stage };
      for (const listener of this.stageListeners) {
        try {
          listener(event);
        } catch (error) {
          logger.warn('PlaybackSessionService', 'Stream stage listener failed', error);
        }
      }
      return;
    }
  }

  /** Subscribe to background probe results; returns the unsubscribe function. */
  onDeliveryUpdate(listener: (event: PlaybackDeliveryUpdate) => void): () => void {
    this.deliveryListeners.add(listener);
    return () => this.deliveryListeners.delete(listener);
  }

  /**
   * The best source, after `avoid`, whose file is not known to need converted audio: probed and
   * playable as it is, or not probed yet. Only resolves files (no warming); `avoided` lists every
   * source ruled out, for the preparation that then plays the candidate. Null when none is found.
   */
  /**
   * Whether a file whose audio needs converting has a TV version this client plays, built or
   * being built: its source plays natively from it (now, or once built), so it is kept.
   */
  private async hasUsableRemux(
    target: PlaybackTarget | null | undefined,
    delivery: PlaybackDelivery | undefined,
    preferences: AudioPlaybackPreferences
  ): Promise<boolean> {
    if (!target || !preferences.playsRemux || !remuxReplaces(delivery)) return false;
    return (await this.remux?.usable(target, preferences).catch(() => false)) ?? false;
  }

  /**
   * Which conversion a delivery makes worth avoiding with another source: audio when the client
   * asks to avoid it, video when conversion is automatic (not `always`); null for neither.
   */
  private avoidedConversion(
    delivery: PlaybackDelivery | undefined,
    preferences: AudioPlaybackPreferences
  ): ConversionAvoided | null {
    if (delivery?.mode !== 'audio-transcode') return null;
    if (preferences.avoidAudioConversion) return 'any';
    return delivery.transcodeVideo &&
      this.audioPlaybackService?.videoConversionMode?.() !== 'always'
      ? 'video'
      : null;
  }

  private async conversionFreeCandidate(
    playable: PlayableRef,
    preferences: AudioPlaybackPreferences & PlaybackPreferences,
    avoid: readonly number[],
    workClass: 'background' | 'interactive',
    reference: ConversionReference,
    searchMs = STAND_IN_SEARCH_MS
  ): Promise<{ sourceId: number; avoided: number[] } | null> {
    const found = await this.conversionFreeSearch(
      playable,
      preferences,
      avoid,
      workClass,
      reference,
      searchMs
    );
    return found && 'sourceId' in found ? found : null;
  }

  /**
   * See `conversionFreeCandidate`; `incomplete` when the search could not finish (a lookup failed,
   * or the deadline passed), null when it finished without a source.
   */
  private async conversionFreeSearch(
    playable: PlayableRef,
    preferences: AudioPlaybackPreferences & PlaybackPreferences,
    avoid: readonly number[],
    workClass: 'background' | 'interactive',
    reference: ConversionReference,
    searchMs = STAND_IN_SEARCH_MS
  ): Promise<ConversionFreeSearch> {
    const incomplete = { incomplete: true } as const;
    const avoided = [...avoid];
    try {
      const referenceSize = reference.target
        ? videoSize(await this.standInProbe(reference.target))
        : null;
      const deadline = Date.now() + searchMs;
      const languages = viewerLanguages(preferences);
      let unresolved = 0;
      for (let tries = 0; tries < MAX_CONVERSION_ALTERNATIVES; tries++) {
        const left = deadline - Date.now();
        if (left <= 0) return incomplete;
        // Bounded by the deadline too, should a lookup inside not heed the signal.
        const candidate = await beforeDeadline(
          this.preparation.prepare(playable, {
            through: 'warm',
            resolveOnly: true,
            avoidSourceIds: avoided,
            // Sources whose name already rules them out are not resolved at all.
            // The converted file's probed size, when known, is its quality ("1080p" at 704×480).
            acceptSource: source =>
              namedStandIn(source, reference.source, languages, referenceSize) &&
              !namedForConversion(source, reference.decodesHevc) &&
              (!reference.audioLanguage || likelyHasAudio(source, reference.audioLanguage)),
            // Ranked by what the client decodes: H.265 the server would convert is no stand-in.
            preferences: { ...preferences, decodesHevc: reference.decodesHevc },
            workClass,
            signal: AbortSignal.timeout(left),
          }),
          deadline
        ).catch(() => null);
        // The lookup failed or ran out of time; no source at all is a search that finished.
        if (!candidate) return incomplete;
        if (!candidate.source) return null;
        // Its file could not be resolved: the next source may still play as it is.
        if (!candidate.target) {
          avoided.push(candidate.source.id);
          if (++unresolved <= MAX_UNRESOLVED_ALTERNATIVES) tries--;
          continue;
        }
        // Compared by frame size, the candidate is probed first, unless that takes too long.
        let probe = await this.standInProbe(candidate.target);
        if (!probe && referenceSize)
          probe = await this.standInProbe(
            candidate.target,
            AbortSignal.timeout(Math.max(1, Math.min(STAND_IN_PROBE_MS, deadline - Date.now())))
          );
        // A file that cannot be delivered at all counts as needing conversion. Every lookup
        // waits only until the search's deadline: past it, the original source plays.
        const known = await beforeDeadline(
          this.audioPlaybackService?.knownDelivery(candidate.target, preferences),
          deadline
        ).catch(() => undefined);
        if (Date.now() >= deadline) return incomplete;
        const storage = await beforeDeadline(
          this.storage?.getStorageState(candidate.source.id),
          deadline
        ).catch(() => null);
        if (Date.now() >= deadline) return incomplete;
        const fits = standsIn({
          candidate: candidate.source,
          storage: storage ?? null,
          probed: known !== null,
          reference: reference.source,
          decodesHevc: reference.decodesHevc,
          viewerLanguages: languages,
          sizes: { candidate: videoSize(probe), reference: referenceSize },
        });
        if (
          fits &&
          (known === null ||
            known?.mode === 'direct' ||
            (reference.avoid === 'video' && !!known && !known.transcodeVideo) ||
            (await beforeDeadline(
              this.hasUsableRemux(candidate.target, known, preferences),
              deadline
            ).catch(() => false)))
        )
          return Date.now() < deadline ? { sourceId: candidate.source.id, avoided } : incomplete;
        avoided.push(candidate.source.id);
      }
    } catch (error) {
      logger.warn(
        'PlaybackSessionService',
        'Looking for a source without conversion failed',
        error
      );
      return incomplete;
    }
    return null;
  }

  /**
   * A file's probe for comparing stand-ins: the known one, or with `signal` a new probe; null
   * when unknown or when probing fails or takes too long.
   */
  private async standInProbe(
    target: PlaybackTarget,
    signal?: AbortSignal
  ): Promise<ProbeResult | null> {
    try {
      const playback = this.audioPlaybackService;
      if (!playback) return null;
      return signal ? await playback.probeFile(target, signal) : await playback.knownProbe(target);
    } catch {
      return null;
    }
  }

  /**
   * The playing file has no audio in the viewer's chosen language (its tracks name others): look
   * for a source that has it while the viewer watches, and offer it once found. A source the viewer
   * chose plays as chosen; files whose tracks are untagged may hold the language, and are kept.
   */
  private huntAudio(playbackId: string, delivery: PlaybackDelivery): void {
    const live = this.liveSessions.get(playbackId);
    const language = live?.preferences.audioLanguage;
    if (!this.audioHunt || !live || !language || live.chosenSource || live.retiring) return;
    const tracks = delivery.audioTracks ?? [];
    const playing = probedLanguages({
      streams: tracks.map(track => ({
        codec_type: 'audio',
        tags: { language: track.language ?? undefined, title: track.title ?? undefined },
      })),
    }).audio;
    if (audioVerdict(playing, language) !== 'lacks') return;
    const current = () => this.liveSessions.get(playbackId) === live && !live.retiring;
    void this.audioHunt
      .hunt({
        key: this.huntKey(live.playable, live.preferences, language),
        playable: live.playable,
        preferences: { ...live.preferences, audioLanguage: language },
        exclude: [live.sourceId],
        budget: PLAYING_HUNT,
        wanted: current,
      })
      .then(source => {
        if (!source || source.id === live.sourceId || !current()) return;
        for (const listener of this.deliveryListeners)
          listener({
            userId: live.userId,
            ...(live.sessionId ? { sessionId: live.sessionId } : {}),
            playbackId,
            update: { type: 'audio-found', sourceId: source.id, language },
          });
      });
  }

  /**
   * A playable prepared ahead (the next episode) whose file isn't known to have the viewer's
   * audio language: look for one that has it in the background. What is found is stored, so the
   * playable's next session (and its download) ranks that source first.
   */
  private async huntAudioAhead(
    playable: PlayableRef,
    target: PlaybackTarget | null,
    preferences: PlaybackPreferences
  ): Promise<void> {
    const language = preferences.audioLanguage;
    if (!this.audioHunt || !language || !target) return;
    // The prepared file's own probe decides: a season pack's languages (`audioLangProbed`) merge
    // every episode's, so another episode's track would hide this one lacking it
    const known = await this.audioPlaybackService?.knownProbe(target).catch(() => null);
    if (known && audioVerdict(probedLanguages(known).audio, language) === 'has') return;
    void this.audioHunt.hunt({
      key: this.huntKey(playable, preferences, language),
      playable,
      preferences: { ...preferences, audioLanguage: language },
      budget: PRELOAD_HUNT,
    });
  }

  /**
   * Hunts are shared by playable and language, and by what the hunt may pick: a session that
   * can't play H.265 must not be offered one found for a session that can.
   */
  private huntKey(playable: PlayableRef, preferences: PlaybackPreferences, language: string) {
    return `${this.playableKey(playable)}:${language}:${preferences.allowHevc ? 'hevc' : 'avc'}`;
  }

  /** Provider skip times that came after the session was created: told apart from its stream. */
  private noteSkipTimes(playbackId: string, external: ExternalSkip): void {
    const live = this.liveSessions.get(playbackId);
    if (!live || live.retiring) return;
    live.externalSkip = external;
    // Not delivered yet: the delivery carries them
    if (!live.delivery) return;
    const {
      creditsEndSeconds,
      creditsStartSeconds,
      durationSeconds,
      introEndSeconds,
      introStartSeconds,
    } = live.delivery;
    const times = mergeExternalSkip(
      { creditsEndSeconds, creditsStartSeconds, introEndSeconds, introStartSeconds },
      external,
      durationSeconds
    );
    if (
      times.introStartSeconds === introStartSeconds &&
      times.introEndSeconds === introEndSeconds &&
      times.creditsStartSeconds === creditsStartSeconds &&
      times.creditsEndSeconds === creditsEndSeconds
    )
      return;
    for (const listener of this.deliveryListeners)
      listener({
        userId: live.userId,
        ...(live.sessionId ? { sessionId: live.sessionId } : {}),
        playbackId,
        update: { type: 'skip-times', times },
      });
  }

  /**
   * Finish, while the file plays converted, the search for a source that plays as it is, and move
   * the viewer to one if it is found. Once in a while per file: the new session must not end up
   * here again.
   */
  private async standInBehind(playbackId: string, reference: ConversionReference): Promise<void> {
    const live = this.liveSessions.get(playbackId);
    if (!live) return;
    const now = Date.now();
    for (const [key, { until }] of this.searchedBehind)
      if (until <= now) this.searchedBehind.delete(key);
    const key = `${live.userId}:${this.playableKey(live.playable)}`;
    if (this.searchedBehind.has(key)) return;
    const until = now + STAND_IN_RETRY_MS;
    this.searchedBehind.set(key, { until });
    const found = await this.conversionFreeCandidate(
      live.playable,
      live.preferences,
      [live.sourceId],
      'background',
      reference
    );
    if (!found || this.liveSessions.get(playbackId) !== live || live.retiring) return;
    this.searchedBehind.set(key, {
      until,
      found: { ...found, from: live.sourceId, preferences: live.preferences },
    });
    live.retiring = true;
    for (const listener of this.deliveryListeners)
      listener({
        userId: live.userId,
        ...(live.sessionId ? { sessionId: live.sessionId } : {}),
        playbackId,
        update: { type: 'recreate', reason: 'Another source plays without conversion.' },
      });
  }

  /** The stand-in a search behind playback found for a source, unless it failed the viewer since. */
  private foundBehind(
    userId: string,
    playable: PlayableRef,
    from: number,
    preferences: object,
    avoid: readonly number[]
  ): { sourceId: number; avoided: number[] } | null {
    const searched = this.searchedBehind.get(`${userId}:${this.playableKey(playable)}`);
    const found = searched?.found;
    if (
      !found ||
      searched.until <= Date.now() ||
      found.from !== from ||
      avoid.includes(found.sourceId) ||
      !samePreferences(found.preferences, preferences)
    )
      return null;
    return { sourceId: found.sourceId, avoided: [...new Set([...avoid, ...found.avoided])] };
  }

  private deliverWhenProbed(
    target: PlaybackTarget,
    preferences: AudioPlaybackPreferences,
    session: { userId: string; sessionId?: string; playbackId: string; streamingKey: string },
    attempt = 0
  ): void {
    const { streamingKey, ...address } = session;
    const emit = (update: PlaybackDeliveryUpdate['update']) => {
      for (const listener of this.deliveryListeners) listener({ ...address, update });
    };
    void this.audioPlaybackService
      ?.inspect(target, preferences)
      .then(async delivery => {
        const live = this.liveSessions.get(address.playbackId);
        if (live) live.durationSeconds = delivery.durationSeconds;
        const avoid = this.avoidedConversion(delivery, preferences);
        if (
          avoid &&
          live &&
          !live.chosenSource &&
          !(await this.hasUsableRemux(target, delivery, preferences))
        ) {
          // The new session prefers a source that plays as it is (see create); this one's probe
          // is now stored, so it is not picked again unless nothing else plays.
          const alternative = await this.conversionFreeCandidate(
            live.playable,
            live.preferences,
            [target.source.id],
            'background',
            {
              source: target.source,
              avoid,
              decodesHevc: live.preferences.decodesHevc ?? false,
              target,
            }
          );
          if (alternative && this.liveSessions.get(address.playbackId) === live) {
            const what = avoid === 'video' ? 'video' : 'audio';
            logger.info(
              'PlaybackSessionService',
              `Source ${target.source.id} needs ${what} conversion; moving ${address.playbackId} to source ${alternative.sourceId}`
            );
            live.retiring = true;
            emit({ type: 'recreate', reason: `The source needs ${what} conversion.` });
            return;
          }
        }
        if (remuxReplaces(delivery) && preferences.playsRemux && live) {
          const requested = await this.remux?.request(target, 'watching');
          const fits = !!requested && remuxFits(requested, preferences);
          // Ready from where the viewer resumes, as the new session checks it.
          const ready = requested && fits && (await this.remuxReadyFor(live, requested.status));
          // The session ended or was replaced while the remux was asked for: nothing to update.
          if (this.liveSessions.get(address.playbackId) !== live || live.expiresAt <= Date.now())
            return;
          if (ready) {
            emit({ type: 'recreate', reason: 'A TV version of this file is ready.' });
            return;
          }
          if (fits) live.awaitingRemux = true;
        }
        if (live?.externalSkip)
          delivery = {
            ...delivery,
            ...mergeExternalSkip(delivery, live.externalSkip, delivery.durationSeconds),
          };
        if (live) live.delivery = delivery;
        emit({ type: 'delivery', delivery, streamUrl: this.streamUrl(streamingKey, delivery) });
        this.huntAudio(address.playbackId, delivery);
        this.searchBetterVideo(address.playbackId, delivery);
        // A remux event heard before the session was waiting for it was dropped: ask again.
        if (live?.awaitingRemux) void this.recheckRemux(address.playbackId);
      })
      .catch(error => {
        if (error instanceof AudioConversionRequiredError) {
          logger.warn('PlaybackSessionService', `Source ${target.source.id}: ${error.message}`);
          emit({ type: 'recreate', reason: error.message });
          return;
        }
        // A source just switched to can fail its first reads: inspect again while it plays.
        const retryIn = INSPECTION_RETRY_DELAYS_MS[attempt];
        const live = this.liveSessions.get(address.playbackId);
        const permanent = error instanceof AudioPlaybackError && error.status === 422;
        if (!permanent && retryIn !== undefined && live && live.expiresAt > Date.now()) {
          logger.warn(
            'PlaybackSessionService',
            `Audio inspection failed; retrying in ${retryIn / 1000}s`,
            error
          );
          setTimeout(() => {
            if (this.liveSessions.get(address.playbackId) === live)
              this.deliverWhenProbed(target, preferences, session, attempt + 1);
          }, retryIn).unref();
          return;
        }
        logger.warn(
          'PlaybackSessionService',
          'Audio inspection failed; keeping direct delivery',
          error
        );
        // The client holds a direct-stream failure until the delivery is known: settle it. The
        // file is probed again in the background; the session hears of it then.
        if (live && this.liveSessions.get(address.playbackId) === live) {
          live.unprobed = { target, preferences, session };
          emit({ type: 'unprobed' });
        }
      });
  }

  private streamUrl(streamingKey: string, delivery?: PlaybackDelivery): string {
    const suffix =
      delivery?.mode === 'audio-transcode'
        ? '/audio'
        : delivery?.mode === 'remux'
          ? '/remux/index.m3u8'
          : '';
    return `/api/stream/${streamingKey}${suffix}`;
  }

  /**
   * A file's remux progressed: viewers converting its audio move to it with a new session once it
   * plays from where they are (their saved progress, which the new session resumes from too).
   */
  private remuxChanged(status: RemuxStatus): void {
    const now = Date.now();
    for (const [playbackId, live] of this.liveSessions) {
      if (!live.awaitingRemux || live.expiresAt <= now) continue;
      if (live.sourceId !== status.sourceId || live.filePath !== status.filePath) continue;
      this.checkRemux(playbackId, live, status);
    }
  }

  /** Check a waiting session's remux as it is now. */
  private async recheckRemux(playbackId: string): Promise<void> {
    const live = this.liveSessions.get(playbackId);
    if (!live?.awaitingRemux || !live.filePath) return;
    const status = await this.remux?.status(live.sourceId, live.filePath).catch(() => null);
    if (status && (status.state === 'running' || status.state === 'complete'))
      this.checkRemux(playbackId, live, status);
  }

  /** Events were lost (media-load reconnected): ask for the remux of every waiting session. */
  private async resyncRemuxes(): Promise<void> {
    const now = Date.now();
    for (const [playbackId, live] of this.liveSessions) {
      if (!live.awaitingRemux || live.expiresAt <= now) continue;
      await this.recheckRemux(playbackId);
    }
  }

  /**
   * Move a session to its remux if it plays from where the viewer is. One check at a time per
   * session: a status heard meanwhile (its completion, say) is checked once the current one ends.
   */
  private checkRemux(playbackId: string, live: LiveSession, status: RemuxStatus): void {
    if (this.checkingRemux.has(playbackId)) {
      this.nextRemuxStatus.set(playbackId, status);
      return;
    }
    this.checkingRemux.add(playbackId);
    void this.remuxReadyFor(live, status)
      .then(ready => {
        // Still the same, unexpired session: it may have been replaced or forgotten meanwhile.
        if (
          !ready ||
          !live.awaitingRemux ||
          this.liveSessions.get(playbackId) !== live ||
          live.expiresAt <= Date.now()
        )
          return;
        live.awaitingRemux = false;
        logger.info(
          'PlaybackSessionService',
          `TV remux of source ${status.sourceId} is ${status.state === 'complete' ? 'ready' : 'ahead of the viewer'}; recreating ${playbackId}`
        );
        for (const listener of this.deliveryListeners)
          listener({
            userId: live.userId,
            sessionId: live.sessionId,
            playbackId,
            update: { type: 'recreate', reason: 'A TV version of this file is ready.' },
          });
      })
      .catch(error => logger.debug('PlaybackSessionService', 'Could not check the TV remux', error))
      .finally(() => {
        this.checkingRemux.delete(playbackId);
        const next = this.nextRemuxStatus.get(playbackId);
        this.nextRemuxStatus.delete(playbackId);
        if (next && live.awaitingRemux && this.liveSessions.get(playbackId) === live)
          this.checkRemux(playbackId, live, next);
      });
  }

  private async remuxReadyFor(live: LiveSession, status: RemuxStatus): Promise<boolean> {
    if (status.state === 'complete') return true;
    const fraction = await findResumeFraction(this.progress, live.userId, live.playable);
    return remuxPlayable(status, (fraction ?? 0) * status.durationSeconds);
  }

  /**
   * Remember the source a viewer's next episode started downloading on (see `create`), and the
   * preferences the prefetch found it plays with without conversion (or with nothing better).
   */
  notePrefetched(
    userId: string,
    playableKey: string,
    sourceId: number,
    audioLanguage?: string,
    settledFor?: AudioPlaybackPreferences & PlaybackPreferences
  ): void {
    const now = Date.now();
    for (const [key, entry] of this.prefetchedSources)
      if (entry.expiresAt <= now) this.prefetchedSources.delete(key);
    this.prefetchedSources.set(`${userId}:${playableKey}`, {
      sourceId,
      expiresAt: now + this.ttlMs,
      ...(audioLanguage !== undefined ? { audioLanguage } : {}),
      ...(settledFor ? { settledFor } : {}),
    });
  }

  private prefetchedSource(
    userId: string,
    playable: PlayableRef,
    avoid: readonly number[],
    audioLanguage?: string
  ): PrefetchedSource | undefined {
    const entry = this.prefetchedSources.get(`${userId}:${this.playableKey(playable)}`);
    if (
      !entry ||
      entry.audioLanguage !== audioLanguage ||
      entry.expiresAt <= Date.now() ||
      avoid.includes(entry.sourceId)
    )
      return;
    return entry;
  }

  /**
   * For a file prepared ahead (the next episode), the source `create` would play instead to
   * avoid converting it; null when it plays as it is, its streams are unknown, or nothing stands
   * in; `incomplete` when the search could not finish, so it is made again (by the session, or a
   * later prefetch). Run while it downloads, so the session started on it skips that search.
   */
  async conversionFreeAhead(
    playable: PlayableRef,
    target: PlaybackTarget,
    preferences: AudioPlaybackPreferences & PlaybackPreferences
  ): Promise<ConversionFreeSearch> {
    if (!this.audioPlaybackService) return null;
    const delivery = await this.audioPlaybackService
      .knownDelivery(target, preferences)
      .catch(() => undefined);
    if (delivery === undefined) return { incomplete: true };
    const avoid = delivery && this.avoidedConversion(delivery, preferences);
    if (!avoid || (await this.hasUsableRemux(target, delivery, preferences))) return null;
    return this.conversionFreeSearch(playable, preferences, [target.source.id], 'background', {
      source: target.source,
      avoid,
      decodesHevc: preferences.decodesHevc === true,
      target,
    });
  }

  /**
   * The stream a viewer is watching under a streaming key (not a prepared next episode), with
   * what it plays and how, while it lives.
   */
  liveStream(streamingKey: string): LiveStream | null {
    const keyHash = this.hash(streamingKey);
    const now = Date.now();
    for (const [playbackId, live] of this.liveSessions) {
      if (live.keyHash !== keyHash || live.deferred || live.expiresAt <= now) continue;
      return {
        playbackId,
        userId: live.userId,
        ...(live.sessionId ? { sessionId: live.sessionId } : {}),
        playable: live.playable,
        preferences: live.preferences,
        sourceId: live.sourceId,
        ...(live.filePath !== undefined ? { filePath: live.filePath } : {}),
        ...(live.journey ? { journey: live.journey } : {}),
      };
    }
    return null;
  }

  /** The source a viewer's prepared (deferred) session of a playable was given, while it lives. */
  preparedSourceFor(userId: string, playable: PlayableRef): number | undefined {
    const key = this.playableKey(playable);
    const now = Date.now();
    let latest: LiveSession | undefined;
    for (const live of this.liveSessions.values())
      if (
        live.deferred &&
        live.userId === userId &&
        live.expiresAt > now &&
        this.playableKey(live.playable) === key &&
        (!latest || live.createdAt > latest.createdAt)
      )
        latest = live;
    return latest?.sourceId;
  }

  /** The grant of a valid streaming key, with what aborts when its user's access ends. */
  async verify(streamingKey: string): Promise<(PlaybackGrant & { access: AbortSignal }) | null> {
    for (;;) {
      const ended = this.endedUsers;
      const grant = await this.grants.findActiveByHash(this.hash(streamingKey));
      // A user's access ended while the grant was read: it may have been read before that
      if (!grant) return null;
      // Taken in the same step as that check, so access ending from now on aborts it
      if (ended === this.endedUsers) return { ...grant, access: this.accessSignal(grant.userId) };
    }
  }

  /** Aborts when the user's access ends, to cut the responses they are being sent. */
  accessSignal(userId: string): AbortSignal {
    let access = this.access.get(userId);
    if (!access) this.access.set(userId, (access = new AbortController()));
    return access.signal;
  }

  /** The user lost access: stop their streams and forget what they were playing. */
  endUser(userId: string): void {
    this.endedUsers++;
    this.access.get(userId)?.abort();
    this.access.delete(userId);
    for (const [hash, item] of this.buffers) if (item.userId === userId) this.buffers.delete(hash);
    for (const [id, live] of this.liveSessions) if (live.userId === userId) this.forget(id, live);
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /** Owner of the `watched` claim that keeps a viewer's source downloading. */
  private watchOwnerKey(userId: string, playable: PlayableRef): string {
    return `user:${userId}:${this.playableKey(playable)}`;
  }

  private playableKey(playable: PlayableRef): string {
    if (playable.kind === 'movie') return `m:${playable.mediaId}`;
    return `e:${playable.showMediaId}:${playable.seasonNumber}:${playable.episodeNumber}`;
  }
}

/**
 * Whether a remux can be played instead of converting: the client decodes its codecs and, given a
 * start, it is built far enough past it.
 */
function remuxFits(
  request: RemuxRequest,
  preferences: AudioPlaybackPreferences,
  startSeconds?: number
): boolean {
  if (!codecsPlayable(remuxCodecs(request.plan, request.probe), preferences)) return false;
  return startSeconds === undefined || remuxPlayable(request.status, startSeconds);
}

/** The first video stream's frame size, from a probe. */
function videoSize(probe: ProbeResult | null | undefined): VideoSize | null {
  const video = probe?.streams?.find(stream => stream.codec_type === 'video');
  return video ? { width: video.width, height: video.height } : null;
}

/** Whether two resolved targets are the same file on the same source. */
function sameTarget(
  left: PlaybackTarget | null | undefined,
  right: PlaybackTarget | null | undefined
): boolean {
  if (left == null || right == null) return false;
  return left.source.id === right.source.id && left.filePath === right.filePath;
}

/** `promise`, or a rejection once `deadline` (a time) has passed. */
function beforeDeadline<T>(promise: Promise<T> | T, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Stand-in search deadline passed')),
      Math.max(0, deadline - Date.now())
    );
  });
  return Promise.race([Promise.resolve(promise), expired]).finally(() => clearTimeout(timer));
}

/** Run `run` over `items`, at most `limit` at a time, until all have finished. */
async function forEachConcurrently<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
