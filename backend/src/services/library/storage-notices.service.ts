import { logger } from '@logger';

import type { Database } from '@database/database';
import type {
  LibraryNotice,
  LibraryState,
  ProfileLibraryItem,
} from '@entities/profile-library.entity';
import { User } from '@entities/user.entity';
import { playableFromKey } from '@mytypes/playable.types';
import type { ProfileLibraryRepository } from '@repositories/profile-library.repository';
import type { NotificationService } from '@services/notifications/notification.service';

/** Told once when usage reaches this share of the quota, and again only after falling below... */
const NOTICE_AT = 0.8;
/** ...this one. */
const NOTICE_AGAIN_BELOW = 0.75;

/** A season is announced once all of it is there, or after waiting this long for the rest. */
const SEASON_WAIT_MS = 6 * 60 * 60 * 1000;

/** The state a notice is about, and those of episodes the rest of their season waits for. */
const NOTICE_STATES: Record<LibraryNotice, { about: LibraryState; unsettled: LibraryState[] }> = {
  ready: { about: 'ready', unsettled: ['reserved', 'downloading', 'awaiting_storage'] },
  waiting: { about: 'awaiting_storage', unsettled: ['reserved'] },
};

export interface StorageNoticesServiceOptions {
  db: Pick<Database, 'getRepository' | 'transaction'>;
  library: Pick<
    ProfileLibraryRepository,
    'clearNotice' | 'findByUser' | 'findWithNotice' | 'usage'
  >;
  notifications: Pick<
    NotificationService,
    'aboutLibraryItem' | 'aboutSavedTitles' | 'aboutStorage'
  >;
  now?: () => number;
}

/** Tells profiles what happens to their storage. */
export class StorageNoticesService {
  constructor(private readonly options: StorageNoticesServiceOptions) {}

  /** Say that the storage is almost full, once per crossing. What changed the usage never fails. */
  async usageChanged(userId: string): Promise<void> {
    await this.quietly(userId, () => this.checkUsage(userId));
  }

  private async checkUsage(userId: string): Promise<void> {
    const { db, library, notifications } = this.options;
    await db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      const quota = user?.storageQuotaBytes;
      if (!user) return;
      const share = quota ? (await library.usage(userId, em)) / quota : 0;
      const sent = user.storageNoticeSent ?? false;
      if (!sent && share >= NOTICE_AT) {
        // Together, so one that could not be sent is tried again
        await em.update(User, userId, { storageNoticeSent: true });
        await notifications.aboutStorage([userId], { type: 'storage_almost_full' }, em);
      } else if (sent && share < NOTICE_AGAIN_BELOW)
        await em.update(User, userId, { storageNoticeSent: false });
    });
  }

  /** Tell profiles which titles they saved are ready, or have to wait; a season at once. */
  async announce(): Promise<void> {
    const { library, notifications, now = Date.now } = this.options;
    const groups = new Map<string, ProfileLibraryItem[]>();
    for (const item of await library.findWithNotice()) {
      if (item.state !== NOTICE_STATES[item.notice!].about) continue;
      const key = `${item.userId}|${item.notice}|${titleKey(item)}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    for (const items of groups.values()) {
      const [{ userId, playableKind, notice }] = items;
      const since = Math.min(...items.map(item => item.stateChangedAt.getTime()));
      if (playableKind === 'episode' && now() - since < SEASON_WAIT_MS) {
        const { unsettled } = NOTICE_STATES[notice!];
        const season = titleKey(items[0]);
        const siblings = (await library.findByUser(userId)).filter(
          item => item.origin === 'manual' && titleKey(item) === season
        );
        if (siblings.some(({ state }) => unsettled.includes(state))) continue;
      }
      await notifications.aboutSavedTitles(
        userId,
        notice!,
        items.flatMap(item => playableFromKey(item.playableKey) ?? []),
        new Date(Math.max(...items.map(item => item.stateChangedAt.getTime())))
      );
      await library.clearNotice(
        items.map(({ id }) => id),
        notice!
      );
    }
  }

  async removedByAdministrator(item: ProfileLibraryItem): Promise<void> {
    await this.aboutItem(item, 'library_removed');
  }

  /** The file is larger than it said, and no longer fits the quota. */
  async copyTooLarge(item: ProfileLibraryItem): Promise<void> {
    await this.aboutItem(item, 'library_too_large');
  }

  private async aboutItem(
    item: ProfileLibraryItem,
    type: 'library_removed' | 'library_too_large'
  ): Promise<void> {
    const playable = playableFromKey(item.playableKey);
    if (playable)
      await this.quietly(item.userId, () =>
        this.options.notifications.aboutLibraryItem(item.userId, playable, type)
      );
  }

  private async quietly(userId: string, tell: () => Promise<void>): Promise<void> {
    try {
      await tell();
    } catch (error) {
      logger.warn('StorageNotices', `Could not tell ${userId} about its storage`, error);
    }
  }
}

/** The movie, or the season of an episode. */
function titleKey({ playableKey: key }: ProfileLibraryItem): string {
  const playable = playableFromKey(key);
  return playable?.kind === 'episode' ? `${playable.showMediaId}:${playable.seasonNumber}` : key;
}
