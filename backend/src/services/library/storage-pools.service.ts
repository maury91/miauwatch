import type { EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { AuditEventSeverity, AuditEventType } from '@entities/audit-log.entity';
import { ProfileInvitation } from '@entities/profile-invitation.entity';
import { StoragePool } from '@entities/storage-pool.entity';
import { User } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';
import type { ProfileAction } from '@mytypes/managed-profile.types';
import type { StoragePoolsResponse } from '@mytypes/storage-pool.types';
import { findPools, type StoragePoolRepository } from '@repositories/storage-pool.repository';
import type { LifecycleActor } from '@services/auth/account-lifecycle.service';
import type { AuditLogService } from '@services/security/audit-log.service';

import type { UserStorageService } from './user-storage.service';

export interface StoragePoolDetails {
  name: string;
  maxBytes: number | null;
  guaranteedBytes: number;
  /** New profiles join it, instead of the one before; that can only move to another pool. */
  isDefault?: true;
}

export interface StoragePoolsServiceOptions {
  db: Pick<Database, 'transaction'>;
  pools: Pick<StoragePoolRepository, 'layout'>;
  storage: Pick<UserStorageService, 'changed' | 'holdings' | 'space'>;
  auditLogService: Pick<AuditLogService, 'logSecurityEvent'>;
  /** Everyone's space may have changed. */
  onChanged: () => void;
}

/** What administrators do with the pools profiles share storage in. */
export class StoragePoolsService {
  constructor(private readonly options: StoragePoolsServiceOptions) {}

  async list(): Promise<StoragePoolsResponse> {
    const { pools, storage } = this.options;
    const [layout, holdings, space] = await Promise.all([
      pools.layout(),
      storage.holdings(),
      storage.space(),
    ]);
    return {
      pools: layout.pools.map((pool, index) => ({
        id: pool.id,
        name: pool.name,
        maxBytes: pool.maxBytes,
        guaranteedBytes: pool.guaranteedBytes,
        isDefault: pool.isDefault,
        people: layout.membersOf(index).length,
        usedBytes: holdings.poolUsage(index),
      })),
      limitBytes: space?.limitBytes ?? null,
      targetBytes: space?.targetBytes ?? null,
    };
  }

  /** A new pool comes last, so it takes nothing from the others. */
  async create(details: StoragePoolDetails, actor: LifecycleActor): Promise<void> {
    await this.change(actor, async (em, pools, limit) => {
      check(details, null, pools, limit);
      const pool = await em.save(
        em.create(StoragePool, {
          ...details,
          isDefault: false,
          position: (pools.at(-1)?.position ?? -1) + 1,
        })
      );
      if (details.isDefault || !pools.length) await makeDefault(em, pool.id, pools);
    });
  }

  async update(
    id: string,
    details: Partial<StoragePoolDetails>,
    actor: LifecycleActor
  ): Promise<void> {
    await this.change(actor, async (em, pools, limit) => {
      const { isDefault, ...changes } = details;
      const pool = found(pools, id);
      check({ ...pool, ...changes }, pool, pools, limit);
      if (Object.keys(changes).length) await em.update(StoragePool, id, changes);
      if (isDefault) await makeDefault(em, id, pools);
    });
  }

  /** Put the pools in this order, the highest first. */
  async reorder(ids: string[], actor: LifecycleActor): Promise<void> {
    await this.change(actor, async (em, pools) => {
      // Another administrator added or deleted one meanwhile
      if (ids.length !== pools.length || pools.some(pool => !ids.includes(pool.id)))
        throw new HttpError(409, 'The pools have changed. Try again.', { code: 'pools_changed' });
      for (const [position, id] of ids.entries()) await em.update(StoragePool, id, { position });
    });
  }

  /** Delete a pool, whose profiles and invitations move to another. */
  async remove(id: string, moveTo: string, actor: LifecycleActor): Promise<void> {
    await this.change(actor, async (em, pools) => {
      const pool = found(pools, id);
      if (moveTo === id) throw new HttpError(400, 'Choose another pool for its people');
      found(pools, moveTo);
      if (pool.isDefault) await makeDefault(em, moveTo, pools);
      for (const entity of [User, ProfileInvitation])
        await em.update(entity, { storagePoolId: id }, { storagePoolId: moveTo });
      await em.delete(StoragePool, id);
    });
  }

  private async change(
    actor: LifecycleActor,
    apply: (em: EntityManager, pools: StoragePool[], limitBytes: number | null) => Promise<void>
  ): Promise<void> {
    const { auditLogService, db, onChanged, storage } = this.options;
    const limit = (await storage.space())?.limitBytes ?? null;
    await db.transaction(async em => apply(em, await findPools(em), limit));
    storage.changed();
    onChanged();
    await auditLogService.logSecurityEvent({
      eventType: AuditEventType.USER_UPDATE,
      severity: AuditEventSeverity.INFO,
      description: 'Storage pools changed',
      userEmail: actor.email,
      metadata: {
        action: 'storage_pools_changed' satisfies ProfileAction,
        actorUserId: actor.id,
      },
    });
  }
}

function found(pools: StoragePool[], id: string): StoragePool {
  const pool = pools.find(candidate => candidate.id === id);
  if (!pool) throw new HttpError(404, 'Storage pool not found', { code: 'no_pool' });
  return pool;
}

/** `limitBytes` is what the server has for downloads; null while that isn't known. */
function check(
  { name, maxBytes, guaranteedBytes }: Omit<StoragePoolDetails, 'isDefault'>,
  current: StoragePool | null,
  pools: StoragePool[],
  limitBytes: number | null
): void {
  const others = pools.filter(pool => pool.id !== current?.id);
  if (others.some(pool => pool.name.toLowerCase() === name.toLowerCase()))
    throw new HttpError(409, 'Another pool has this name', { code: 'pool_name_taken' });
  if (maxBytes !== null && guaranteedBytes > maxBytes)
    throw new HttpError(409, "A pool can't be guaranteed more than its maximum", {
      code: 'guarantee_over_maximum',
    });
  const guaranteed = others.reduce((sum, pool) => sum + pool.guaranteedBytes, guaranteedBytes);
  // One that was there stays possible: the server's limit may have been lowered since
  const raised = guaranteedBytes > (current?.guaranteedBytes ?? 0);
  if (raised && limitBytes !== null && guaranteed > limitBytes)
    throw new HttpError(409, 'The pools are guaranteed more than the server has for downloads', {
      code: 'guarantee_over_limit',
    });
}

/** Who was in the default pool without it being recorded stays there. */
async function makeDefault(em: EntityManager, id: string, pools: StoragePool[]): Promise<void> {
  const before = pools.find(pool => pool.isDefault);
  if (before && before.id !== id)
    await em
      .createQueryBuilder()
      .update(User)
      .set({ storagePoolId: before.id })
      .where('storagePoolId IS NULL')
      .execute();
  await em
    .createQueryBuilder()
    .update(StoragePool)
    .set({ isDefault: () => 'id = :id' })
    .setParameter('id', id)
    .execute();
}
