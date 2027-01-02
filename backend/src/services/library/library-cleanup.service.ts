import { logger } from '@logger';
import { IsNull, Not } from 'typeorm';

import type { Database } from '@database/database';
import { User } from '@entities/user.entity';
import type { NotifiedTitle } from '@mytypes/notification.types';
import type { NotificationService } from '@services/notifications/notification.service';

import type { LibraryViewService } from './library-view.service';
import type { ProfileLibraryService } from './profile-library.service';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LibraryCleanupServiceOptions {
  db: Pick<Database, 'getRepository'>;
  view: Pick<LibraryViewService, 'finishedBefore'>;
  service: Pick<ProfileLibraryService, 'stopKeeping'>;
  notifications: Pick<NotificationService, 'libraryCleaned'>;
  now?: () => number;
}

/**
 * Stops keeping what profiles watched, for those that chose so. Only the profile's own hold
 * goes: the file stays while someone else has one.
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
    await service.stopKeeping(
      userId,
      finished.map(({ key }) => key)
    );
    const titles = new Map<string, NotifiedTitle>();
    for (const { playable, title } of finished) {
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
}

const cleanupBefore = (now: number, days: number): Date => new Date(now - days * DAY_MS);
