import type { EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { StoragePool } from '@entities/storage-pool.entity';
import { User } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';

/** The pools, the highest first, and who is in which. */
export class PoolLayout {
  private readonly indexes = new Map<string, number>();
  private readonly defaultIndex: number;

  constructor(
    readonly pools: readonly StoragePool[],
    readonly users: ReadonlyArray<Pick<User, 'id' | 'status' | 'storagePoolId'>>
  ) {
    const byId = new Map(pools.map((pool, index) => [pool.id, index]));
    this.defaultIndex = pools.findIndex(pool => pool.isDefault);
    for (const { id, storagePoolId } of users)
      this.indexes.set(id, byId.get(storagePoolId ?? '') ?? this.defaultIndex);
  }

  /** The place of a profile's pool; -1 without any pools. */
  indexOf(userId: string): number {
    return this.indexes.get(userId) ?? this.defaultIndex;
  }

  poolOf(userId: string): StoragePool | null {
    return this.pools[this.indexOf(userId)] ?? null;
  }

  membersOf(index: number): string[] {
    return this.users.filter(({ id }) => this.indexOf(id) === index).map(({ id }) => id);
  }
}

export const findPools = (em: Pick<EntityManager, 'find'>): Promise<StoragePool[]> =>
  em.find(StoragePool, { order: { position: 'ASC', createdAt: 'ASC' } });

/** The pool new profiles join; null without any pools. */
export async function defaultPoolId(em: EntityManager): Promise<string | null> {
  return (await em.findOneBy(StoragePool, { isDefault: true }))?.id ?? null;
}

/** Someone is put in this pool: it must still be there. */
export async function requirePool(em: EntityManager, id: string): Promise<void> {
  if (!(await em.existsBy(StoragePool, { id })))
    throw new HttpError(404, 'Storage pool not found', { code: 'no_pool' });
}

export class StoragePoolRepository {
  constructor(private readonly db: Pick<Database, 'getRepository'>) {}

  async layout(): Promise<PoolLayout> {
    const [pools, users] = await Promise.all([
      findPools(this.db.getRepository(StoragePool).manager),
      this.db.getRepository(User).find({ select: { id: true, status: true, storagePoolId: true } }),
    ]);
    return new PoolLayout(pools, users);
  }
}
