import type { EntityManager, Repository } from 'typeorm';
import { Between, In } from 'typeorm';

import type { Database } from '@database/database';
import { TVShow } from '@entities/tvshow.entity';
import { WatchEvent } from '@entities/watch-event.entity';

/** A play from the Trakt history, by the title's key here. */
export interface ImportedPlay {
  id: string;
  playableKey: string;
  watchedAt: Date;
  /** Trakt has it because Miauwatch sent it. */
  sent: boolean;
  /** The layout an episode's key follows; null for TMDB's seasons. */
  layout?: { showMediaId: number; version: string | null };
}

/** Reports of one viewing are at most this far apart, and so are the clocks of two servers. */
const SAME_PLAY_MS = 10 * 60_000;

/**
 * Which of a title's viewings recorded here each play is: as many as possible, then the nearest.
 * Both are in order of time, and in the best pairing no two pairs cross.
 */
const pairPlays = (
  plays: ImportedPlay[],
  events: WatchEvent[]
): Array<[ImportedPlay, WatchEvent]> => {
  const gap = (play: number, event: number) =>
    Math.abs(plays[play].watchedAt.getTime() - events[event].watchedAt.getTime());
  // More than all the gaps together, so one more pair always counts for more
  const pairWorth = SAME_PLAY_MS * (plays.length + 2);
  /** What the plays and events from these on can be worth. */
  const best = Array.from({ length: plays.length + 1 }, () =>
    new Array<number>(events.length + 1).fill(0)
  );
  for (let play = plays.length - 1; play >= 0; play--)
    for (let event = events.length - 1; event >= 0; event--) {
      const apart = Math.max(best[play + 1][event], best[play][event + 1]);
      best[play][event] =
        gap(play, event) <= SAME_PLAY_MS
          ? Math.max(apart, best[play + 1][event + 1] + pairWorth - gap(play, event))
          : apart;
    }
  const pairs: Array<[ImportedPlay, WatchEvent]> = [];
  for (let play = 0, event = 0; play < plays.length && event < events.length; ) {
    if (best[play][event] === best[play + 1][event]) play++;
    else if (best[play][event] === best[play][event + 1]) event++;
    else pairs.push([plays[play++], events[event++]]);
  }
  return pairs;
};

const byTime = (a: { watchedAt: Date }, b: { watchedAt: Date }) =>
  a.watchedAt.getTime() - b.watchedAt.getTime();

export class WatchEventRepository {
  private readonly repository: Repository<WatchEvent>;

  constructor(private readonly database: Database) {
    this.repository = database.getRepository(WatchEvent);
  }

  findByUser(userId: string): Promise<WatchEvent[]> {
    return this.repository.find({ where: { userId }, order: { watchedAt: 'ASC', id: 'ASC' } });
  }

  /**
   * Record that the user finished a title, within the transaction that saves it. Finishing it again
   * before half of it could have been watched is the same viewing, such as credits played twice.
   */
  async recordLocal(
    manager: EntityManager,
    userId: string,
    playableKey: string,
    durationSeconds: number,
    watchedAt = new Date()
  ): Promise<void> {
    const events = manager.getRepository(WatchEvent);
    const window = Math.max(SAME_PLAY_MS, (durationSeconds * 1000) / 2);
    const recent = await events.existsBy({
      userId,
      playableKey,
      watchedAt: Between(
        new Date(watchedAt.getTime() - window),
        new Date(watchedAt.getTime() + SAME_PLAY_MS)
      ),
    });
    if (!recent)
      await events.insert({ userId, playableKey, watchedAt, origin: 'local', externalId: null });
  }

  /**
   * Record plays from the Trakt history. One recorded here already gets its Trakt id instead of a
   * second row, and one whose id is known is skipped, so importing again adds nothing. Plays of a
   * show renumbered since their keys were made are left out; returns the ids of those.
   */
  async importPlays(userId: string, plays: ImportedPlay[]): Promise<Set<string>> {
    if (!plays.length) return new Set();
    return this.database.transaction(async manager => {
      const current = await this.withCurrentKeys(manager, plays);
      const events = manager.getRepository(WatchEvent);
      const known = new Set(
        (
          await events.find({
            select: { id: true, externalId: true },
            where: { userId, externalId: In(current.map(play => play.id)) },
          })
        ).map(event => event.externalId)
      );
      const added = new Map<string, ImportedPlay>();
      for (const play of current)
        if (!known.has(play.id) && !added.has(play.id)) added.set(play.id, play);
      const keys = new Set([...added.values()].map(play => play.playableKey));
      // Those of these titles that may turn out to be one of the plays
      const unlinked = (
        await events.find({ where: { userId, origin: 'local', playableKey: In([...keys]) } })
      )
        .filter(event => event.externalId === null)
        .sort(byTime);
      for (const key of keys) {
        const pairs = pairPlays(
          [...added.values()].filter(play => play.playableKey === key).sort(byTime),
          unlinked.filter(event => event.playableKey === key)
        );
        for (const [play, event] of pairs) {
          await events.update(event.id, { externalId: play.id });
          added.delete(play.id);
        }
      }
      const rows = [...added.values()].map(({ id, playableKey, watchedAt, sent }) => ({
        userId,
        playableKey,
        watchedAt,
        origin: sent ? ('local' as const) : ('trakt' as const),
        externalId: id,
      }));
      for (let start = 0; start < rows.length; start += 200)
        await events.insert(rows.slice(start, start + 200));
      const recorded = new Set(current);
      return new Set(plays.filter(play => !recorded.has(play)).map(play => play.id));
    });
  }

  /** The plays whose show still has the layout their keys follow. */
  private async withCurrentKeys(
    manager: EntityManager,
    plays: ImportedPlay[]
  ): Promise<ImportedPlay[]> {
    const showIds = new Set(plays.flatMap(({ layout }) => layout?.showMediaId ?? []));
    const shows = await manager.getRepository(TVShow).find({
      select: { id: true, mediaId: true, seasonLayoutVersion: true },
      where: { mediaId: In([...showIds]) },
    });
    const versions = new Map(shows.map(show => [show.mediaId, show.seasonLayoutVersion]));
    return plays.filter(
      ({ layout }) => !layout || (versions.get(layout.showMediaId) || null) === layout.version
    );
  }
}
