import type { Database } from '@database/database';
import type { AuditLog } from '@entities/audit-log.entity';
import type { User } from '@entities/user.entity';
import type {
  ActivityProfile,
  ManagedProfile,
  ManagedProfileListItem,
  ProfileAction,
  ProfileActivityPage,
  ProfileDeletionPreview,
} from '@mytypes/managed-profile.types';
import type { AuditLogCursor } from '@repositories/audit-log.repository';
import {
  chargeOf,
  isCharged,
  type ProfileLibraryRepository,
} from '@repositories/profile-library.repository';
import { toUserDto } from '@services/auth/user-dto.util';
import type { ProfileLibraryService } from '@services/library/profile-library.service';
import type { StorageRequestsService } from '@services/library/storage-requests.service';
import type { ListClientService } from '@services/list/list-client.service';
import type { AuditLogService } from '@services/security/audit-log.service';

const ACTIVITY_PAGE_SIZE = 20;

export function toManagedProfile(user: User): ManagedProfile {
  const { id, email, displayName, role, avatar, avatarVersion } = toUserDto(user);
  return {
    id,
    email,
    displayName,
    role,
    avatar,
    avatarVersion,
    status: user.status,
    statusChangedAt: user.statusChangedAt?.toISOString() ?? null,
    purgeAfter: user.purgeAfter?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    storageQuotaBytes: user.storageQuotaBytes ?? null,
    canDownload: user.canDownload ?? true,
    canUseAiSubtitles: user.canUseAiSubtitles ?? true,
  };
}

/** What administrators see of the profiles: account data and totals, never what one watches. */
export class ManagedProfilesService {
  constructor(
    private readonly db: Pick<Database, 'getAuditLogRepository' | 'getUserRepository'>,
    private readonly lists: Pick<
      ListClientService,
      'getTraktAssociation' | 'getTraktConnections' | 'isReady'
    >,
    private readonly auditLogService: Pick<AuditLogService, 'flush'>,
    private readonly library: Pick<ProfileLibraryRepository, 'findByUser' | 'usages'>,
    private readonly keeping: Pick<ProfileLibraryService, 'reclaimable'>,
    private readonly requests: Pick<StorageRequestsService, 'openByProfile'>
  ) {}

  async list(): Promise<ManagedProfileListItem[]> {
    const users = this.db.getUserRepository();
    const [profiles, lastActive, usages, requests, trakt] = await Promise.all([
      users.findAll(),
      users.findLastActive(),
      this.library.usages(),
      this.requests.openByProfile(),
      this.traktStates(),
    ]);
    return profiles.map(user => {
      const at = lastActive.get(user.id);
      return {
        ...toManagedProfile(user),
        lastActiveAt: at === undefined ? null : new Date(at).toISOString(),
        storageUsedBytes: usages.get(user.id) ?? 0,
        storageRequest: requests.get(user.id) ?? null,
        // Nothing is said of those Trakt is paused for
        trakt: trakt && user.status === 'active' ? (trakt.get(user.id) ?? 'not_connected') : null,
      };
    });
  }

  /** By profile, without its Trakt account's name; null when the list service can't say. */
  private async traktStates(): Promise<Map<string, 'connected' | 'needs_reconnect'> | null> {
    if (!this.lists.isReady()) return null;
    const connections = await this.lists.getTraktConnections().catch(() => null);
    return (
      connections &&
      new Map(
        connections.map(({ subjectId, lostAt }) => [
          subjectId,
          lostAt ? ('needs_reconnect' as const) : ('connected' as const),
        ])
      )
    );
  }

  /** What deleting the profile erases; null when there is no such profile. */
  async deletionPreview(id: string): Promise<ProfileDeletionPreview | null> {
    const users = this.db.getUserRepository();
    if (!(await users.findById(id))) return null;
    const [data, items, traktConnected] = await Promise.all([
      users.countData(id),
      this.library.findByUser(id),
      this.lists.getTraktAssociation(id).then(
        association => association.connected,
        () => null
      ),
    ]);
    const kept = items.filter(isCharged);
    return {
      ...data,
      library: kept.length,
      libraryBytes: chargeOf(kept),
      reclaimableBytes: await this.keeping.reclaimable(id, kept),
      traktConnected,
    };
  }

  /** What administrators did to profiles, latest first. */
  async activity(before?: AuditLogCursor): Promise<ProfileActivityPage> {
    // Events are written in batches: include the ones just queued
    await this.auditLogService.flush();
    const [logs, profiles] = await Promise.all([
      this.db.getAuditLogRepository().findAdministrative(ACTIVITY_PAGE_SIZE + 1, before),
      this.db.getUserRepository().findAll(),
    ]);
    const names = new Map(profiles.map(user => [user.id, user.displayName ?? user.email]));
    const named = (log: AuditLog, key: string): ActivityProfile => {
      const id = log.metadata[key];
      const name = typeof id === 'string' ? names.get(id) : undefined;
      return typeof id === 'string' && name !== undefined ? { id, name } : null;
    };
    const page = logs.slice(0, ACTIVITY_PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page.map(log => ({
        id: log.id,
        action: log.metadata.action as ProfileAction,
        at: log.createdAt.toISOString(),
        actor: named(log, 'actorUserId'),
        target: named(log, 'targetUserId'),
      })),
      next: last && logs.length > page.length ? `${last.createdAt.toISOString()}_${last.id}` : null,
    };
  }
}
