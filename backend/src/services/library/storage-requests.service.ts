import type { EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { AuditEventSeverity, AuditEventType } from '@entities/audit-log.entity';
import { StorageRequest } from '@entities/storage-request.entity';
import { User, UserRole } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';
import type { OpenStorageRequest } from '@mytypes/library.types';
import type { ProfileAction } from '@mytypes/managed-profile.types';
import { requirePool } from '@repositories/storage-pool.repository';
import type { LifecycleActor } from '@services/auth/account-lifecycle.service';
import type { NotificationService } from '@services/notifications/notification.service';
import type { AuditLogService } from '@services/security/audit-log.service';

export interface StorageRequestsServiceOptions {
  db: Pick<Database, 'getRepository' | 'transaction'>;
  notifications: Pick<NotificationService, 'aboutStorage'>;
  auditLogService: Pick<AuditLogService, 'logSecurityEvent'>;
  /** Whether the profile shares a limited space. */
  isLimited: (userId: string) => Promise<boolean>;
  /** A profile was given more room: copies that wait may start. */
  onStorageChanged: (userId: string) => void;
}

const toOpenRequest = (request: StorageRequest): OpenStorageRequest => ({
  id: request.id,
  message: request.message,
  createdAt: request.createdAt.toISOString(),
});

/**
 * Profiles asking the administrators for more storage. Who is to know is told in the transaction
 * that records a request or its answer: neither is ever there without the other.
 */
export class StorageRequestsService {
  constructor(private readonly options: StorageRequestsServiceOptions) {}

  async open(userId: string): Promise<OpenStorageRequest | null> {
    const request = await this.options.db
      .getRepository(StorageRequest)
      .findOneBy({ userId, state: 'open' });
    return request && toOpenRequest(request);
  }

  /** Every open request, by profile. */
  async openByProfile(): Promise<Map<string, OpenStorageRequest>> {
    const requests = await this.options.db.getRepository(StorageRequest).findBy({ state: 'open' });
    return new Map(requests.map(request => [request.userId, toOpenRequest(request)]));
  }

  /** Ask for more space; asking again changes the open request. */
  async ask(userId: string, message: string | null): Promise<OpenStorageRequest> {
    if (!(await this.options.isLimited(userId)))
      throw new HttpError(409, 'Your storage has no limit', { code: 'no_limit' });
    const request = await this.options.db.transaction(async em => {
      const user = await em.findOneByOrFail(User, { id: userId });
      const existing = await em.findOneBy(StorageRequest, { userId, state: 'open' });
      const saved = await em.save(
        em.create(StorageRequest, { ...existing, userId, message, state: 'open' })
      );
      if (!existing) {
        const administrators = await em.find(User, {
          select: { id: true },
          where: { role: UserRole.ADMIN, status: 'active' },
        });
        await this.options.notifications.aboutStorage(
          administrators.map(({ id }) => id),
          { type: 'storage_request', requestId: saved.id, name: user.displayName ?? user.email },
          em
        );
      }
      // Read back for the columns' defaults
      return em.findOneByOrFail(StorageRequest, { id: saved.id });
    });
    return toOpenRequest(request);
  }

  /**
   * Put the profile in this pool (its own, when that got more room), answering this request with
   * yes; false when it isn't open.
   */
  approve(
    userId: string,
    requestId: string,
    storagePoolId: string,
    actor: LifecycleActor
  ): Promise<boolean> {
    return this.answer(userId, requestId, actor, 'approved', async em => {
      await requirePool(em, storagePoolId);
      await em.update(User, userId, { storagePoolId });
    });
  }

  decline(userId: string, requestId: string, actor: LifecycleActor): Promise<boolean> {
    return this.answer(userId, requestId, actor, 'declined', async () => undefined);
  }

  private async answer(
    userId: string,
    requestId: string,
    actor: LifecycleActor,
    state: 'approved' | 'declined',
    apply: (em: EntityManager) => Promise<void>
  ): Promise<boolean> {
    const answered = await this.options.db.transaction(async em => {
      const request = await em.findOneBy(StorageRequest, { id: requestId, userId, state: 'open' });
      if (!request) return false;
      await em.update(StorageRequest, request.id, {
        state,
        resolvedBy: actor.id,
        resolvedAt: new Date(),
      });
      await apply(em);
      await this.options.notifications.aboutStorage(
        [userId],
        {
          type: state === 'approved' ? 'storage_request_approved' : 'storage_request_declined',
          requestId,
        },
        em
      );
      return true;
    });
    if (!answered) return false;
    await this.options.auditLogService.logSecurityEvent({
      eventType: AuditEventType.USER_UPDATE,
      severity: AuditEventSeverity.INFO,
      description: `Storage request ${state}`,
      userEmail: actor.email,
      metadata: {
        action: (state === 'approved'
          ? 'storage_changed'
          : 'storage_request_declined') satisfies ProfileAction,
        actorUserId: actor.id,
        targetUserId: userId,
      },
    });
    if (state === 'approved') this.options.onStorageChanged(userId);
    return true;
  }
}
