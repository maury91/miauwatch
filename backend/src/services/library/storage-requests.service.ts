import type { EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { AuditEventSeverity, AuditEventType } from '@entities/audit-log.entity';
import { StorageRequest } from '@entities/storage-request.entity';
import { User, UserRole } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';
import type { OpenStorageRequest } from '@mytypes/library.types';
import type { ProfileAction } from '@mytypes/managed-profile.types';
import type { LifecycleActor } from '@services/auth/account-lifecycle.service';
import type { NotificationService } from '@services/notifications/notification.service';
import type { AuditLogService } from '@services/security/audit-log.service';

export interface StorageRequestsServiceOptions {
  db: Pick<Database, 'getRepository' | 'transaction'>;
  notifications: Pick<NotificationService, 'aboutStorage'>;
  auditLogService: Pick<AuditLogService, 'logSecurityEvent'>;
  /** A profile was given another quota: copies that wait may start. */
  onStorageChanged: (userId: string) => void;
}

const toOpenRequest = (request: StorageRequest): OpenStorageRequest => ({
  id: request.id,
  requestedBytes: request.requestedBytes,
  message: request.message,
  createdAt: request.createdAt.toISOString(),
});

/** Profiles asking the administrators for more storage. */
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

  /** Ask for a larger quota; asking again changes the open request. */
  async ask(
    userId: string,
    requestedBytes: number,
    message: string | null
  ): Promise<OpenStorageRequest> {
    const { request, isNew, administrators, name } = await this.options.db.transaction(async em => {
      const user = await em.findOneByOrFail(User, { id: userId });
      const quota = user.storageQuotaBytes;
      if (quota === null || quota === undefined || requestedBytes <= quota)
        throw new HttpError(409, 'Ask for more storage than you have', { code: 'not_more' });
      const existing = await em.findOneBy(StorageRequest, { userId, state: 'open' });
      const saved = await em.save(
        em.create(StorageRequest, { ...existing, userId, requestedBytes, message, state: 'open' })
      );
      const admins = await em.find(User, {
        select: { id: true },
        where: { role: UserRole.ADMIN, status: 'active' },
      });
      return {
        // Read back for the columns' defaults
        request: await em.findOneByOrFail(StorageRequest, { id: saved.id }),
        isNew: !existing,
        administrators: admins.map(admin => admin.id),
        name: user.displayName ?? user.email,
      };
    });
    if (isNew)
      await this.options.notifications.aboutStorage(administrators, {
        type: 'storage_request',
        requestId: request.id,
        name,
      });
    return toOpenRequest(request);
  }

  /** Give the profile a quota, answering its request with yes; null when it has none open. */
  approve(
    userId: string,
    storageQuotaBytes: number | null,
    actor: LifecycleActor
  ): Promise<boolean> {
    return this.answer(userId, actor, 'approved', async em => {
      await em.update(User, userId, { storageQuotaBytes });
    });
  }

  decline(userId: string, actor: LifecycleActor): Promise<boolean> {
    return this.answer(userId, actor, 'declined', async () => undefined);
  }

  private async answer(
    userId: string,
    actor: LifecycleActor,
    state: 'approved' | 'declined',
    apply: (em: EntityManager) => Promise<void>
  ): Promise<boolean> {
    const requestId = await this.options.db.transaction(async em => {
      const request = await em.findOneBy(StorageRequest, { userId, state: 'open' });
      if (!request) return null;
      await em.update(StorageRequest, request.id, {
        state,
        resolvedBy: actor.id,
        resolvedAt: new Date(),
      });
      await apply(em);
      return request.id;
    });
    if (!requestId) return false;
    await this.options.notifications.aboutStorage([userId], {
      type: state === 'approved' ? 'storage_request_approved' : 'storage_request_declined',
      requestId,
    });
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
