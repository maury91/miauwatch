jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import type { Context } from 'hono';

import type { Database } from '@database/database';
import { StoragePool } from '@entities/storage-pool.entity';
import { UserRole } from '@entities/user.entity';
import {
  EmailTakenError,
  InvalidTokenError,
  LastAdministratorError,
  LoginError,
  ProfileInactiveError,
  WrongPasswordError,
} from '@errors/auth.errors';

import { AccountLifecycleService } from './account-lifecycle.service';
import { AuthService } from './auth.service';

const settings: Record<string, unknown> = {
  JWT_SECRET: 'secret',
  REFRESH_TOKEN_EXPIRATION: 86_400_000,
  ACCESS_TOKEN_EXPIRATION: 900_000,
  REFRESH_TOKEN_MAX_REFRESH_DAYS: 30,
  MAX_DEVICE_SLOTS_PER_USER: 5,
  REFRESH_TOKEN_COOKIE_NAME: 'rt',
  ACCESS_TOKEN_COOKIE_NAME: 'at',
  COOKIE_SECURE: false,
  ALLOW_CREATE_ADMIN_ON_FIRST_RUN: false,
};
const config = {
  get: (key: string) => settings[key],
  getOrThrow: (key: string) => settings[key],
  registerService: () => undefined,
};
const context = {
  req: { header: (name: string) => (name === 'user-agent' ? 'Test TV' : undefined) },
  env: { requestIP: () => ({ address: '127.0.0.1', family: 'IPv4', port: 1 }) },
} as unknown as Context;

describe('AccountLifecycleService', () => {
  let helper: ReturnType<typeof createTestDatabase>;
  let database: Database;

  beforeEach(async () => {
    helper = createTestDatabase();
    database = await helper.setupTestDatabase();
  });
  afterEach(() => helper.cleanup());

  const setupTest = async () => {
    const auditLogService = {
      flush: jest.fn().mockResolvedValue(true),
      logSecurityEvent: jest.fn().mockResolvedValue(undefined),
    };
    const authService = new AuthService(database, auditLogService as never, config as never);
    const playback = { endUser: jest.fn() };
    const onStatusChanged = jest.fn();
    const onStorageChanged = jest.fn();
    const service = new AccountLifecycleService({
      db: database,
      authService,
      playback,
      auditLogService,
      onStatusChanged,
      onStorageChanged,
    });
    const admin = await authService.createUser('admin@example.com', 'password', UserRole.ADMIN);
    const user = await authService.createUser('user@example.com', 'password');
    auditLogService.logSecurityEvent.mockClear();
    return {
      service,
      authService,
      playback,
      onStatusChanged,
      onStorageChanged,
      auditLogService,
      admin,
      user,
      actor: { id: admin.id, email: admin.email },
    };
  };

  it('ends every way in when a profile is blocked', async () => {
    const { service, authService, playback, onStatusChanged, auditLogService, user, actor } =
      await setupTest();
    const signedIn = await authService.generateTokens(user, context);
    // Cached as valid: the block must not wait for the cache to expire
    await authService.authenticateAccessToken(signedIn.accessToken, signedIn.session);
    const grants = database.getPlaybackGrantRepository();
    await grants.create({
      keyHash: 'key',
      userId: user.id,
      sourceId: 1,
      playableKind: 'movie',
      playableKey: 'm:1',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const revoked = jest.fn();
    authService.onSessionRevoked(revoked);

    expect(await service.block(user.id, actor)).toMatchObject({ status: 'blocked' });

    await expect(
      authService.authenticateAccessToken(signedIn.accessToken, signedIn.session)
    ).rejects.toThrow(InvalidTokenError);
    expect(
      await authService.refreshTokens(signedIn.refreshToken, signedIn.session, context)
    ).toBeNull();
    const stored = await authService.validateUser('user@example.com', 'password');
    await expect(authService.generateTokens(stored!, context)).rejects.toThrow(
      ProfileInactiveError
    );
    expect(revoked).toHaveBeenCalledWith({ userId: user.id, session: signedIn.session });
    expect(playback.endUser).toHaveBeenCalledWith(user.id);
    expect(onStatusChanged).toHaveBeenCalled();
    expect(auditLogService.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Profile blocked',
        metadata: { action: 'blocked', actorUserId: actor.id, targetUserId: user.id },
      })
    );

    // Unblocked, the old sessions and streaming keys stay ended, and signing in works again
    await service.unblock(user.id, actor);
    expect(await grants.findActiveByHash('key')).toBeNull();
    await expect(
      authService.authenticateAccessToken(signedIn.accessToken, signedIn.session)
    ).rejects.toThrow(InvalidTokenError);
    const again = await authService.validateUser('user@example.com', 'password');
    expect((await authService.generateTokens(again!, context)).user.id).toBe(user.id);
  });

  it('starts no session when the profile is blocked after its password was checked', async () => {
    const { service, authService, user, actor } = await setupTest();
    const checked = await authService.validateUser('user@example.com', 'password');
    await service.block(user.id, actor);
    await expect(authService.generateTokens(checked!, context)).rejects.toThrow(
      ProfileInactiveError
    );
    expect(await database.getRefreshTokenRepository().findActiveByUser(user.id)).toEqual([]);

    await service.requestDeletion(user.id, actor);
    await expect(authService.generateTokens(checked!, context)).rejects.toMatchObject({
      code: 'profile_pending_deletion',
    });
  });

  it('keeps an active administrator', async () => {
    const { service, admin, user, actor } = await setupTest();
    await expect(service.block(admin.id, actor)).rejects.toThrow(LastAdministratorError);
    await expect(service.update(admin.id, { role: UserRole.USER }, actor)).rejects.toThrow(
      LastAdministratorError
    );

    // A blocked administrator doesn't count
    await service.update(user.id, { role: UserRole.ADMIN }, actor);
    await service.block(user.id, actor);
    await expect(service.block(admin.id, actor)).rejects.toThrow(LastAdministratorError);
    expect((await database.getUserRepository().findById(admin.id))?.status).toBe('active');
  });

  it('leaves one administrator when two demote each other at once', async () => {
    const { service, admin, user, actor } = await setupTest();
    await service.update(user.id, { role: UserRole.ADMIN }, actor);

    const results = await Promise.allSettled([
      service.update(admin.id, { role: UserRole.USER }, actor),
      service.update(user.id, { role: UserRole.USER }, actor),
    ]);

    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await database.getUserRepository().findByRole(UserRole.ADMIN)).toHaveLength(1);
  });

  it('applies a role change to sessions already checked', async () => {
    const { service, authService, user, actor } = await setupTest();
    const { session } = await authService.generateTokens(user, context);
    expect((await authService.resolveSession(user.id, session))?.role).toBe(UserRole.USER);
    const changed = jest.fn();
    authService.onSessionsChanged(changed);
    await service.update(user.id, { role: UserRole.ADMIN }, actor);
    expect(changed).toHaveBeenCalledWith(user.id);
    expect((await authService.resolveSession(user.id, session))?.role).toBe(UserRole.ADMIN);
  });

  it('answers null for a profile that does not exist, and repeats without a second audit', async () => {
    const { service, auditLogService, user, actor } = await setupTest();
    expect(await service.block('missing', actor)).toBeNull();
    await service.block(user.id, actor);
    await service.block(user.id, actor);
    expect(auditLogService.logSecurityEvent).toHaveBeenCalledTimes(1);
  });

  it('takes access away on deletion, and gives back what the profile was on restoring', async () => {
    const { service, authService, auditLogService, playback, user, actor } = await setupTest();
    const { session } = await authService.generateTokens(user, context);
    await service.block(user.id, actor);
    await service.unblock(user.id, actor);
    const again = await authService.generateTokens(user, context);
    playback.endUser.mockClear();

    const deleted = await service.requestDeletion(user.id, actor);
    expect(deleted).toMatchObject({ status: 'pending_deletion', statusBeforeDeletion: 'active' });
    expect(deleted!.purgeAfter!.getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(playback.endUser).toHaveBeenCalledWith(user.id);
    expect(await authService.resolveSession(user.id, again.session)).toBeNull();
    const stored = await authService.validateUser('user@example.com', 'password');
    await expect(authService.generateTokens(stored!, context)).rejects.toMatchObject({
      code: 'profile_pending_deletion',
    });
    // Neither a repeat nor an unblock changes that
    expect((await service.requestDeletion(user.id, actor))?.purgeAfter).toEqual(
      deleted!.purgeAfter
    );
    await expect(service.unblock(user.id, actor)).rejects.toMatchObject({
      code: 'profile_pending_deletion',
    });

    expect(await service.restore(user.id, actor)).toMatchObject({
      status: 'active',
      purgeAfter: null,
      statusBeforeDeletion: null,
    });
    expect(await authService.resolveSession(user.id, session)).toBeNull();

    await service.block(user.id, actor);
    await service.requestDeletion(user.id, actor);
    expect(await service.restore(user.id, actor)).toMatchObject({ status: 'blocked' });
    expect(
      auditLogService.logSecurityEvent.mock.calls.map(([event]) => event.metadata.action)
    ).toEqual([
      ...['blocked', 'unblocked', 'deletion_requested', 'restored'],
      ...['blocked', 'deletion_requested', 'restored'],
    ]);
  });

  it('deletes immediately only with the right email, and then not restorably', async () => {
    const { service, user, admin, actor } = await setupTest();
    const immediately = (email: string) =>
      service.requestDeletion(user.id, actor, { immediately: true, email });
    await expect(immediately('admin@example.com')).rejects.toMatchObject({
      code: 'email_mismatch',
    });
    expect((await database.getUserRepository().findById(user.id))?.status).toBe('active');

    await immediately(' User@Example.com ');
    await expect(service.restore(user.id, actor)).rejects.toMatchObject({
      code: 'profile_being_deleted',
    });
    await expect(service.requestDeletion(admin.id, actor)).rejects.toThrow(LastAdministratorError);
  });

  it('keeps the email of a deleted profile reserved, saying why', async () => {
    const { service, authService, user, actor } = await setupTest();
    await service.requestDeletion(user.id, actor);
    await expect(authService.createUser('user@example.com', 'password')).rejects.toMatchObject({
      code: 'profile_pending_deletion',
    });
  });

  it('changes name and email together, or neither when the email is taken', async () => {
    const { service, user, actor } = await setupTest();
    await expect(
      service.update(user.id, { displayName: 'Sam', email: 'admin@example.com' }, actor)
    ).rejects.toMatchObject({ code: 'email_taken' });
    expect((await database.getUserRepository().findById(user.id))?.displayName).toBeNull();
    expect(
      await service.update(user.id, { displayName: 'Sam', email: 'sam@example.com' }, actor)
    ).toMatchObject({ displayName: 'Sam', email: 'sam@example.com' });
  });

  it('keeps the address while audit events under it wait to be written', async () => {
    const { service, auditLogService, user, actor } = await setupTest();
    auditLogService.flush.mockResolvedValueOnce(false);
    await expect(
      service.update(user.id, { email: 'new@example.com' }, actor)
    ).rejects.toMatchObject({ code: 'audit_log_busy' });
    expect((await database.getUserRepository().findById(user.id))?.email).toBe('user@example.com');
  });

  it('audits an administrator changing their own email under the new one', async () => {
    const { service, auditLogService, admin, actor } = await setupTest();
    await service.update(admin.id, { email: 'new@example.com' }, actor);
    expect(auditLogService.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ userEmail: 'new@example.com' })
    );
  });

  it('turns AI subtitles off for one profile, auditing it once', async () => {
    const { service, admin, user, actor, auditLogService } = await setupTest();
    const users = database.getUserRepository();
    expect((await users.findById(user.id))?.canUseAiSubtitles).toBe(true);
    await service.update(user.id, { canUseAiSubtitles: false }, actor);
    await service.update(user.id, { canUseAiSubtitles: false }, actor);
    expect((await users.findById(user.id))?.canUseAiSubtitles).toBe(false);
    expect((await users.findById(admin.id))?.canUseAiSubtitles).toBe(true);
    expect(auditLogService.logSecurityEvent).toHaveBeenCalledTimes(1);
    expect(auditLogService.logSecurityEvent.mock.calls[0][0]).toMatchObject({
      metadata: { action: 'ai_subtitles_changed' },
    });
  });

  it('changes what a profile may keep, saying so once', async () => {
    const { service, user, actor, auditLogService, onStorageChanged } = await setupTest();
    const users = database.getUserRepository();
    const pool = await database.getRepository(StoragePool).save({ name: 'Friends', position: 0 });
    const limits = { storagePoolId: pool.id, canDownload: false };
    await service.update(user.id, limits, actor);
    await service.update(user.id, limits, actor);
    await service.update(user.id, { displayName: 'Eve' }, actor);
    expect(await users.findById(user.id)).toMatchObject(limits);
    expect(onStorageChanged.mock.calls).toEqual([[user.id]]);
    expect(auditLogService.logSecurityEvent.mock.calls[0][0]).toMatchObject({
      metadata: { action: 'storage_changed' },
    });
    await expect(
      service.update(user.id, { storagePoolId: crypto.randomUUID() }, actor)
    ).rejects.toMatchObject({ code: 'no_pool' });
  });

  it('signs a profile out everywhere without blocking it', async () => {
    const { service, authService, user, actor } = await setupTest();
    const { session } = await authService.generateTokens(user, context);
    await service.signOut(user.id, actor);
    expect(await authService.resolveSession(user.id, session)).toBeNull();
    expect((await authService.generateTokens(user, context)).user.id).toBe(user.id);
  });

  it('changes its own email address only with its password, staying signed in', async () => {
    const { service, authService, auditLogService, user } = await setupTest();
    const signedIn = await authService.generateTokens(user, context);
    const self = { id: user.id, email: user.email };
    await expect(service.changeOwnEmail(self, 'wrong', 'new@example.com')).rejects.toThrow(
      WrongPasswordError
    );
    await expect(service.changeOwnEmail(self, 'password', 'admin@example.com')).rejects.toThrow(
      EmailTakenError
    );
    expect(auditLogService.logSecurityEvent).not.toHaveBeenCalled();

    expect(await service.changeOwnEmail(self, 'password', 'new@example.com')).toMatchObject({
      email: 'new@example.com',
    });
    expect(await authService.validateUser('new@example.com', 'password')).not.toBeNull();
    expect(await authService.validateUser('user@example.com', 'password')).toBeNull();
    expect(await authService.resolveSession(user.id, signedIn.session)).toMatchObject({
      email: 'new@example.com',
    });
    expect(auditLogService.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: 'new@example.com',
        metadata: { action: 'email_changed', actorUserId: user.id, targetUserId: user.id },
      })
    );
  });

  it('keeps the email address when the password was changed meanwhile', async () => {
    const { service, authService, user } = await setupTest();
    const check = authService.checkPassword.bind(authService);
    jest.spyOn(authService, 'checkPassword').mockImplementationOnce(async (id, password) => {
      const hash = await check(id, password);
      await database.getUserRepository().update(id, { passwordHash: 'replaced' });
      return hash;
    });
    await expect(
      service.changeOwnEmail({ id: user.id, email: user.email }, 'password', 'new@example.com')
    ).rejects.toThrow(WrongPasswordError);
    expect(await database.getUserRepository().findById(user.id)).toMatchObject({
      email: 'user@example.com',
    });
  });

  it('changes a password and signs out the other devices only', async () => {
    const { authService, user } = await setupTest();
    const here = await authService.generateTokens(user, context);
    const there = await authService.generateTokens(user, context);

    expect(await authService.changePassword(user.id, here.session, 'wrong', 'new-password')).toBe(
      false
    );
    expect(await authService.resolveSession(user.id, there.session)).not.toBeNull();

    expect(
      await authService.changePassword(user.id, here.session, 'password', 'new-password')
    ).toBe(true);
    expect(await authService.resolveSession(user.id, here.session)).not.toBeNull();
    expect(await authService.resolveSession(user.id, there.session)).toBeNull();
    expect(await authService.validateUser('user@example.com', 'password')).toBeNull();
    expect(await authService.validateUser('user@example.com', 'new-password')).not.toBeNull();
  });

  it('changes a password once when two devices ask at the same time', async () => {
    const { authService, user } = await setupTest();
    const devices = [
      await authService.generateTokens(user, context),
      await authService.generateTokens(user, context),
    ];
    const changed = await Promise.all(
      devices.map(({ session }, index) =>
        authService.changePassword(user.id, session, 'password', `new-password-${index}`)
      )
    );
    expect(changed.filter(Boolean)).toHaveLength(1);
    const winner = changed.indexOf(true);
    expect(
      await authService.validateUser('user@example.com', `new-password-${winner}`)
    ).toBeTruthy();
    expect(await authService.resolveSession(user.id, devices[winner]!.session)).not.toBeNull();
  });

  it('changes no password for a session that has ended', async () => {
    const { authService, user } = await setupTest();
    const ended = await authService.generateTokens(user, context);
    const other = await authService.generateTokens(user, context);
    await authService.revokeSession(user.id, ended.session);
    expect(
      await authService.changePassword(user.id, ended.session, 'password', 'new-password')
    ).toBe(false);
    expect(await authService.validateUser('user@example.com', 'password')).toBeTruthy();
    expect(await authService.resolveSession(user.id, other.session)).not.toBeNull();
  });

  it('refuses a sign-in checked against a password changed since', async () => {
    const { authService, user } = await setupTest();
    const here = await authService.generateTokens(user, context);
    const checked = await authService.validateUser('user@example.com', 'password');
    await authService.changePassword(user.id, here.session, 'password', 'new-password');

    await expect(authService.generateTokens(checked!, context)).rejects.toThrow(LoginError);
    expect(await database.getRefreshTokenRepository().findActiveByUser(user.id)).toHaveLength(1);
  });

  it("lists a profile's devices and signs out only its own", async () => {
    const { authService, user, admin } = await setupTest();
    const here = await authService.generateTokens(user, context);
    const there = await authService.generateTokens(user, context);

    const devices = await authService.getDevices(user.id, here.session);
    expect(devices).toHaveLength(2);
    expect(devices.filter(device => device.current)).toHaveLength(1);
    expect(JSON.stringify(devices)).not.toContain(here.session);

    const other = devices.find(device => !device.current)!;
    expect(await authService.revokeDevice(admin.id, other.id)).toBe(false);
    expect(await authService.revokeDevice(user.id, other.id)).toBe(true);
    expect(await authService.resolveSession(user.id, there.session)).toBeNull();

    await authService.generateTokens(user, context);
    expect(await authService.revokeOtherDevices(user.id, here.session)).toBe(1);
    expect(await authService.getDevices(user.id, here.session)).toMatchObject([{ current: true }]);
  });
});
