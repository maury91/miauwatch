jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';

import type { Database } from '@database/database';
import { UserRole } from '@entities/user.entity';
import type { RefreshTokenRepository } from '@repositories/refresh-token.repository';

describe('RefreshTokenRepository rotation', () => {
  let helper: ReturnType<typeof createTestDatabase>;
  let database: Database;
  let repository: RefreshTokenRepository;
  let userId: string;

  beforeEach(async () => {
    helper = createTestDatabase();
    database = await helper.setupTestDatabase();
    repository = database.getRefreshTokenRepository();
    const user = await database
      .getUserRepository()
      .create({ email: 'tv@example.com', passwordHash: 'hashed', role: UserRole.USER });
    userId = user.id;
    await repository.startSession(
      {
        token: 'first',
        userId,
        session: 'session-1',
        expiresAt: new Date(Date.now() + 86_400_000),
        lastAccessedAt: new Date(),
      },
      'hashed',
      2
    );
  });

  afterEach(() => helper.cleanup());

  const later = () => new Date(Date.now() + 86_400_000);

  it('replaces the token a client never received, keeping the rotation it came from', async () => {
    await expect(
      repository.updateToken('first', 'lost', userId, 'session-1', later(), '10.0.0.1')
    ).resolves.toBe(true);
    const rotated = await repository.findByPreviousToken('first', 'session-1');
    expect(rotated?.user.id).toBe(userId);

    await expect(
      repository.replaceRotatedToken(rotated!, 'recovered', later(), '10.0.0.1')
    ).resolves.toBe(true);

    expect(await repository.findByToken('lost', 'session-1')).toBeNull();
    expect(await repository.findByToken('recovered', 'session-1')).not.toBeNull();
    const after = await repository.findByPreviousToken('first', 'session-1');
    expect(after?.rotatedAt?.getTime()).toBe(rotated?.rotatedAt?.getTime());
    expect(after?.accessCount).toBe(rotated!.accessCount + 1);
  });

  it("doesn't replace a token that changed since it was read", async () => {
    await repository.updateToken('first', 'second', userId, 'session-1', later(), '10.0.0.1');
    const rotated = await repository.findByPreviousToken('first', 'session-1');
    await repository.updateToken('second', 'third', userId, 'session-1', later(), '10.0.0.1');

    await expect(
      repository.replaceRotatedToken(rotated!, 'stale', later(), '10.0.0.1')
    ).resolves.toBe(false);
    expect(await repository.findByToken('third', 'session-1')).not.toBeNull();
  });

  const start = (session: string, lastAccessedAt = new Date(), passwordHash = 'hashed') =>
    repository.startSession(
      { token: session, userId, session, expiresAt: later(), lastAccessedAt },
      passwordHash,
      2
    );

  it('ends the least recently used session to make room', async () => {
    expect(await start('older', new Date(Date.now() - 60_000))).toEqual({
      status: 'active',
      evicted: null,
    });
    expect(await start('newest')).toEqual({ status: 'active', evicted: 'older' });
    const sessions = (await repository.findActiveByUser(userId)).map(token => token.session);
    expect(sessions.sort()).toEqual(['newest', 'session-1']);
  });

  it('starts no session for an inactive or missing profile', async () => {
    for (const status of ['blocked', 'pending_deletion'] as const) {
      await database.getUserRepository().update(userId, { status });
      expect(await start(status)).toEqual({ status, evicted: null });
    }
    expect(await repository.findActiveByUser(userId)).toHaveLength(1);
    await database.getUserRepository().delete(userId);
    expect(await start('gone')).toEqual({ status: null, evicted: null });
  });

  it('remembers the last refresh after the session is gone', async () => {
    const users = database.getUserRepository();
    await users.update(userId, { lastActiveAt: null });
    expect(await users.findLastActive()).toEqual(new Map());
    await repository.updateToken('first', 'second', userId, 'session-1', later(), '10.0.0.1');
    await repository.deleteByUserAndSession(userId, 'session-1');
    expect([...(await users.findLastActive()).keys()]).toEqual([userId]);
  });
});
