import { logger } from '@logger';
import { type EntityManager, In, IsNull, Not } from 'typeorm';

import type { Database } from '@database/database';
import type { ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { User } from '@entities/user.entity';
import type { NotifiedTitle } from '@mytypes/notification.types';
import type { NotificationService } from '@services/notifications/notification.service';

import { finishedAt, type LibraryViewService } from './library-view.service';
import { clientState, type ProfileLibraryService } from './profile-library.service';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LibraryCleanupServiceOptions {
  db: Pick<Database, 'getRepository'>;
  view: Pick<LibraryViewService, 'finishedBefore'>;
  service: Pick<ProfileLibraryService, 'removeItems'>;
  notifications: Pick<NotificationService, 'libraryCleaned'>;
  now?: () => number;
}

/**
 * Stops keeping what profiles watched, for those that chose so. Only the profile's own copy goes:
 * the file stays while someone else keeps it.
 */
export class LibraryCleanupService {
  constructor(private readonly options: LibraryCleanupServiceOptions) {}

  async cleanUp(): Promise<void> {
    const { db, now = Date.now } = this.options;
    const users = await db.getRepository(User).find({
      select: { id: true, libraryCleanupDays: true },
      where: { status: 'active', libraryCleanupDays: Not(IsNull()) },
    });
    for (const { id, libraryCleanupDays } of users) {
      try {
        await this.cleanUpFor(id, cleanupBefore(now(), libraryCleanupDays!));
      } catch (error) {
        logger.warn('LibraryCleanup', `Could not clean up for ${id}; trying again later`, error);
      }
    }
  }

  private async cleanUpFor(userId: string, before: Date): Promise<void> {
    const { view, service, notifications } = this.options;
    const finished = await view.finishedBefore(userId, before);
    if (!finished.length) return;
    const removed = await service.removeItems(
      finished.map(({ item }) => item),
      { stillGoing: (items, em) => this.stillDue(userId, items, em) }
    );
    if (!removed.length) return;
    const ids = new Set(removed.map(({ id }) => id));
    const titles = new Map<string, NotifiedTitle>();
    for (const { item, playable, title } of finished) {
      if (!ids.has(item.id)) continue;
      if (playable.kind === 'movie') {
        titles.set(`m:${playable.mediaId}`, { title, seasonNumber: null, episodes: null });
        continue;
      }
      const { showMediaId, seasonNumber } = playable;
      const key = `s:${showMediaId}:${seasonNumber}`;
      const episodes = (titles.get(key)?.episodes ?? 0) + 1;
      titles.set(key, { title, seasonNumber, episodes });
    }
    await notifications.libraryCleaned(userId, [...titles.values()]);
  }

  /** Those not saved or watched again since they were found, by what the profile chooses now. */
  private async stillDue(
    userId: string,
    items: ProfileLibraryItem[],
    em: EntityManager
  ): Promise<ProfileLibraryItem[]> {
    const { now = Date.now } = this.options;
    const user = await em.findOneBy(User, { id: userId });
    if (user?.status !== 'active' || !user.libraryCleanupDays) return [];
    const before = cleanupBefore(now(), user.libraryCleanupDays);
    const progress = await em.findBy(Progress, {
      userId,
      playableKey: In(items.map(({ playableKey }) => playableKey)),
    });
    const byKey = new Map(progress.map(row => [row.playableKey, row]));
    return items.filter(item => {
      const finished = finishedAt(item, byKey.get(item.playableKey));
      return clientState(item.state) !== null && finished !== null && finished <= before;
    });
  }
}

const cleanupBefore = (now: number, days: number): Date => new Date(now - days * DAY_MS);
