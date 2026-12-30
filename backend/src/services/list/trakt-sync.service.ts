import { logger } from '@logger';
import type { TraktPlay } from '@miauwatch/service-contracts';

import { playableKey } from '@mytypes/playable.types';
import type { ImportedPlay, WatchEventRepository } from '@repositories/watch-event.repository';
import type { BackgroundJobService } from '@services/background-job/background-job.service';
import {
  type EpisodeNumberingService,
  StaleLayoutError,
} from '@services/media/episode-numbering.service';
import type { ListService } from '@services/media/list.service';
import type { MediaService } from '@services/media/media.service';
import type { NotificationService } from '@services/notifications/notification.service';

import type { ListClientService } from './list-client.service';

const PLAYS_PER_REQUEST = 500;
/** What was asked for takes the list service a few seconds to exchange with Trakt. */
const EXCHANGE_MS = 15_000;
/** A long history takes minutes; what comes later is taken over when it is next due. */
const MAX_ATTEMPTS = 20;

type ShowRefresher = (showMediaId: number) => ReturnType<MediaService['getTVShowByMediaId']>;

/**
 * Takes over what the list service brings from Trakt: plays into the watch history, watchlist
 * changes into the local watchlist. Users whose connection was lost are told.
 */
export class TraktSyncService {
  private readonly listeners = new Set<(userId: string) => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly lists: Pick<
      ListClientService,
      'acknowledgeTraktPlays' | 'getTraktConnections' | 'getTraktPlays' | 'isReady'
    >,
    private readonly watchlists: Pick<ListService, 'mergeTraktWatchlist'>,
    private readonly events: Pick<WatchEventRepository, 'importPlays'>,
    private readonly numbering: Pick<EpisodeNumberingService, 'importRef' | 'layoutVersion'>,
    private readonly shows: Pick<MediaService, 'getTVShowByMediaId'>,
    private readonly notifications: Pick<NotificationService, 'traktConnectionLost'>,
    /** Null while nobody runs background jobs. */
    private readonly jobs: Pick<BackgroundJobService, 'enqueueBestEffort'> | null
  ) {}

  /**
   * Hear when a user's history or watchlist changed, or a sync asked for them ended: it may have
   * changed what the list service answers, such as resume positions. Returns how to stop.
   */
  onSynced(listener: (userId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Take over the changes of a user, or everyone, soon instead of when they are next due. */
  request(userId?: string): void {
    this.schedule(userId);
  }

  private schedule(userId?: string, attempt = 0): void {
    const dedupeKey = `trakt:${userId ?? 'all'}${attempt ? `:${attempt}` : ''}`;
    if (this.jobs) {
      this.jobs.enqueueBestEffort({
        type: 'trakt.sync',
        dedupeKey,
        payload: { ...(userId && { subjectId: userId }), ...(attempt && { attempt }) },
        options: { priority: 60, runAfter: new Date(Date.now() + EXCHANGE_MS) },
      });
      return;
    }
    // Without background tasks nobody runs jobs, but this was asked for
    if (this.timers.has(dedupeKey)) return;
    const timer = setTimeout(() => {
      this.timers.delete(dedupeKey);
      void this.sync(userId, attempt).catch(error =>
        logger.warn('Trakt', 'Could not synchronize', error)
      );
    }, EXCHANGE_MS);
    timer.unref();
    this.timers.set(dedupeKey, timer);
  }

  /**
   * Take over what there is, of one user or everyone. One user's failure doesn't stop the others.
   * While Trakt's history is still being read for the one user, it looks again a little later.
   */
  async sync(subjectId?: string, attempt = 0): Promise<void> {
    if (!this.lists.isReady()) return;
    const connections = await this.lists.getTraktConnections();
    for (const connection of connections ?? []) {
      const userId = connection.subjectId;
      if (subjectId && userId !== subjectId) continue;
      let told = false;
      const changed = () => {
        told = true;
        for (const listener of this.listeners) listener(userId);
      };
      const { lostAt } = connection;
      const steps = [
        lostAt && (() => this.notifications.traktConnectionLost(userId, lostAt)),
        connection.hasPlays && (() => this.importPlays(userId, changed)),
        // Read from Trakt by the call itself, so once is enough
        connection.syncWatchlist &&
          !attempt &&
          (() => this.watchlists.mergeTraktWatchlist(userId, changed)),
      ];
      for (const step of steps) {
        if (!step) continue;
        try {
          await step();
        } catch (error) {
          logger.warn('Trakt', `Could not synchronize user ${userId}; trying again later`, error);
        }
      }
      if (!subjectId) continue;
      if (connection.importing && attempt < MAX_ATTEMPTS) this.schedule(userId, attempt + 1);
      else if (!told) changed();
    }
  }

  /**
   * Plays of an episode whose number can't be told now stay with the list service, and are read
   * again next time; the others are recorded, which twice adds nothing.
   */
  private async importPlays(userId: string, changed: () => void): Promise<void> {
    const refresh = this.showRefresher();
    const failures: unknown[] = [];
    for (let after = 0; ; ) {
      const read = () => this.lists.getTraktPlays(userId, after, PLAYS_PER_REQUEST);
      const plays = await read();
      if (!plays.length) break;
      const translations = await Promise.allSettled(
        plays.map(play => this.localPlay(play, refresh))
      );
      // That can take a while: what was dropped since, as the user no longer imports, isn't recorded
      const left = new Set((await read()).map(({ seq }) => seq));
      after = plays.at(-1)!.seq;
      const translated = translations.filter((_, index) => left.has(plays[index].seq));
      const local = translated.flatMap(play =>
        play.status === 'fulfilled' && play.value ? [play.value] : []
      );
      const leftOut = await this.events.importPlays(userId, local);
      if (local.length > leftOut.size) changed();
      if (leftOut.size)
        failures.push(new Error('A show was renumbered while its plays were taken over'));
      for (const play of translated) if (play.status === 'rejected') failures.push(play.reason);
      const done = plays.filter(
        ({ id, seq }, index) =>
          left.has(seq) && translations[index].status === 'fulfilled' && !leftOut.has(id)
      );
      if (done.length)
        await this.lists.acknowledgeTraktPlays(
          userId,
          done.map(({ seq }) => seq)
        );
    }
    if (failures.length) throw failures[0];
  }

  /** Brings a show to the catalog's numbering, once for all its plays. */
  private showRefresher(): ShowRefresher {
    const refreshes = new Map<number, ReturnType<ShowRefresher>>();
    return showMediaId => {
      const refresh = refreshes.get(showMediaId) ?? this.shows.getTVShowByMediaId(showMediaId);
      refreshes.set(showMediaId, refresh);
      return refresh;
    };
  }

  /**
   * Null for an episode the catalog numbers otherwise and has no counterpart for, or of a show it
   * no longer has. Rejects when its number can't be told now.
   */
  private async localPlay(play: TraktPlay, refresh: ShowRefresher): Promise<ImportedPlay | null> {
    try {
      return await this.translate(play);
    } catch (error) {
      if (!(error instanceof StaleLayoutError) || play.playable.kind !== 'episode') throw error;
      const show = await refresh(play.playable.showMediaId);
      return this.translate(play).catch((again: unknown) => {
        // Of a show the catalog has, the numbering is only being replaced
        if (again instanceof StaleLayoutError && !show) return null;
        throw again;
      });
    }
  }

  private async translate({
    id,
    playable,
    watchedAt,
    sent,
  }: TraktPlay): Promise<ImportedPlay | null> {
    // Read first: a show renumbered from here on is noticed when the play is recorded
    const layout =
      playable.kind === 'episode'
        ? {
            showMediaId: playable.showMediaId,
            version: await this.numbering.layoutVersion(playable.showMediaId),
          }
        : undefined;
    const local = await this.numbering.importRef(playable);
    return (
      local && {
        id,
        playableKey: playableKey(local),
        watchedAt: new Date(watchedAt),
        sent,
        layout,
      }
    );
  }
}
