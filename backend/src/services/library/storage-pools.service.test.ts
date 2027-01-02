jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';

import type { Database } from '@database/database';
import { ProfileInvitation } from '@entities/profile-invitation.entity';
import { StoragePool } from '@entities/storage-pool.entity';
import { User, UserRole } from '@entities/user.entity';
import { StoragePoolRepository } from '@repositories/storage-pool.repository';

import { StoragePoolsService } from './storage-pools.service';
import { type Hold, StorageHoldings } from './user-storage.service';

describe('StoragePoolsService', () => {
  let helper: ReturnType<typeof createTestDatabase>;
  let database: Database;

  beforeEach(async () => {
    helper = createTestDatabase();
    database = await helper.setupTestDatabase();
  });
  afterEach(() => helper.cleanup());

  const setupTest = async () => {
    await database.getRepository(StoragePool).clear();
    const pools = new StoragePoolRepository(database);
    const holds: Hold[] = [];
    const auditLogService = { logSecurityEvent: jest.fn().mockResolvedValue(undefined) };
    const onChanged = jest.fn();
    const service = new StoragePoolsService({
      db: database,
      storage: {
        changed: jest.fn(),
        holdings: async () => new StorageHoldings(holds, true, await pools.layout()),
        space: async () => ({ limitBytes: 300, targetBytes: 200 }),
      },
      auditLogService,
      onChanged,
    });
    const actor = { id: 'admin', email: 'admin@example.com' };
    await service.create({ name: 'Friends', maxBytes: null, guaranteedBytes: 0 }, actor);
    await service.create(
      { name: 'Testers', maxBytes: 75, guaranteedBytes: 30, isDefault: true },
      actor
    );
    const [friends, testers] = (await service.list()).pools;
    const users = database.getUserRepository();
    const join = (name: string, changes: Partial<User> = {}) =>
      users.create({ email: `${name}@example.com`, passwordHash: 'x', ...changes });
    const poolOf = async ({ id }: User) => (await users.findById(id))?.storagePoolId;
    return {
      service,
      actor,
      friends: friends!,
      testers: testers!,
      holds,
      join,
      poolOf,
      auditLogService,
      onChanged,
      names: async () => (await service.list()).pools.map(pool => pool.name),
    };
  };

  it('gives the first administrator the highest pool', async () => {
    const { friends, poolOf } = await setupTest();
    const admin = { email: 'first@example.com', passwordHash: 'x', role: UserRole.ADMIN };
    const created = await database.getUserRepository().createAdminIfNone(admin);
    expect(await poolOf(created!)).toBe(friends.id);
    expect(await database.getUserRepository().createAdminIfNone(admin)).toBeNull();
  });

  it('lists the pools, the highest first, with who is in them and what they hold', async () => {
    const { service, join, holds } = await setupTest();
    const admin = await join('admin', { role: UserRole.ADMIN });
    const tester = await join('tester');
    await join('other');
    const hold = (userId: string, sourceId: number, bytes: number) =>
      holds.push({ userId, sourceId, bytes, filePath: 'a.mkv' } as Hold);
    hold(admin.id, 1, 50);
    hold(tester.id, 1, 50);
    hold(tester.id, 2, 20);
    expect(await service.list()).toMatchObject({
      limitBytes: 300,
      targetBytes: 200,
      pools: [
        { name: 'Friends', isDefault: false, people: 1, usedBytes: 50 },
        { name: 'Testers', isDefault: true, people: 2, usedBytes: 20 },
      ],
    });
  });

  it('changes a pool, saying so', async () => {
    const { service, actor, testers, onChanged, auditLogService } = await setupTest();
    onChanged.mockClear();
    await service.update(testers.id, { name: 'Guests', maxBytes: 100 }, actor);
    expect((await service.list()).pools[1]).toMatchObject({
      name: 'Guests',
      maxBytes: 100,
      guaranteedBytes: 30,
      isDefault: true,
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(auditLogService.logSecurityEvent.mock.lastCall[0]).toMatchObject({
      metadata: { action: 'storage_pools_changed', actorUserId: 'admin' },
    });
  });

  it('refuses names and sizes that cannot be', async () => {
    const { service, actor, friends, testers, onChanged } = await setupTest();
    onChanged.mockClear();
    const refused = (code: string) => expect.objectContaining({ code });
    await expect(service.update(friends.id, { name: 'testers' }, actor)).rejects.toEqual(
      refused('pool_name_taken')
    );
    await expect(service.update(testers.id, { maxBytes: 20 }, actor)).rejects.toEqual(
      refused('guarantee_over_maximum')
    );
    await expect(service.update(friends.id, { guaranteedBytes: 271 }, actor)).rejects.toEqual(
      refused('guarantee_over_limit')
    );
    await expect(
      service.update(crypto.randomUUID(), { guaranteedBytes: 1 }, actor)
    ).rejects.toEqual(refused('no_pool'));
    expect(onChanged).not.toHaveBeenCalled();
    // A pool's own name and guarantee don't count twice
    await service.update(testers.id, { name: 'TESTERS', guaranteedBytes: 30 }, actor);
    await service.update(friends.id, { guaranteedBytes: 270 }, actor);
  });

  it('puts the pools in another order, unless they changed meanwhile', async () => {
    const { service, actor, friends, testers, names } = await setupTest();
    await service.reorder([testers.id, friends.id], actor);
    expect(await names()).toEqual(['Testers', 'Friends']);
    await expect(service.reorder([testers.id], actor)).rejects.toMatchObject({
      code: 'pools_changed',
    });
  });

  it('has one pool for new profiles, and leaves those before where they are', async () => {
    const { service, actor, friends, testers, join, poolOf } = await setupTest();
    const before = await join('before');
    await database.getRepository(User).update(before.id, { storagePoolId: null });
    await service.update(friends.id, { isDefault: true }, actor);
    expect((await service.list()).pools.map(pool => pool.isDefault)).toEqual([true, false]);
    expect(await poolOf(before)).toBe(testers.id);
    expect(await poolOf(await join('after'))).toBe(friends.id);
  });

  it('moves everyone when a pool is deleted, invitations and new profiles included', async () => {
    const { service, actor, friends, testers, join, poolOf } = await setupTest();
    const tester = await join('tester');
    const invitations = database.getRepository(ProfileInvitation);
    await invitations.save({
      tokenHash: 'x',
      storagePoolId: testers.id,
      expiresAt: new Date(),
      createdBy: tester.id,
    });
    await expect(service.remove(testers.id, testers.id, actor)).rejects.toMatchObject({
      status: 400,
    });
    await expect(service.remove(testers.id, crypto.randomUUID(), actor)).rejects.toMatchObject({
      code: 'no_pool',
    });
    expect(await database.getRepository(StoragePool).count()).toBe(2);

    await service.remove(testers.id, friends.id, actor);
    expect((await service.list()).pools).toMatchObject([
      { name: 'Friends', isDefault: true, people: 1 },
    ]);
    expect(await poolOf(tester)).toBe(friends.id);
    expect((await invitations.find())[0]!.storagePoolId).toBe(friends.id);
  });
});
