import { logger } from '@logger';
import type { EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { AuditEventSeverity, AuditEventType, AuditLog } from '@entities/audit-log.entity';
import { PlaybackGrant } from '@entities/playback-grant.entity';
import { ProfileInvitation } from '@entities/profile-invitation.entity';
import { User } from '@entities/user.entity';
import type { ProfileLibraryService } from '@services/library/profile-library.service';
import type { ListClientService } from '@services/list/list-client.service';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import type { ProfileService } from '@services/profile/profile.service';
import type { AuditLogService } from '@services/security/audit-log.service';

/** Stands in the audit log for the address of a deleted profile. */
export const DELETED_PROFILE_EMAIL = 'deleted profile';

/**
 * Rows of profiles that no longer exist, in the tables no foreign key clears. Finding them by
 * their missing profile, rather than by its id, also catches a row written while it was deleted.
 */
const ORPHANED_ROWS = [
  `DELETE FROM playback_grant WHERE userId NOT IN (SELECT id FROM users)`,
  `DELETE FROM source_journey WHERE userId IS NOT NULL AND userId NOT IN (SELECT id FROM users)`,
  `DELETE FROM source_journey_event WHERE journeyId NOT IN (SELECT id FROM source_journey)`,
  `DELETE FROM media_list WHERE ownerKey != 'public' AND ownerKey NOT IN (SELECT id FROM users)`,
  `DELETE FROM media_list_item WHERE listId NOT IN (SELECT id FROM media_list)`,
  `DELETE FROM qr_login_requests
   WHERE approvedUserId IS NOT NULL AND approvedUserId NOT IN (SELECT id FROM users)`,
];

export interface ProfilePurgeServiceOptions {
  db: Pick<Database, 'getRepository' | 'getUserRepository' | 'transaction'>;
  lists: Pick<ListClientService, 'purgeSubject'>;
  mediaLoad: Pick<MediaLoadClientService, 'releaseClaims'>;
  library: Pick<ProfileLibraryService, 'releaseAll'>;
  profiles: Pick<ProfileService, 'deleteAvatarImage'>;
  auditLogService: Pick<AuditLogService, 'flush' | 'logSecurityEvent'>;
  /** Called after a profile was erased. */
  onPurged: () => void;
}

/**
 * Erases deleted profiles once their recovery period is over. What other services hold goes
 * first and the profile's own row last, so a purge that fails partway leaves the profile waiting
 * and runs again; every step can be repeated.
 */
export class ProfilePurgeService {
  private readonly purging = new Map<string, Promise<boolean>>();

  constructor(private readonly options: ProfilePurgeServiceOptions) {}

  /** Erase every profile whose time has come. Fails, after trying them all, if any failed. */
  async purgeDue(): Promise<number> {
    let purged = 0;
    let failed = 0;
    for (const { id } of await this.options.db.getUserRepository().findDueForPurge()) {
      try {
        if (await this.purge(id)) purged++;
      } catch (error) {
        failed++;
        logger.warn('ProfilePurge', `Could not erase profile ${id} yet`, error);
      }
    }
    await this.options.db.transaction(em => this.deleteOrphans(em));
    if (failed) throw new Error(`${failed} deleted profiles could not be erased`);
    return purged;
  }

  /** Erase one profile now; false when it is gone or isn't due. */
  purge(userId: string): Promise<boolean> {
    const running = this.purging.get(userId);
    if (running) return running;
    const purge = this.erase(userId).finally(() => this.purging.delete(userId));
    this.purging.set(userId, purge);
    return purge;
  }

  private async erase(userId: string): Promise<boolean> {
    const { db, library, lists, profiles, auditLogService, onPurged } = this.options;
    // Restoring is refused from `purgeAfter` on, so a due profile stays due
    if (!this.isDue(await db.getRepository(User).findOneBy({ id: userId }))) return false;

    await lists.purgeSubject(userId);
    await this.releaseClaims(userId);
    await library.releaseAll(userId);
    await profiles.deleteAvatarImage(userId);
    // Queued events would otherwise be written with the address after it was replaced
    if (!(await auditLogService.flush()))
      throw new Error('Audit events are still waiting to be written');

    const erased = await db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user || !this.isDue(user)) return false;
      await em.update(AuditLog, { userEmail: user.email }, { userEmail: DELETED_PROFILE_EMAIL });
      // One made for this address before the profile had it
      await em.delete(ProfileInvitation, { email: user.email });
      // Sessions, links, progress, ratings, searches, notifications and requests go with it
      await em.delete(User, userId);
      await this.deleteOrphans(em);
      return true;
    });
    if (!erased) return false;
    onPurged();
    await auditLogService.logSecurityEvent({
      eventType: AuditEventType.USER_DELETION,
      severity: AuditEventSeverity.WARNING,
      description: 'Profile deleted',
      metadata: { action: 'deleted', targetUserId: userId },
    });
    return true;
  }

  private isDue(user: User | null): boolean {
    return (
      user?.status === 'pending_deletion' && !!user.purgeAfter && user.purgeAfter <= new Date()
    );
  }

  /** Stop keeping files for the profile. Every file it watched was granted, so grants list them. */
  private async releaseClaims(userId: string): Promise<void> {
    const grants = await this.options.db
      .getRepository(PlaybackGrant)
      .find({ select: { id: true, sourceId: true, playableKey: true }, where: { userId } });
    const claims = new Map(
      grants.map(({ sourceId, playableKey }) => [
        `${sourceId}|${playableKey}`,
        { sourceId, ownerKey: `user:${userId}:${playableKey}` },
      ])
    );
    for (const { sourceId, ownerKey } of claims.values())
      await this.options.mediaLoad.releaseClaims(sourceId, ownerKey);
  }

  private async deleteOrphans(em: EntityManager): Promise<void> {
    for (const statement of ORPHANED_ROWS) await em.query(statement);
  }
}
