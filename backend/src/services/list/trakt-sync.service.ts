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

import type { ListClientService } from './list-client.service';

const PLAYS_PER_REQUEST = 500;
/** What was asked for takes the list service a few seconds to exchange with Trakt. */
const EXCHANGE_MS = 15_000;

type ShowRefresher = (showMediaId: number) => ReturnType<MediaService['getTVShowByMediaId']>;

/**
 * Takes over what the list service brings from Trakt: plays into the watch history, watchlist
 * changes into the local watchlist.
 */
export class TraktSyncService {
  private readonly listeners = new Set<(userId: string) => void>();

  constructor(
    private readonly lists: Pick<
      ListClientService,
      'acknowledgeTraktPlays' | 'getTraktConnections' | 'getTraktPlays' | 'isReady'
    >,
    private readonly watchlists: Pick<ListService, 'mergeTraktWatchlist'>,
    private readonly events: Pick<WatchEventRepository, 'importPlays'>,
    private readonly numbering: Pick<EpisodeNumberingService, 'importRef' | 'layoutVersion'>,
    private readonly shows: Pick<MediaService, 'getTVShowByMediaId'>,
    private readonly jobs?: Pick<BackgroundJobService, 'enqueueBestEffort'>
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
    this.jobs?.enqueueBestEffort({
      type: 'trakt.sync',
      dedupeKey: `trakt:${userId ?? 'all'}`,
      payload: userId ? { subjectId: userId } : {},
      options: { priority: 60, runAfter: new Date(Date.now() + EXCHANGE_MS) },
    });
  }

  /** Take over what there is, of one user or everyone. One user's failure doesn't stop the others. */
  async sync(subjectId?: string): Promise<void> {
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
      const steps = [
        connection.hasPlays && (() => this.importPlays(userId, changed)),
        connection.syncWatchlist && (() => this.watchlists.mergeTraktWatchlist(userId, changed)),
      ];
      for (const step of steps) {
        if (!step) continue;
        try {
          await step();
        } catch (error) {
          logger.warn('Trakt', `Could not synchronize user ${userId}; trying again later`, error);
        }
      }
      if (subjectId && !told) changed();
    }
  }

  /**
   * Plays of an episode whose number can't be told now stay with the list service, and are read
   * again next time; the others of the same batch are recorded, which twice adds nothing.
   */
  private async importPlays(userId: string, changed: () => void): Promise<void> {
    const refresh = this.showRefresher();
    for (;;) {
      const { plays, through } = await this.lists.getTraktPlays(userId, PLAYS_PER_REQUEST);
      if (!plays.length) return;
      const imported = await Promise.allSettled(plays.map(play => this.localPlay(play, refresh)));
      const recorded = await this.events.importPlays(
        userId,
        imported.flatMap(play => (play.status === 'fulfilled' && play.value ? [play.value] : []))
      );
      changed();
      const failed = imported.find(play => play.status === 'rejected');
      if (failed) throw failed.reason;
      if (!recorded) throw new Error('A show was renumbered while its plays were taken over');
      await this.lists.acknowledgeTraktPlays(userId, through);
    }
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
