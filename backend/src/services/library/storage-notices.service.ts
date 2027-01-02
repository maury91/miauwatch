import { logger } from '@logger';
import { In } from 'typeorm';

import type { Database } from '@database/database';
import type { ProfileLibraryItem } from '@entities/profile-library.entity';
import { User } from '@entities/user.entity';
import { playableFromKey } from '@mytypes/playable.types';
import type { NotificationService } from '@services/notifications/notification.service';

import type { UserStorageService } from './user-storage.service';

/** Told once when their pool's usage reaches this share of its maximum, and again only after falling below... */
const NOTICE_AT = 0.8;
/** ...this one. */
const NOTICE_AGAIN_BELOW = 0.75;

export interface StorageNoticesServiceOptions {
  db: Pick<Database, 'getRepository' | 'transaction'>;
  storage: Pick<UserStorageService, 'holdings' | 'sharedSpace'>;
  notifications: Pick<NotificationService, 'aboutLibraryItem' | 'aboutStorage'>;
}

/** Tells profiles what happens to their storage. */
export class StorageNoticesService {
  constructor(private readonly options: StorageNoticesServiceOptions) {}

  /** Say that the storage is almost full, once per crossing. What changed the usage never fails. */
  async usageChanged(userId: string): Promise<void> {
    await this.quietly(userId, () => this.checkUsage(userId));
  }

  private async checkUsage(userId: string): Promise<void> {
    const { db, storage, notifications } = this.options;
    const [holdings, space] = await Promise.all([storage.holdings(), storage.sharedSpace(userId)]);
    // Usage that isn't known is not less usage
    if (!holdings.known) return;
    const share = space ? space.usedBytes / Math.max(1, space.maxBytes) : 0;
    await db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user) return;
      const sent = user.storageNoticeSent ?? false;
      if (!sent && share >= NOTICE_AT) {
        // Together, so one that could not be sent is tried again
        await em.update(User, userId, { storageNoticeSent: true });
        await notifications.aboutStorage([userId], { type: 'storage_almost_full' }, em);
      } else if (share < NOTICE_AGAIN_BELOW) {
        // For all who share the space: any of them may fill it again
        const { layout } = holdings;
        await em.update(
          User,
          { id: In(layout.membersOf(layout.indexOf(userId))), storageNoticeSent: true },
          { storageNoticeSent: false }
        );
      }
    });
  }

  async removedByAdministrator(item: ProfileLibraryItem): Promise<void> {
    const playable = playableFromKey(item.playableKey);
    if (playable)
      await this.quietly(item.userId, () =>
        this.options.notifications.aboutLibraryItem(item.userId, playable)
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
