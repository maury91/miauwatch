import { logger } from '@logger';
import { raceClaimKey, type WarmupResult } from '@miauwatch/service-contracts';

import type { ContentSource } from '@entities/content-source.entity';
import { ErrorWithStatus } from '@errors/error-with-status.error';
import type {
  LinkOptions,
  MediaLoadClientService,
} from '@services/media-load/media-load-client.service';
import type { PlaybackTarget } from '@services/playback/playback-target';
import { isHttpSource } from '@services/source/source-transport';

export type RaceDriver = Pick<
  MediaLoadClientService,
  'getPlaybackHealth' | 'getRangeProgress' | 'releaseClaims' | 'warmSource'
>;

export interface RaceOptions {
  /** How many sources download at once; each gets an equal share of the download limit. */
  size: number;
  driver: RaceDriver;
  /** The next source to try, best first; undefined when there are no more. */
  next: (signal: AbortSignal) => Promise<ContentSource | undefined>;
  /** The file a source plays. A source that has none, or can't be opened, leaves the race. */
  targetOf: (source: ContentSource, options?: LinkOptions) => Promise<PlaybackTarget | null>;
  /**
   * Takes back a source whose host refused its link, for `next` to give once the others ran out:
   * only then is its provider asked for another link, which takes seconds and often brings the
   * same one. Without it the link is asked for at once.
   */
  later?: (source: ContentSource) => void;
  runtimeSeconds: number;
  /** What the winner goes on downloading before anyone reads it. */
  targetBytes: number;
  startFraction?: number;
  /** Holds the winner's download once the race is over. */
  ownerKey: string;
  signal?: AbortSignal;
  /** Set for a start that plays the first direct link that works, and races on behind it. */
  firstLink?: FirstLinkOptions;
}

export interface FirstLinkOptions {
  /** A link plays already, from this race or from another of the same start. */
  playing: () => boolean;
  /** Count this race among those holding a source under `RaceOptions.ownerKey`, which they share. */
  hold: (source: ContentSource) => void;
  /** Take it out again; false when another race still holds the source, so its claim must stay. */
  letGo: (source: ContentSource) => boolean;
  /** Plays a link, held under the race's `ownerKey` by then; false when another one plays. */
  play: (target: PlaybackTarget) => boolean;
  /** Whether a link's file can be played for now and replaced later. */
  accepts: (target: PlaybackTarget) => boolean;
  /** Whether a source is worth moving to from the one that plays; the others leave the race. */
  worthwhile: (source: ContentSource) => boolean;
  /** Holds the winner once a link plays, instead of `ownerKey`. */
  ownerKey: string;
}

/** How a source did, for the diagnostics. */
export interface RaceStanding {
  sourceId: number;
  /** Seconds of the title it downloads per second: its share of the file, not its bytes. */
  speed: number;
  /** Seconds of the title it has. */
  seconds: number;
}

export interface RaceResult {
  target?: PlaybackTarget;
  standings: RaceStanding[];
  /** Sources that could not be opened or sent nothing. */
  dropped: number[];
}

interface Racer {
  source: ContentSource;
  target: PlaybackTarget;
  range: WarmupResult;
  length: number;
  /** When `before` was read: its speed is timed from there. */
  timedFrom: number;
  /** Bytes its download had when it entered: only what comes after counts as speed. */
  before: number;
  /** What it held of the opening when it entered. */
  headStart: number;
  gained: number;
  gainedAt: number;
  /** Its opening is stored and checked: it can play now. */
  crossed: boolean;
  /** Whether the engine counts its download's bytes: once it stops, the download has ended. */
  counted: boolean;
  /** Its download ended without its opening: a host can refuse a link after checking it. */
  ended: boolean;
}

/** The opening a source must have stored and checked for the race to end, in seconds of it. */
const FINISH_SECONDS = 6;
/** The smallest opening: a player reads a file's header and index before its first picture. */
const MIN_OPENING_BYTES = 4 * 1024 * 1024;
/** How long the race lasts when no source gets there, once any of them delivers. */
const RACE_MS = 10_000;
/** How long it lasts when none delivers: a cold torrent can take most of this to open. */
const SILENT_RACE_MS = 25_000;
/** How long it goes on behind a link that plays: nobody waits, and torrents take a while. */
const BEHIND_RACE_MS = 25_000;
/**
 * An open source that sends nothing for this long gives its place to the next. One still opening
 * keeps it: starting another torrent beside it takes connections from every torrent in the race.
 */
const STALLED_MS = 6_000;
/** The same for a torrent, which first has to connect to peers: through a VPN, up to 12 s. */
const STALLED_TORRENT_MS = 12_000;
/** Bits per second of the leanest file that can be the whole title. */
const MIN_BITRATE = 100_000;
const POLL_MS = 200;
/** A source is timed for at least this long, so a first burst doesn't pass for its speed. */
const MIN_TIMED_MS = 1_000;

/**
 * Download the same seconds of several sources at once, each held to the same speed, until one has
 * them. That is the one filling its own file fastest, in share of the file per second: a large
 * file needs more bytes for the same seconds. The others are let go.
 */
export async function raceSources(options: RaceOptions): Promise<RaceResult> {
  const { driver, size, targetOf, targetBytes, startFraction, ownerKey, runtimeSeconds } = options;
  const raceKey = raceClaimKey(size, crypto.randomUUID());
  const over = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, over.signal]) : over.signal;
  const racers = new Map<number, Racer>();
  const dropped: number[] = [];
  /** Sources that left without failing: one that plays, or no better than the one that does. */
  const excused = new Set<number>();
  /** Sources whose link was refused: the next time they enter, it is renewed. */
  const refused = new Set<number>();
  let startedAt = Date.now();
  let behind = false;

  const release = (sourceId: number) =>
    driver
      .releaseClaims(sourceId, raceKey, 'warmup')
      .catch(error => logger.warn('SourceRace', `Failed to release source ${sourceId}`, error));

  const enter = async (source: ContentSource): Promise<void> => {
    const link = { renewLink: !options.later || refused.has(source.id) };
    const target = await targetOf(source, link);
    if (!target) throw new Error('No file to play');
    if (signal.aborted) return;
    try {
      const warm = (bytes: number) =>
        driver.warmSource(target, bytes, raceKey, startFraction ?? 0, link);
      let range = await warm(MIN_OPENING_BYTES);
      const [health, progress] = await Promise.all([
        driver.getPlaybackHealth(source.id, target.filePath),
        driver
          .getRangeProgress(source.id, range.filePath, range.firstPiece, range.lastPiece)
          .catch(() => null),
      ]);
      const timedFrom = Date.now();
      signal.throwIfAborted();
      const length = health?.fileLength || source.size;
      if (!(length > 0)) throw new Error('Unknown file length');
      // Too small for its running time: a trailer, a sample or an error page, done in no time
      if ((length * 8) / runtimeSeconds < MIN_BITRATE)
        throw new Error('Too small to be the whole title');
      // The same seconds of every file, so all of them run the same distance
      const opening = Math.min(targetBytes, Math.ceil((length / runtimeSeconds) * FINISH_SECONDS));
      if (opening > MIN_OPENING_BYTES) range = await warm(opening);
      signal.throwIfAborted();
      const now = Date.now();
      racers.set(source.id, {
        source,
        target,
        range,
        length,
        timedFrom,
        before: health?.downloadedBytes ?? 0,
        headStart: progress?.verifiedBytes ?? 0,
        gained: 0,
        gainedAt: now,
        crossed: opening <= MIN_OPENING_BYTES && (progress?.isComplete ?? false),
        counted: health?.downloadedBytes !== undefined,
        ended: false,
      });
    } catch (error) {
      // Its claim was made after the race let everyone go, or it never became a racer.
      void release(source.id);
      throw error;
    }
  };

  const measure = async (racer: Racer): Promise<void> => {
    const { source, target, range } = racer;
    const [health, progress] = await Promise.all([
      driver.getPlaybackHealth(source.id, target.filePath).catch(() => null),
      driver
        .getRangeProgress(source.id, range.filePath, range.firstPiece, range.lastPiece)
        .catch(() => null),
    ]);
    // Unfinished pieces count as speed, but only a checked opening can play. An engine that
    // doesn't count them tells the speed by the opening alone.
    const gained =
      health?.downloadedBytes !== undefined
        ? health.downloadedBytes - racer.before
        : (progress?.verifiedBytes ?? 0) - racer.headStart;
    if (gained > racer.gained) {
      racer.gained = gained;
      racer.gainedAt = Date.now();
    }
    racer.crossed ||= progress?.isComplete ?? false;
    if (health?.downloadedBytes !== undefined) racer.counted = true;
    else if (health && progress && racer.counted && !racer.crossed) racer.ended = true;
  };

  const secondsOf = (racer: Racer) =>
    ((racer.headStart + racer.gained) / racer.length) * runtimeSeconds;
  const speedOf = (racer: Racer) =>
    ((racer.gained / racer.length) * runtimeSeconds) /
    (Math.max(Date.now() - racer.timedFrom, MIN_TIMED_MS) / 1000);

  /** One place in the race: a source that drops out is replaced by the next one. */
  const place = async (): Promise<void> => {
    while (!signal.aborted) {
      const source = await options.next(signal);
      if (!source || signal.aborted) return;
      const entered = await enter(source).then(
        () => true,
        error => {
          logger.debug('SourceRace', `Source ${source.id} left the race`, error);
          return isRefusedLink(error) && !refused.has(source.id) ? null : false;
        }
      );
      if (entered === null && options.later) {
        refused.add(source.id);
        options.later(source);
        continue;
      }
      while (entered && !signal.aborted) {
        const racer = racers.get(source.id);
        if (!racer) break;
        const patience = isHttpSource(source) ? STALLED_MS : STALLED_TORRENT_MS;
        if (racer.ended || (!racer.crossed && Date.now() - racer.gainedAt >= patience)) {
          racers.delete(source.id);
          void release(source.id);
          break;
        }
        await pause(POLL_MS, signal);
      }
      if (!signal.aborted && !racers.has(source.id) && !excused.has(source.id))
        dropped.push(source.id);
    }
  };

  const excuse = (racer: Racer) => {
    excused.add(racer.source.id);
    racers.delete(racer.source.id);
    void release(racer.source.id);
  };

  /**
   * Claim a source for the start, before the race's own claim goes; dropped unless `taken` keeps
   * it. Another race of the same start may hold it too: the last one to let go drops the claim.
   */
  const claimFor = async (
    key: string,
    { target }: Racer,
    taken: () => boolean = () => true
  ): Promise<void> => {
    const { source } = target;
    const shared = key === ownerKey ? options.firstLink : undefined;
    shared?.hold(source);
    let kept = false;
    try {
      await driver.warmSource(target, targetBytes, key, startFraction ?? 0);
      options.signal?.throwIfAborted();
      kept = taken();
    } finally {
      if (!kept && (shared?.letGo(source) ?? true))
        void driver.releaseClaims(source.id, key, 'warmup').catch(() => undefined);
    }
  };

  /** Play a link as soon as it proves to arrive faster than it plays, or go on behind one. */
  const playFirstLink = async (first: FirstLinkOptions, fastest: Racer[]): Promise<void> => {
    if (!first.playing()) {
      const link = fastest.find(
        racer =>
          isHttpSource(racer.source) &&
          first.accepts(racer.target) &&
          (racer.crossed ||
            ((racer.gained / racer.length) * runtimeSeconds >= 1 && speedOf(racer) >= 1))
      );
      if (link) {
        await claimFor(ownerKey, link, () => first.play(link.target));
        excuse(link);
      }
    }
    if (!first.playing()) return;
    if (!behind) startedAt = Date.now();
    behind = true;
    for (const racer of [...racers.values()]) if (!first.worthwhile(racer.source)) excuse(racer);
  };

  let winner: Racer | undefined;
  try {
    let open = size;
    for (let index = 0; index < size; index++)
      void place()
        .catch(error => logger.warn('SourceRace', 'A place in the race failed', error))
        .finally(() => open--);
    const byFastest = () =>
      [...racers.values()].sort(
        (a, b) => speedOf(b) - speedOf(a) || Number(b.crossed) - Number(a.crossed)
      );
    for (;;) {
      await pause(POLL_MS, signal);
      options.signal?.throwIfAborted();
      await Promise.all([...racers.values()].map(measure));
      options.signal?.throwIfAborted();
      if (options.firstLink)
        await playFirstLink(options.firstLink, byFastest()).catch(error => {
          options.signal?.throwIfAborted();
          logger.debug('SourceRace', 'A direct link could not be played first', error);
        });
      const finished = [...racers.values()].some(racer => racer.crossed);
      const delivering = [...racers.values()].some(racer => racer.gained > 0);
      const outOfTime =
        Date.now() - startedAt >= (behind ? BEHIND_RACE_MS : delivering ? RACE_MS : SILENT_RACE_MS);
      if (finished || outOfTime || (open === 0 && !racers.size)) {
        const fastest = byFastest();
        winner = fastest.find(racer => racer.crossed) ?? fastest.find(racer => racer.gained > 0);
        break;
      }
    }
    const standings = byFastest().map(racer => ({
      sourceId: racer.source.id,
      speed: Math.round(speedOf(racer) * 100) / 100,
      seconds: Math.round(secondsOf(racer) * 10) / 10,
    }));
    if (winner) {
      // Its own claim, with no speed limit, before the race's goes: it never stops downloading.
      await claimFor((behind && options.firstLink?.ownerKey) || ownerKey, winner);
    }
    return { ...(winner ? { target: winner.target } : {}), standings, dropped };
  } finally {
    over.abort();
    for (const sourceId of racers.keys()) void release(sourceId);
  }
}

const isRefusedLink = (error: unknown) =>
  error instanceof ErrorWithStatus && error.status === 'source_link_expired';

/** Wait, or less when the race ends. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}
