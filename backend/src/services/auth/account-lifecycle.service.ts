import type { EntityManager } from 'typeorm';
import { Not } from 'typeorm';

import type { Database } from '@database/database';
import { AuditEventSeverity, AuditEventType, AuditLog } from '@entities/audit-log.entity';
import { PlaybackGrant } from '@entities/playback-grant.entity';
import { RefreshToken } from '@entities/refresh-token.entity';
import { User, UserRole, type UserStatus } from '@entities/user.entity';
import {
  EmailTakenError,
  InvalidTokenError,
  LastAdministratorError,
  ProfileBeingDeletedError,
  ProfilePendingDeletionError,
  WrongPasswordError,
} from '@errors/auth.errors';
import { HttpError } from '@errors/http.error';
import type { ProfileAction } from '@mytypes/managed-profile.types';
import { requirePool } from '@repositories/storage-pool.repository';
import type { PlaybackSessionService } from '@services/playback/playback-session.service';
import type { AuditLogService } from '@services/security/audit-log.service';

import type { AuthService } from './auth.service';
import { endLinksOf } from './end-links.util';

/** Who asked for a change: an administrator, or the profile itself for its own email address. */
export interface LifecycleActor {
  id: string;
  email: string;
}

export interface AccountLifecycleServiceOptions {
  db: Pick<Database, 'transaction'>;
  authService: Pick<AuthService, 'checkPassword' | 'forgetSessionChecks' | 'sessionsRevoked'>;
  playback: Pick<PlaybackSessionService, 'endUser'>;
  auditLogService: Pick<AuditLogService, 'flush' | 'logSecurityEvent'>;
  /** Called after a profile's access ended or came back, to pause or resume what runs for it. */
  onStatusChanged: () => void;
  /** Called after what a profile may keep changed: copies that wait may start. */
  onStorageChanged?: (userId: string) => void;
}

interface Change {
  user: User;
  changed: boolean;
}

export interface ProfileChanges {
  displayName?: string;
  email?: string;
  role?: UserRole;
  /** The pool whose storage it shares. */
  storagePoolId?: string;
  canDownload?: boolean;
  canUseAiSubtitles?: boolean;
}

/** How long a deleted profile can still be restored. */
export const DELETION_RECOVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** What an administrator did, as the activity list shows it. */
const ACTIONS = {
  blocked: [AuditEventType.USER_UPDATE, 'Profile blocked'],
  unblocked: [AuditEventType.USER_UPDATE, 'Profile unblocked'],
  signed_out: [AuditEventType.USER_UPDATE, 'Profile signed out of every device'],
  renamed: [AuditEventType.USER_UPDATE, 'Profile renamed'],
  email_changed: [AuditEventType.USER_UPDATE, 'Profile email address changed'],
  role_changed: [AuditEventType.ROLE_CHANGE, 'Profile role changed'],
  deletion_requested: [AuditEventType.USER_DELETION, 'Profile deletion requested'],
  restored: [AuditEventType.USER_UPDATE, 'Profile restored'],
  storage_changed: [AuditEventType.USER_UPDATE, 'Profile storage changed'],
  ai_subtitles_changed: [AuditEventType.USER_UPDATE, 'Profile AI subtitles changed'],
} as const satisfies Partial<Record<ProfileAction, readonly [AuditEventType, string]>>;

/**
 * The only place a profile's status or role changes, so every change keeps an active
 * administrator and ends the access it takes away.
 */
export class AccountLifecycleService {
  constructor(private readonly options: AccountLifecycleServiceOptions) {}

  /**
   * Take a profile's access away at once: its sessions, sockets and streams end, and it can't
   * sign in. Its media, settings and history stay. Null when there is no such profile.
   */
  async block(userId: string, actor: LifecycleActor): Promise<User | null> {
    const result = await this.options.db.transaction(async em => {
      const change = await this.setStatus(em, userId, 'blocked');
      if (!change) return null;
      await endLinksOf(em, userId, { own: true });
      return { ...change, sessions: await this.endAccess(em, userId) };
    });
    if (!result) return null;
    // Also when it was blocked already: repeating a block finishes one that was interrupted here
    this.accessEnded(userId, result.sessions);
    if (result.changed) await this.audit('blocked', result.user, actor);
    return result.user;
  }

  /** Let a blocked profile sign in again; the sessions it had stay ended. */
  async unblock(userId: string, actor: LifecycleActor): Promise<User | null> {
    const result = await this.options.db.transaction(em => this.setStatus(em, userId, 'active'));
    if (!result) return null;
    this.options.onStatusChanged();
    if (result.changed) await this.audit('unblocked', result.user, actor);
    return result.user;
  }

  /**
   * Delete a profile: its access ends now, and its data is erased once the recovery period is over
   * (see `ProfilePurgeService`), or as soon as possible when `immediately`. Repeating it keeps the
   * date, unless it is now to go immediately. An `email` must be the profile's, as a confirmation.
   */
  async requestDeletion(
    userId: string,
    actor: LifecycleActor,
    { immediately = false, email }: { immediately?: boolean; email?: string } = {}
  ): Promise<User | null> {
    const result = await this.options.db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user) return null;
      if (email !== undefined && email.trim().toLowerCase() !== user.email.toLowerCase())
        throw new HttpError(400, "The email address doesn't match the profile's", {
          code: 'email_mismatch',
        });
      const now = new Date();
      const changed = user.status !== 'pending_deletion';
      const changes: Partial<User> = {};
      if (user.status !== 'pending_deletion') {
        await this.keepAnAdministrator(em, user);
        Object.assign(changes, {
          status: 'pending_deletion',
          statusChangedAt: now,
          statusBeforeDeletion: user.status,
          purgeAfter: new Date(now.getTime() + DELETION_RECOVERY_MS),
        } satisfies Partial<User>);
      }
      if (immediately && !(user.purgeAfter && user.purgeAfter <= now)) changes.purgeAfter = now;
      if (Object.keys(changes).length) await em.update(User, userId, changes);
      await endLinksOf(em, userId, { own: true });
      return {
        user: Object.assign(user, changes),
        changed,
        sessions: await this.endAccess(em, userId),
      };
    });
    if (!result) return null;
    this.accessEnded(userId, result.sessions);
    if (result.changed) await this.audit('deletion_requested', result.user, actor);
    return result.user;
  }

  /** Keep a profile that was waiting to be deleted, as it was before: active or blocked. */
  async restore(userId: string, actor: LifecycleActor): Promise<User | null> {
    const result = await this.options.db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user) return null;
      if (user.status !== 'pending_deletion') return { user, changed: false };
      if (!user.purgeAfter || user.purgeAfter <= new Date()) throw new ProfileBeingDeletedError();
      const changes = {
        status: user.statusBeforeDeletion ?? 'blocked',
        statusChangedAt: new Date(),
        statusBeforeDeletion: null,
        purgeAfter: null,
      } satisfies Partial<User>;
      await em.update(User, userId, changes);
      return { user: Object.assign(user, changes), changed: true };
    });
    if (!result) return null;
    this.options.onStatusChanged();
    if (result.changed) await this.audit('restored', result.user, actor);
    return result.user;
  }

  /** Sign a profile out of every device and stop what it plays; it can sign in again. */
  async signOut(userId: string, actor: LifecycleActor): Promise<User | null> {
    const result = await this.options.db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      return user && { user, sessions: await this.endAccess(em, userId) };
    });
    if (!result) return null;
    this.accessEnded(userId, result.sessions);
    if (result.sessions.length) await this.audit('signed_out', result.user, actor);
    return result.user;
  }

  /** Change one's own email address, which needs the password: it is what signs in. */
  async changeOwnEmail(actor: LifecycleActor, password: string, email: string): Promise<User> {
    const passwordHash = await this.options.authService.checkPassword(actor.id, password);
    if (!passwordHash) throw new WrongPasswordError();
    const user = await this.update(actor.id, { email }, actor, passwordHash);
    if (!user) throw new InvalidTokenError();
    return user;
  }

  /**
   * Change a profile's name, email address, role, storage or AI subtitles together; its sessions follow at
   * once. With `passwordHash`, only while that is still its password.
   */
  async update(
    userId: string,
    { displayName, email, role, storagePoolId, canDownload, canUseAiSubtitles }: ProfileChanges,
    actor: LifecycleActor,
    passwordHash?: string
  ): Promise<User | null> {
    // Written now, so queued events with the old address follow the change below too
    if (email !== undefined && !(await this.options.auditLogService.flush()))
      throw new HttpError(503, "The email address can't be changed right now. Try again shortly.", {
        code: 'audit_log_busy',
      });
    const result = await this.options.db.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user) return null;
      if (passwordHash && user.passwordHash !== passwordHash) throw new WrongPasswordError();
      const previousRole = user.role;
      const changes: Partial<User> = {};
      if (displayName !== undefined && displayName !== user.displayName)
        changes.displayName = displayName;
      if (email !== undefined && email !== user.email) {
        if (await em.existsBy(User, { email })) throw new EmailTakenError();
        changes.email = email;
        // The log knows profiles by address: its entries follow the profile, so erasing it finds
        // them all, and whoever takes the old address next has none of them
        await em.update(AuditLog, { userEmail: user.email }, { userEmail: email });
      }
      if (role !== undefined && role !== user.role) {
        if (user.role === UserRole.ADMIN) {
          await this.keepAnAdministrator(em, user);
          await endLinksOf(em, userId, { own: false });
        }
        changes.role = role;
      }
      if (storagePoolId !== undefined && storagePoolId !== user.storagePoolId) {
        await requirePool(em, storagePoolId);
        changes.storagePoolId = storagePoolId;
      }
      if (canDownload !== undefined && canDownload !== user.canDownload)
        changes.canDownload = canDownload;
      if (canUseAiSubtitles !== undefined && canUseAiSubtitles !== user.canUseAiSubtitles)
        changes.canUseAiSubtitles = canUseAiSubtitles;
      if (Object.keys(changes).length) await em.update(User, userId, changes);
      return { user: Object.assign(user, changes), previousRole, changes };
    });
    if (!result) return null;
    const { user, changes, previousRole } = result;
    this.options.authService.forgetSessionChecks(userId);
    if (changes.role)
      await this.audit('role_changed', user, actor, { previousRole, role: changes.role });
    // The address itself stays out of the log, which outlives the profile
    if (changes.email) await this.audit('email_changed', user, actor);
    if (changes.displayName !== undefined) await this.audit('renamed', user, actor);
    if (changes.storagePoolId !== undefined || changes.canDownload !== undefined) {
      this.options.onStorageChanged?.(userId);
      await this.audit('storage_changed', user, actor);
    }
    if (changes.canUseAiSubtitles !== undefined)
      await this.audit('ai_subtitles_changed', user, actor);
    return user;
  }

  /** In the caller's transaction: end the profile's sessions and streaming keys. */
  async endAccess(em: EntityManager, userId: string): Promise<string[]> {
    const tokens = await em.find(RefreshToken, { where: { userId } });
    await em.delete(RefreshToken, { userId });
    // Expired rather than deleted: the watch-once sweep reads grants to know what to reclaim
    await em
      .createQueryBuilder()
      .update(PlaybackGrant)
      .set({ expiresAt: new Date() })
      .where('userId = :userId AND expiresAt > :now', { userId, now: new Date() })
      .execute();
    return tokens.map(token => token.session);
  }

  /** After that transaction: end what runs in this process for those sessions. */
  accessEnded(userId: string, sessions: string[]): void {
    this.options.authService.sessionsRevoked(userId, sessions);
    this.options.authService.forgetSessionChecks(userId);
    this.options.playback.endUser(userId);
    this.options.onStatusChanged();
  }

  private async setStatus(
    em: EntityManager,
    userId: string,
    status: Exclude<UserStatus, 'pending_deletion'>
  ): Promise<Change | null> {
    const user = await em.findOneBy(User, { id: userId });
    if (!user) return null;
    if (user.status === 'pending_deletion') throw new ProfilePendingDeletionError();
    if (user.status === status) return { user, changed: false };
    if (status !== 'active') await this.keepAnAdministrator(em, user);
    const statusChangedAt = new Date();
    await em.update(User, userId, { status, statusChangedAt });
    return { user: Object.assign(user, { status, statusChangedAt }), changed: true };
  }

  /**
   * Refuse to take administrator access from the last active administrator. Transactions run one
   * at a time, so two administrators removing each other can't both pass.
   */
  private async keepAnAdministrator(em: EntityManager, user: User): Promise<void> {
    if (user.role !== UserRole.ADMIN || user.status !== 'active') return;
    const others = await em.countBy(User, {
      id: Not(user.id),
      role: UserRole.ADMIN,
      status: 'active',
    });
    if (others === 0) throw new LastAdministratorError();
  }

  private audit(
    action: keyof typeof ACTIONS,
    user: User,
    actor: LifecycleActor,
    metadata: Record<string, unknown> = {}
  ): Promise<void> {
    const [eventType, description] = ACTIONS[action];
    return this.options.auditLogService.logSecurityEvent({
      eventType,
      severity: AuditEventSeverity.WARNING,
      description,
      // Their own new address, after changing it
      userEmail: actor.id === user.id ? user.email : actor.email,
      metadata: { ...metadata, action, actorUserId: actor.id, targetUserId: user.id },
    });
  }
}
