import { logger } from '@logger';

import type { PlaybackGrant } from '@entities/playback-grant.entity';
import { playableFromKey, type PlayableRef } from '@mytypes/playable.types';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import type {
  PlayablePreparationService,
  PlaybackPreferences,
} from '@services/preload/playable-preparation.service';
import { probedLanguages } from '@utils/stream-language.util';

import { type AudioHuntBudget, type AudioHuntService, audioVerdict } from './audio-hunt.service';
import type { AudioPlaybackService } from './audio-playback.service';
import type { PlaybackTarget } from './playback-target';
import type { TvRemuxService } from './tv-remux.service';

/**
 * Looking for the next episode in the viewer's language: every source, one after another, until
 * one is confirmed to have it. The hour bounds a search nobody is waiting on any more.
 */
export const NEXT_EPISODE_HUNT: AudioHuntBudget = {
  concurrency: 3,
  maxSources: Number.POSITIVE_INFINITY,
  timeoutMs: 60 * 60_000,
};

/** What the viewer's player hears once the next episode's download has its source. */
export interface NextEpisodePrefetchEvent {
  userId: string;
  sessionId?: string;
  playable: PlayableRef;
  /** `ready`: downloading on `sourceId`. `exhausted`: no source of the episode plays. */
  state: 'exhausted' | 'ready';
  sourceId?: number;
  /** The language asked for, and whether the source's file is confirmed to have it. */
  audioLanguage?: string;
  hasAudioLanguage?: boolean;
}

/** The prepared session a prefetch was asked for: who prepared it, and how. */
export interface PreparedNextEpisode {
  userId: string;
  sessionId?: string;
  playable: PlayableRef;
  preferences: PlaybackPreferences;
}

export interface NextEpisodePrefetchDependencies {
  sessions: {
    /** The prepared (deferred) session a streaming key belongs to, while it lives. */
    preparedSession(streamingKey: string): PreparedNextEpisode | null;
    /** The source the episode is downloading on, so its session opens on it. */
    notePrefetched(userId: string, playableKey: string, sourceId: number): void;
  };
  /** The grant's own file; null when its source cannot play (a fake, or the episode isn't in it). */
  resolveGrant(grant: PlaybackGrant): Promise<PlaybackTarget | null>;
  preparation: Pick<PlayablePreparationService, 'prepare'>;
  downloads: Pick<MediaLoadClientService, 'predownload' | 'releaseClaims'>;
  audioHunt?: Pick<AudioHuntService, 'hunt'>;
  audio?: Pick<AudioPlaybackService, 'knownProbe'>;
  remux?: Pick<TvRemuxService, 'requestWhenDownloaded'>;
  /** How long a finished prefetch keeps answering for its episode: a streaming key's lifetime. */
  ttlMs: number;
}

interface PrefetchJob {
  key: string;
  userId: string;
  sessionId?: string;
  playable: PlayableRef;
  playableKey: string;
  preferences: PlaybackPreferences;
  /** The TV asked for the episode's remux once downloaded. */
  remux: boolean;
  expiresAt: number;
  /** The file being downloaded. */
  downloading?: PlaybackTarget;
  done: Promise<void>;
}

/**
 * Downloads the episode after the one being watched, from the moment the player asks for it.
 * The server owns the choice of source: when the prepared one cannot play, or lacks the viewer's
 * audio language, it keeps looking until it finds one that does or runs out of sources, and
 * tells the player over the realtime socket. Asking again for the same episode joins the
 * download already under way.
 */
export class NextEpisodePrefetchService {
  private readonly jobs = new Map<string, PrefetchJob>();
  private readonly listeners = new Set<(event: NextEpisodePrefetchEvent) => void>();

  constructor(private readonly deps: NextEpisodePrefetchDependencies) {}

  onChange(listener: (event: NextEpisodePrefetchEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Start downloading the episode a prepared session's grant is for. Idempotent: the same
   * viewer's episode in the same language joins the prefetch already started; another language
   * replaces it.
   */
  start(grant: PlaybackGrant, streamingKey: string, options: { remux?: boolean } = {}): void {
    const now = Date.now();
    for (const [key, job] of this.jobs) if (job.expiresAt <= now) this.jobs.delete(key);
    const prepared = this.deps.sessions.preparedSession(streamingKey);
    const preferences: PlaybackPreferences = prepared?.preferences ?? {
      // The prepared session is gone (a restart): what any client plays, in no particular language.
      quality: 'auto',
      allowHevc: false,
    };
    const key = `${grant.userId}:${grant.playableKey}`;
    const running = this.jobs.get(key);
    // A prepared session gone since (a source judged fake fails it over) says nothing about the
    // language: the prefetch under way stands.
    if (running && (!prepared || running.preferences.audioLanguage === preferences.audioLanguage)) {
      if (options.remux && !running.remux) {
        running.remux = true;
        if (running.downloading) this.deps.remux?.requestWhenDownloaded(running.downloading);
      }
      return;
    }
    const playable = prepared?.playable ?? playableFromKey(grant.playableKey);
    if (playable?.kind !== 'episode') return;
    const job: PrefetchJob = {
      key,
      userId: grant.userId,
      ...(prepared?.sessionId ? { sessionId: prepared.sessionId } : {}),
      playable,
      playableKey: grant.playableKey,
      preferences,
      remux: options.remux === true,
      expiresAt: now + this.deps.ttlMs,
      // The replaced prefetch's download is handed over, released once another source is chosen.
      ...(running?.downloading ? { downloading: running.downloading } : {}),
      done: Promise.resolve(),
    };
    this.jobs.set(key, job);
    job.done = this.run(job, grant).catch(error =>
      logger.warn('NextEpisodePrefetch', `Prefetching ${grant.playableKey} failed`, error)
    );
  }

  private current(job: PrefetchJob): boolean {
    return this.jobs.get(job.key) === job && Date.now() < job.expiresAt;
  }

  private async run(job: PrefetchJob, grant: PlaybackGrant): Promise<void> {
    const language = job.preferences.audioLanguage;
    // The prepared source only had its file list checked now; download it while it plays.
    let target = await this.deps.resolveGrant(grant).catch(() => null);
    if (!target) target = await this.firstPlayable(job, [grant.sourceId]);
    if (!this.current(job)) return;
    if (!target) {
      this.emit(job, { state: 'exhausted' });
      return;
    }
    await this.download(job, target);
    if (!language) {
      this.emit(job, { state: 'ready', sourceId: target.source.id });
      return;
    }
    // The file's own probe decides: a season pack's languages merge every episode's.
    const known = await this.deps.audio?.knownProbe(target).catch(() => null);
    if (known && audioVerdict(probedLanguages(known).audio, language) === 'has') {
      this.emit(job, { state: 'ready', sourceId: target.source.id, hasAudioLanguage: true });
      return;
    }
    const found = this.deps.audioHunt
      ? await this.deps.audioHunt.hunt({
          key: `next:${job.key}:${language}:${job.preferences.allowHevc ? 'hevc' : 'avc'}`,
          playable: job.playable,
          preferences: { ...job.preferences, audioLanguage: language },
          budget: NEXT_EPISODE_HUNT,
          wanted: () => this.current(job),
        })
      : null;
    if (!this.current(job)) return;
    if (found && found.id !== target.source.id) {
      const prepared = await this.deps.preparation.prepare(job.playable, {
        through: 'warm',
        resolveOnly: true,
        sourceId: found.id,
        preferences: job.preferences,
        workClass: 'background',
      });
      if (!this.current(job)) return;
      if (prepared.target?.source.id === found.id) {
        logger.info(
          'NextEpisodePrefetch',
          `${job.playableKey}: source ${found.id} has ${language} audio; downloading it instead of ${target.source.id}`
        );
        target = prepared.target;
        await this.download(job, target);
      }
    }
    this.emit(job, {
      state: 'ready',
      sourceId: target.source.id,
      hasAudioLanguage: found?.id === target.source.id,
    });
  }

  /** The best source that plays, after `avoid`; null once every source was ruled out. */
  private async firstPlayable(job: PrefetchJob, avoid: number[]): Promise<PlaybackTarget | null> {
    while (this.current(job)) {
      const prepared = await this.deps.preparation.prepare(job.playable, {
        through: 'warm',
        resolveOnly: true,
        avoidSourceIds: avoid,
        preferences: job.preferences,
        workClass: 'background',
      });
      if (prepared.target) return prepared.target;
      // Each round rules one more source out, so the search ends.
      if (!prepared.source || prepared.exhausted || avoid.includes(prepared.source.id)) return null;
      logger.info(
        'NextEpisodePrefetch',
        `${job.playableKey}: source ${prepared.source.id} cannot play; trying the next one`
      );
      avoid.push(prepared.source.id);
    }
    return null;
  }

  /** Download `target` for the episode, releasing the source downloaded before it. */
  private async download(job: PrefetchJob, target: PlaybackTarget): Promise<void> {
    const ownerKey = `next:${job.userId}:${job.playableKey}`;
    const previous = job.downloading;
    job.downloading = target;
    if (previous && previous.source.id !== target.source.id)
      await this.deps.downloads
        .releaseClaims(previous.source.id, ownerKey, 'prefetch')
        .catch(error =>
          logger.debug('NextEpisodePrefetch', `Releasing source ${previous.source.id}`, error)
        );
    this.deps.sessions.notePrefetched(job.userId, job.playableKey, target.source.id);
    // Best effort: playback itself retries a source that cannot start downloading now.
    void this.deps.downloads
      .predownload(target, { kind: 'prefetch', ownerKey })
      .catch(error => logger.warn('NextEpisodePrefetch', 'Next-episode prefetch failed', error));
    if (job.remux) this.deps.remux?.requestWhenDownloaded(target);
  }

  private emit(
    job: PrefetchJob,
    outcome: Pick<NextEpisodePrefetchEvent, 'hasAudioLanguage' | 'sourceId' | 'state'>
  ): void {
    const language = job.preferences.audioLanguage;
    const event: NextEpisodePrefetchEvent = {
      userId: job.userId,
      ...(job.sessionId ? { sessionId: job.sessionId } : {}),
      playable: job.playable,
      ...outcome,
      ...(language ? { audioLanguage: language } : {}),
    };
    logger.info(
      'NextEpisodePrefetch',
      outcome.state === 'exhausted'
        ? `${job.playableKey}: no source plays`
        : `${job.playableKey}: downloading source ${outcome.sourceId}${language ? ` (${language} ${outcome.hasAudioLanguage ? 'confirmed' : 'not confirmed'})` : ''}`
    );
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        logger.warn('NextEpisodePrefetch', 'Listener failed', error);
      }
    }
  }
}
