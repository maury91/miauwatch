import { logger } from '@logger';
import { isContractError } from '@miauwatch/contract';
import { type SyncMapPiece, UPGRADE_CLAIM_PREFIX } from '@miauwatch/service-contracts';

import type { ContentSource } from '@entities/content-source.entity';
import type { PlayableRef } from '@mytypes/playable.types';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import { HEAD_BYTES, SOURCE_TIMEOUT_MS } from '@services/playback/audio-hunt.service';
import type { AudioPlaybackService, ProbeResult } from '@services/playback/audio-playback.service';
import type { PlaybackTarget } from '@services/playback/playback-target';
import { fitsBitrate, isStarvedPicture, maxQualityRank } from '@services/playback/source-filters';
import type {
  PlayablePreparationService,
  PlaybackPreferences,
} from '@services/preload/playable-preparation.service';
import { expectedAudioLanguage, likelyHasAudio } from '@utils/release-language.util';
import { streamLanguageCode } from '@utils/stream-language.util';

import { pictureRank } from './picture';
import {
  betterPicture,
  choosePair,
  type ProbedFile,
  probedFile,
  qualityRank,
  sameAudioPair,
  type SyncPairingService,
  trackIn,
} from './sync-pairing.service';

/** Candidates with a taller picture checked in all (timed and measured). */
export const MAX_CANDIDATES = 6;
/** Candidates probed in all: a label can promise more than the picture has. */
export const MAX_PROBES = 12;
/** Release speed-ups a dub may carry (PAL 25 fps from 23.976 or 24): lengths compare through them. */
const SPEED_RATIOS = [1, 25 / 24, 24 / 23.976, 25 / 23.976];
/** How far two lengths may differ, after a speed-up, and still be the same edition. */
export const LENGTH_TOLERANCE_SECONDS = 60;
/** Delivery must beat the file's average rate by this much (as the swarm health check asks). */
export const STREAM_FACTOR = 1.2;
/** How long a candidate's download speed is watched, and how often. */
export const SPEED_WATCH_MS = 30_000;
export const SPEED_SAMPLE_MS = 2_000;
/** Samples this early only measure the swarm being found. */
const SPEED_SETTLE_MS = 6_000;
/** How long the found source stays warm at the viewer's position for the switch to start on. */
export const KEEP_WARM_MS = 2 * 60_000;
/** Seconds of the found source that must be downloaded past the viewer before switching. */
export const AHEAD_SECONDS = 120;
/**
 * Needed beyond that when the switch is offered, for the time it takes to reach the player, which
 * still wants the whole two minutes. Not where the title ends sooner.
 */
export const HANDOFF_SECONDS = 15;
/** Asked for beyond that, so the viewer moving on doesn't leave it short at every check. */
const AHEAD_MARGIN_SECONDS = 30;
/** How often that is checked, and how long it may take before the source counts as too slow. */
export const AHEAD_CHECK_MS = 5_000;
export const AHEAD_TIMEOUT_MS = 5 * 60_000;
/**
 * How far a source with the viewer's own audio may differ in length and be taken to run in step:
 * past it, its audio is measured against the playing one, or the switch could land them in
 * another moment.
 */
export const NATIVE_LENGTH_TOLERANCE_SECONDS = 5;
/** media-load keeps this much of a file's start with every warmup (its `RESUME_HEADER_BYTES`). */
const HEADER_BYTES = 4 * 1024 * 1024;
/** Ranges claimed at once: more means the file's tracks are too far apart to switch to soon. */
const MAX_RANGES = 4;
/** How long a candidate may be held back for the playing file before it is given up. */
export const PAUSED_LIMIT_MS = 5 * 60_000;

export interface BetterVideoRequest {
  /** The playing file and language, as the logs name the search. */
  key: string;
  /**
   * Who watches. Their concurrent requests with the same key and preferences share one search;
   * another viewer's position and limits are their own.
   */
  viewer: string;
  playable: PlayableRef;
  /** The playing file (B), whose audio is kept. */
  b: PlaybackTarget;
  /** The playing audio's language: for a file's only track, untagged, the one it is expected in. */
  language: string;
  /** The viewer's playback preferences: candidates must play on their client. */
  preferences: PlaybackPreferences;
  /**
   * Where the viewer is (0–1 of the file): their last progress report, which a new session
   * resumes from. A candidate is timed there, and switched to once it has two minutes past it.
   */
  position: () => Promise<number>;
  /** False once the viewer left: the search stops before its next step. */
  wanted: () => boolean;
  /** Sources this viewer's player already failed to play. */
  avoidSourceIds?: readonly number[];
  /** Tried before the ranking: it won the race behind the playing file, so it does arrive. */
  firstSourceId?: number;
}

export interface BetterVideoDeps {
  preparation: Pick<PlayablePreparationService, 'prepare'>;
  audio: Pick<AudioPlaybackService, 'probeFile'>;
  mediaLoad: Pick<
    MediaLoadClientService,
    | 'getPlaybackHealth'
    | 'getRangeProgress'
    | 'getStorageState'
    | 'getTimeCoverage'
    | 'getWarmupTargetBytes'
    | 'isFileComplete'
    | 'predownload'
    | 'releaseClaims'
    | 'removeStorageWithResult'
    | 'warmSource'
  >;
  pairing: Pick<SyncPairingService, 'measure' | 'pieces'>;
  /** The title's known sources, to be tried best picture first. */
  sources(playable: PlayableRef): Promise<ContentSource[]>;
  /** Sources whose playback failed here: never switched to again. */
  hasFailed?(sourceId: number): boolean;
  /** The title's original language (TMDB's code), or null when unknown. */
  originalLanguage(playable: PlayableRef): Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Whether two runtimes are one edition's, allowing for a release's speed-up. */
export function sameLength(a: number | null, b: number | null): boolean {
  if (!a || !b) return true;
  return SPEED_RATIOS.some(
    ratio =>
      Math.abs(a - b * ratio) <= LENGTH_TOLERANCE_SECONDS ||
      Math.abs(b - a * ratio) <= LENGTH_TOLERANCE_SECONDS
  );
}

const durationOf = (probe: ProbeResult): number | null => {
  const seconds = Number(probe.format?.duration);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
};

/**
 * A better picture found: `native` when it has the viewer's language itself (played with its own
 * track), else it has the original language and plays the viewer's audio synced onto it.
 */
export interface BetterVideoFind {
  target: PlaybackTarget;
  native: boolean;
  /** Where in the playing file (seconds) the switch was checked, and how far it can play on. */
  window: { startSeconds: number; endSeconds: number };
  /**
   * Where the found file's time is in the playing file's: for synced audio, and for a native one
   * of another length.
   */
  pieces?: SyncMapPiece[];
}

type Taken = Omit<BetterVideoFind, 'target'>;

/** Where the video (A) shows what the playing file (B) plays at `seconds`; null in a cut. */
export function toVideoTime(pieces: readonly SyncMapPiece[], seconds: number): number | null {
  for (const { aStart, aEnd, bStart, rate } of pieces) {
    const at = aStart + (seconds - bStart) / rate;
    if (rate > 0 && at >= aStart && at < aEnd) return at;
  }
  return null;
}

/** Where the playing file (B) is at the video's (A) `seconds`; its last mapped moment in a cut. */
function toPlayingTime(pieces: readonly SyncMapPiece[], seconds: number): number {
  let last = 0;
  for (const { aStart, aEnd, bStart, rate } of pieces)
    if (aStart <= seconds)
      last = Math.max(last, bStart + (Math.min(seconds, aEnd) - aStart) * rate);
  return last;
}

/** Owners claiming parts of a file for one check, with the byte ranges they last asked for. */
type Claims = Array<{
  sourceId: number;
  ownerKey: string;
  ranges: Array<{ start: number; end: number }>;
}>;
/** Positions go through a fraction and back: compared to within this. */
const EPSILON = 1e-6;

type CheckOutcome = Taken | 'rejected' | 'skipped';

/**
 * Looks, while a viewer watches a title, for a source with a better picture they can hear in
 * their language: one that has it itself, or one with the original audio whose sync map onto the
 * playing file is good enough to play. Sources are tried one after the other, best first. One is
 * taken when it is the same edition (its length matches), streams (its download keeps ahead of
 * playback) and has two minutes past the viewer downloaded. Resolves with it, or null.
 */
export class BetterVideoService {
  private readonly searches = new Map<
    string,
    { result: Promise<BetterVideoFind | null>; wanted: Set<() => boolean> }
  >();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: BetterVideoDeps) {
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
  }

  search(request: BetterVideoRequest): Promise<BetterVideoFind | null> {
    const id = JSON.stringify([request.key, request.viewer, request.preferences]);
    const running = this.searches.get(id);
    if (running) {
      running.wanted.add(request.wanted);
      return running.result;
    }
    const wanted = new Set([request.wanted]);
    const result = this.run({ ...request, wanted: () => [...wanted].some(check => check()) })
      .catch(error => {
        logger.warn('BetterVideo', `Looking for a better picture for ${request.key} failed`, error);
        return null;
      })
      .finally(() => this.searches.delete(id));
    this.searches.set(id, { result, wanted });
    return result;
  }

  private async run(request: BetterVideoRequest): Promise<BetterVideoFind | null> {
    const { key, playable, b, wanted } = request;
    if (b.matchKind !== (playable.kind === 'movie' ? 'movie' : 'single')) return null;
    const language = streamLanguageCode(request.language);
    const original = streamLanguageCode(
      (await this.deps.originalLanguage(playable).catch(() => null)) ?? undefined
    );
    if (language === 'und') return null;
    const bProbe = await this.deps.audio.probeFile(b).catch(() => null);
    const bFile = bProbe && probedFile(bProbe);
    const only = bFile?.audio.length === 1 ? bFile.audio[0]! : null;
    if (only?.language === 'und') only.language = language;
    if (!bProbe || !bFile || trackIn(bFile, language) < 0) return null;
    logger.info(
      'BetterVideo',
      `${key}: looking for a better picture in ${language} than source ${b.source.id}`
    );
    // B's class: its probed picture, else its label
    const bRank = pictureRank(bFile) >= 0 ? pictureRank(bFile) : qualityRank(b.source);
    const { maxBitrateKbps, maxVideoQuality } = request.preferences;
    const maxRank = maxVideoQuality ? maxQualityRank(maxVideoQuality) : Infinity;
    if (bRank >= maxRank) {
      logger.info('BetterVideo', `${key}: source ${b.source.id} is already ${maxVideoQuality}`);
      return null;
    }
    const runtime = durationOf(bProbe);
    const candidates = (await this.deps.sources(playable).catch(() => []))
      .filter(
        source =>
          source.id !== b.source.id &&
          !request.avoidSourceIds?.includes(source.id) &&
          this.looksBetter(source, bRank) &&
          // Within the viewer's limits, as far as the label and size tell
          qualityRank(source) <= maxRank &&
          (playable.kind === 'episode' ||
            !maxBitrateKbps ||
            !runtime ||
            fitsBitrate(source, maxBitrateKbps, runtime)) &&
          !this.deps.hasFailed?.(source.id) &&
          // A torrent nobody seeds can't keep ahead of playback
          !(source.transport !== 'http' && source.broadcasters === 0)
      )
      .sort(
        (x, y) =>
          Number(y.id === request.firstSourceId) - Number(x.id === request.firstSourceId) ||
          qualityRank(y) - qualityRank(x) ||
          // Within a class: likely in the viewer's language (nothing to sync), then the original,
          // then the best swarm
          Number(likelyHasAudio(y, language)) - Number(likelyHasAudio(x, language)) ||
          Number(likelyHasAudio(y, original)) - Number(likelyHasAudio(x, original)) ||
          (y.broadcasters ?? 0) - (x.broadcasters ?? 0) ||
          y.streamingScore - x.streamingScore
      );
    let checked = 0;
    let probed = 0;
    for (const candidate of candidates) {
      if (!wanted() || checked >= MAX_CANDIDATES || probed >= MAX_PROBES) break;
      // Pinned through preparation: its codec, bitrate and health rules decide what plays here.
      const prepared = await this.deps.preparation
        .prepare(playable, {
          through: 'warm',
          resolveOnly: true,
          sourceId: candidate.id,
          preferences: { ...request.preferences, audioLanguage: language },
          workClass: 'background',
        })
        .catch(() => null);
      if (
        prepared?.source?.id !== candidate.id ||
        !prepared.target ||
        prepared.target.matchKind !== b.matchKind
      ) {
        logger.info(
          'BetterVideo',
          `${key}: source ${candidate.id} (${candidate.quality ?? 'no label'}) skipped: ${
            prepared?.source?.id !== candidate.id ? "it can't play here" : 'its file is unknown'
          }`
        );
        continue;
      }
      if (!wanted()) break;
      probed++;
      const outcome = await this.check(request, prepared.target, bProbe, bFile, original);
      // Only a better picture the viewer could hear counts: not one that turned out no better,
      // couldn't be inspected, or has neither language.
      if (outcome === 'skipped') continue;
      checked++;
      if (outcome !== 'rejected') {
        const { native } = outcome;
        logger.info(
          'BetterVideo',
          `${key}: source ${candidate.id} plays ${native ? `with its own ${language} audio` : 'with synced audio'}`
        );
        return { target: prepared.target, ...outcome };
      }
    }
    logger.info(
      'BetterVideo',
      `${key}: no better picture found (${probed} probed, ${checked} taller checked)`
    );
    return null;
  }

  /**
   * Before probing: a source labelled at or below the playing file's class is left out, and so is
   * one known to hold no video. An unlabelled one is kept (it goes last): only its probe can tell.
   */
  private looksBetter(a: ContentSource, bRank: number): boolean {
    if (a.hasVideo === false) return false;
    const rankA = qualityRank(a);
    return rankA < 0 || bRank < 0 || rankA > bRank;
  }

  /** The candidate checks, cheapest first; its claims are dropped unless it is the one. */
  private async check(
    request: BetterVideoRequest,
    target: PlaybackTarget,
    bProbe: ProbeResult,
    bFile: ProbedFile,
    original: string
  ): Promise<CheckOutcome> {
    const { key, b, wanted } = request;
    const id = target.source.id;
    const ownerKey = `${UPGRADE_CLAIM_PREFIX}${crypto.randomUUID()}`;
    /** Every claim made for the check, B's audio included. */
    const claims: Claims = [{ sourceId: id, ownerKey, ranges: [] }];
    const fresh = (await this.deps.mediaLoad.getStorageState(id).catch(() => undefined)) === null;
    let taken = false;
    const reject = (reason: string, outcome: 'rejected' | 'skipped' = 'rejected') => {
      logger.info('BetterVideo', `${key}: source ${id} ${reason}`);
      return outcome;
    };
    try {
      const probe = await this.probe(target, ownerKey);
      if (!probe) return reject('could not be inspected', 'skipped');
      const aFile = probedFile(probe);
      if (!aFile) return reject('could not be inspected', 'skipped');
      // Files often leave the language off their only track: its release tells it, when it names one
      const only = aFile.audio.length === 1 ? aFile.audio[0]! : null;
      if (only?.language === 'und')
        only.language = expectedAudioLanguage(target.source) ?? only.language;
      if (!betterPicture({ source: target.source, file: aFile }, { source: b.source, file: bFile }))
        return reject(`looks no better (${aFile.width}×${aFile.height})`, 'skipped');
      const { maxBitrateKbps, maxVideoQuality } = request.preferences;
      if (maxVideoQuality && pictureRank(aFile) > maxQualityRank(maxVideoQuality))
        return reject(`is above ${maxVideoQuality} (${aFile.width}×${aFile.height})`, 'skipped');
      const { kbps, measured } = await this.bitrateKbps(target, probe);
      if (maxBitrateKbps && kbps !== null && kbps > maxBitrateKbps)
        return reject(`plays ${Math.round(kbps)} kbit/s, over ${maxBitrateKbps}`, 'skipped');
      const rank = pictureRank(aFile) >= 0 ? pictureRank(aFile) : qualityRank(target.source);
      const codec = probe.streams?.find(
        stream => stream.codec_type === 'video' && stream.height
      )?.codec_name;
      // Only by its real length: a listed size can be far too small
      if (measured && isStarvedPicture(rank, kbps, codec))
        return reject(
          `has too little data for its picture (${Math.round(kbps ?? 0)} kbit/s)`,
          'skipped'
        );
      const language = streamLanguageCode(request.language);
      const native = trackIn(aFile, language) >= 0;
      if (!native && (original === 'und' || trackIn(aFile, original) < 0))
        return reject(
          `has no ${[...new Set([language, original])].join(' or ')} audio (${aFile.audio.map(track => track.language).join(', ') || 'none'})`,
          'skipped'
        );
      if (!sameLength(durationOf(probe), durationOf(bProbe)))
        return reject(
          `is another edition (${Math.round(durationOf(probe) ?? 0)} s against ${Math.round(durationOf(bProbe) ?? 0)} s)`
        );
      if (!wanted()) return 'rejected';
      const streams = await this.streams(target, probe, ownerKey, await request.position(), wanted);
      if (!streams) return reject('downloads slower than it plays');
      const late = `did not get ${AHEAD_SECONDS} s ahead of the viewer in time`;
      // Its own track in the viewer's language, in step with the playing file: nothing to measure
      if (
        native &&
        Math.abs((durationOf(probe) ?? 0) - (durationOf(bProbe) ?? 0)) <=
          NATIVE_LENGTH_TOLERANCE_SECONDS
      ) {
        const window = await this.ahead(request, target, probe, bProbe, claims, { native });
        if (!window) return reject(late);
        taken = true;
        return { native, window };
      }
      const playing = { source: b.source, filePath: b.filePath, file: bFile };
      const better = { source: target.source, filePath: target.filePath, file: aFile };
      const sync = native
        ? sameAudioPair(better, playing, language, b.matchKind)
        : choosePair(playing, [better], request.language, b.matchKind);
      if (!sync) return reject("can't be paired");
      if (!wanted()) return 'rejected';
      const outcome = await this.deps.pairing.measure(
        target.source,
        b.source,
        sync,
        request.language
      );
      if (outcome !== 'playable') return reject(`can't be synced (${outcome})`);
      const pieces = await this.deps.pairing.pieces(sync);
      if (!pieces?.length) return reject("can't be synced (no map)");
      const window = await this.ahead(request, target, probe, bProbe, claims, {
        native,
        pieces,
      });
      if (!window) return reject(late);
      taken = true;
      return { native, window, pieces };
    } finally {
      // The one taken stays warm where the viewer is, so the switch starts on its data.
      void this.sleep(taken ? KEEP_WARM_MS : 0)
        .then(() =>
          Promise.all(
            claims.map(claim =>
              this.deps.mediaLoad.releaseClaims(claim.sourceId, claim.ownerKey, 'warmup')
            )
          )
        )
        .then(async () => {
          if (!fresh || taken) return;
          await this.deps.mediaLoad.removeStorageWithResult(id, { allowClaims: [] });
        })
        .catch(error => logger.warn('BetterVideo', `Releasing source ${id} failed`, error));
    }
  }

  private async probe(target: PlaybackTarget, ownerKey: string): Promise<ProbeResult | null> {
    const signal = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
    try {
      const admitted = await this.deps.mediaLoad.predownload(target, {
        kind: 'warmup',
        ownerKey,
        rangeStart: 0,
        rangeEnd: HEAD_BYTES,
        ttlMs: 2 * SOURCE_TIMEOUT_MS,
      });
      if (!admitted) return null;
      return await this.deps.audio.probeFile(target, signal);
    } catch (error) {
      logger.debug('BetterVideo', `Source ${target.source.id} not inspected`, error);
      return null;
    }
  }

  /**
   * The file's average bitrate in kbit/s, from its length and runtime; null when either is unknown.
   * `measured` by the file's own length, not the size its provider listed.
   */
  private async bitrateKbps(
    target: PlaybackTarget,
    probe: ProbeResult
  ): Promise<{ kbps: number | null; measured: boolean }> {
    const duration = durationOf(probe);
    const health = await this.deps.mediaLoad
      .getPlaybackHealth(target.source.id, target.filePath)
      .catch(() => null);
    const length = health?.fileLength ?? (target.matchKind === 'movie' ? target.source.size : 0);
    return {
      kbps: duration && length ? (length * 8) / duration / 1000 : null,
      measured: !!health?.fileLength,
    };
  }

  /**
   * Whether the source downloads faster than it plays: warmed where the viewer is, its speed is
   * watched for the whole window, and its average after the swarm is found must beat the file's
   * average rate with a margin. One fast moment is not enough: a burst from a few peers is not a
   * swarm that keeps up. A source fast enough to finish what was asked is judged by how long that
   * took. What was downloaded before says nothing of that, so it is passed over. Time it is held
   * back for the playing file doesn't count.
   */
  private async streams(
    target: PlaybackTarget,
    probe: ProbeResult,
    ownerKey: string,
    position: number,
    wanted: () => boolean
  ): Promise<boolean> {
    const { mediaLoad } = this.deps;
    const { source, filePath } = target;
    if (!Number.isFinite(position)) return false;
    if (await mediaLoad.isFileComplete(source.id, filePath).catch(() => false)) return true;
    const bytes = mediaLoad.getWarmupTargetBytes();
    let from = position;
    const duration = durationOf(probe);
    let length: number | null = (target.matchKind === 'movie' && source.size) || null;
    const claim = async () => {
      const range = await mediaLoad.warmSource(target, bytes, ownerKey, from);
      const progress = async () =>
        range &&
        (await mediaLoad
          .getRangeProgress(source.id, filePath, range.firstPiece, range.lastPiece)
          .catch(() => null));
      const held = await progress();
      return { progress, before: held?.verifiedBytes ?? 0, whole: held?.isComplete ?? false };
    };
    /** The next stretch with something left to download; null when the rest of the file is here. */
    const claimMissing = async () => {
      for (;;) {
        const claimed = await claim();
        if (!claimed.whole || !length || !wanted()) return claimed;
        from += bytes / length;
        if (from >= 1) return null;
      }
    };
    let window = await claimMissing();
    if (!window) return true;
    let watchedMs = 0;
    let pausedMs = 0;
    let fetched = 0;
    const speeds: number[] = [];
    // By the clock: the lookups between two samples take time the source downloads in too
    let sampledAt = this.now();
    while (wanted() && watchedMs < SPEED_WATCH_MS && pausedMs < PAUSED_LIMIT_MS) {
      await this.sleep(SPEED_SAMPLE_MS);
      const health = await mediaLoad.getPlaybackHealth(source.id, filePath).catch(() => null);
      const progress = health && !health.paused ? await window.progress() : null;
      const now = this.now();
      const elapsed = now - sampledAt;
      sampledAt = now;
      if (health?.paused) {
        pausedMs += elapsed;
        continue;
      }
      watchedMs += elapsed;
      if (!health) continue;
      length = health.fileLength ?? length;
      if (watchedMs >= SPEED_SETTLE_MS) speeds.push(health.downloadSpeed);
      if (!progress?.isComplete || !duration || !length) continue;
      // All here: the speed falls to nothing for want of anything to fetch
      fetched += progress.verifiedBytes - window.before;
      const needed = (length / duration) * STREAM_FACTOR;
      if (fetched >= (needed * SPEED_WATCH_MS) / 1000)
        return fetched / (watchedMs / 1000) >= needed;
      from += bytes / length;
      if (from >= 1) return true;
      window = await claimMissing();
      if (!window) return true;
    }
    // Held back all along: what little it downloaded in between is no proof
    if (!wanted() || pausedMs >= PAUSED_LIMIT_MS || speeds.length < 2) return false;
    if (!duration || !length) return false;
    const average = speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length;
    return average >= (length / duration) * STREAM_FACTOR;
  }

  /**
   * Waits until the source can play on for two minutes from where the viewer is, from verified
   * bytes alone; with synced audio, the playing file must hold its audio for as long. Its bytes
   * are claimed as the viewer moves on. Null when time runs out, too little of the title is left,
   * or the file can't show how much time it holds (no index, or an older media-load): only a
   * whole file is enough then.
   */
  private async ahead(
    request: BetterVideoRequest,
    target: PlaybackTarget,
    probe: ProbeResult,
    bProbe: ProbeResult,
    claims: Claims,
    { native, pieces }: Pick<BetterVideoFind, 'native' | 'pieces'>
  ): Promise<BetterVideoFind['window'] | null> {
    const duration = durationOf(probe);
    const bDuration = durationOf(bProbe);
    if (!duration || !bDuration) return null;
    /** The viewer in both files; `end` when too little is left there, `cut` where A has no match. */
    const place = async (): Promise<'cut' | 'end' | { a: number; b: number }> => {
      const b = (await request.position()) * bDuration;
      if (!Number.isFinite(b) || b < 0 || bDuration - b < AHEAD_SECONDS - EPSILON) return 'end';
      const a = pieces ? toVideoTime(pieces, b) : b;
      if (a === null) return 'cut';
      return duration - a < AHEAD_SECONDS - EPSILON ? 'end' : { a, b };
    };
    /** Both files are measured in the playing one's time, which a synced map stretches or cuts. */
    const playing = (a: number) => (pieces ? toPlayingTime(pieces, a) : a);
    const videoEnd = pieces ? Math.min(bDuration, playing(duration)) : duration;
    const enough = (through: number, at: number, end: number) =>
      through - at >= Math.min(AHEAD_SECONDS + HANDOFF_SECONDS, end - at) - EPSILON;
    const started = this.now();
    while (request.wanted() && this.now() - started < AHEAD_TIMEOUT_MS) {
      const here = await place();
      if (here === 'end') return null;
      if (here !== 'cut') {
        const wantedThrough =
          pieces && toVideoTime(pieces, here.b + AHEAD_SECONDS + AHEAD_MARGIN_SECONDS);
        const through = await this.verifiedThrough(
          target,
          here.a,
          duration,
          claims,
          wantedThrough ? wantedThrough - here.a : undefined
        );
        // With its own audio, nothing more is needed from the playing file
        const audioThrough = !native
          ? await this.verifiedThrough(request.b, here.b, bDuration, claims)
          : Infinity;
        if (through === null || audioThrough === null) return null;
        // Judged where the viewer is by now, not where they were when the check began
        const latest = await place();
        if (latest === 'end' || !request.wanted()) return null;
        if (
          latest !== 'cut' &&
          latest.a >= here.a &&
          enough(playing(through), pieces ? latest.b : latest.a, videoEnd) &&
          enough(audioThrough, latest.b, bDuration)
        )
          return {
            startSeconds: here.b,
            endSeconds: pieces
              ? Math.min(audioThrough, playing(through))
              : Math.min(through, bDuration),
          };
      }
      await this.sleep(AHEAD_CHECK_MS);
    }
    return null;
  }

  /**
   * How far (seconds) a file plays from `start` on verified bytes, claiming what the next
   * `ahead` seconds miss. `start` itself when nothing is there yet; null when it can't be known.
   */
  private async verifiedThrough(
    target: PlaybackTarget,
    start: number,
    duration: number,
    claims: Claims,
    ahead = AHEAD_SECONDS + AHEAD_MARGIN_SECONDS
  ): Promise<number | null> {
    const { mediaLoad } = this.deps;
    const { source, filePath } = target;
    if (await mediaLoad.isFileComplete(source.id, filePath).catch(() => false)) return duration;
    let coverage;
    try {
      coverage = await mediaLoad.getTimeCoverage(source.id, filePath, { seconds: start }, ahead);
    } catch (error) {
      // Before 1.7 nothing says how much time the bytes hold; anything else may pass
      return isContractError(error, 'unsupported') ? null : start;
    }
    if (coverage.verifiedThroughSeconds === null && !coverage.ranges.length) return null;
    if (!coverage.covered) {
      const wanted = coverage.ranges.filter(range => range.end > HEADER_BYTES).slice(0, MAX_RANGES);
      const mine = claims.filter(claim => claim.sourceId === source.id);
      const claimed = mine.flatMap(claim => claim.ranges);
      const missing = wanted.some(
        range => !claimed.some(item => item.start <= range.start && item.end >= range.end)
      );
      if (missing) {
        for (const claim of mine) claim.ranges = [];
        for (const [index, range] of wanted.entries()) {
          // One claim holds one range: each has an owner of its own
          const ownerKey = `${claims[0]!.ownerKey}:${index}`;
          let claim = mine.find(item => item.ownerKey === ownerKey);
          if (!claim) claims.push((claim = { sourceId: source.id, ownerKey, ranges: [] }));
          const admitted = await mediaLoad
            .predownload(target, {
              kind: 'warmup',
              ownerKey,
              rangeStart: range.start,
              rangeEnd: range.end,
            })
            .catch(() => false);
          if (admitted) claim.ranges = [range];
        }
      }
    }
    return coverage.verifiedThroughSeconds ?? start;
  }
}
