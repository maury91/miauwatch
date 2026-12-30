jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import { noRateLimit } from '@__test-utils__/routes';
import { Hono } from 'hono';
import { join } from 'path';

import type { Database } from '@database/database';
import { PasswordReset } from '@entities/password-reset.entity';
import { ProfileInvitation } from '@entities/profile-invitation.entity';
import { User, UserRole } from '@entities/user.entity';
import { createAuditLogMiddleware } from '@middleware/audit-log.middleware';
import { handleError } from '@middleware/error-handler.middleware';
import type { InvitationLink } from '@mytypes/profile-link.types';
import { AccountLifecycleService } from '@services/auth/account-lifecycle.service';
import { AuthService } from '@services/auth/auth.service';
import { ProfileLinksService } from '@services/auth/profile-links.service';
import { ManagedProfilesService } from '@services/profile/managed-profiles.service';
import { AuditLogService } from '@services/security/audit-log.service';

import { createAdminInvitationRoutes } from './admin-invitations.routes';
import { createAuthRoutes } from './auth.routes';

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
const DAY_MS = 86_400_000;

describe('profile links', () => {
  let helper: ReturnType<typeof createTestDatabase>;
  let database: Database;
  let audit: AuditLogService;

  beforeEach(async () => {
    helper = createTestDatabase();
    database = await helper.setupTestDatabase();
    audit = new AuditLogService(database, config as never);
  });
  afterEach(async () => {
    await audit.close();
    await helper.cleanup();
  });

  const setupTest = async () => {
    const authService = new AuthService(database, audit, config as never);
    const playback = { endUser: jest.fn() };
    const lifecycle = new AccountLifecycleService({
      db: database,
      authService,
      playback,
      auditLogService: audit,
      onStatusChanged: jest.fn(),
    });
    const links = new ProfileLinksService({ db: database, lifecycle, auditLogService: audit });
    const admin = await authService.createUser('admin@example.com', 'password', UserRole.ADMIN);
    const other = await authService.createUser('other@example.com', 'password', UserRole.ADMIN);
    const user = await authService.createUser('user@example.com', 'password');
    const actor = { id: admin.id, email: admin.email };
    const otherActor = { id: other.id, email: other.email };

    // The routes as they are served, behind the audit log
    const app = new Hono();
    app.onError(handleError);
    app.use(createAuditLogMiddleware(audit));
    app.use('/admin/*', async (c, next) => {
      c.set('sessionInfo', { sessionId: 's', user: { ...actor, role: UserRole.ADMIN } });
      await next();
    });
    const deps = {
      rateLimitGuard: noRateLimit,
      authService,
      auditLogService: audit,
      profileLinksService: links,
    } as never;
    app.route('/auth', createAuthRoutes(deps));
    app.route('/admin/invitations', createAdminInvitationRoutes(deps));
    const post = (path: string, body: object) =>
      app.request(
        `http://localhost${path}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Auth-Transport': 'token' },
          body: JSON.stringify(body),
        },
        // As Bun serves it: the client's address
        { requestIP: () => ({ address: '127.0.0.1', family: 'IPv4', port: 1 }) }
      );
    const accept = (token: string, changes: object = {}) =>
      post('/auth/invitations/accept', {
        token,
        email: 'eve@example.com',
        password: 'long enough',
        displayName: 'Eve',
        ...changes,
      });
    return {
      accept,
      actor,
      admin,
      authService,
      lifecycle,
      links,
      otherActor,
      playback,
      post,
      user,
    };
  };

  const expire = (entity: typeof PasswordReset | typeof ProfileInvitation, id: string, ms = 1) =>
    database.getRepository<PasswordReset | ProfileInvitation>(entity).update(id, {
      expiresAt: new Date(Date.now() - ms),
    });

  it('creates one user from an invitation, and signs it in', async () => {
    const { post, accept, authService } = await setupTest();
    const created = await post('/admin/invitations', { label: 'Eve', email: 'eve@example.com' });
    expect(created.status).toBe(201);
    const { invitation, token } = (await created.json()) as InvitationLink;
    expect(invitation).toMatchObject({ label: 'Eve', email: 'eve@example.com', state: 'pending' });
    const days = (Date.parse(invitation.expiresAt) - Date.now()) / DAY_MS;
    expect(days).toBeCloseTo(7, 2);

    const checked = await post('/auth/invitations/check', { token });
    expect(await checked.json()).toEqual({
      state: 'pending',
      expiresAt: invitation.expiresAt,
      name: 'Eve',
      email: 'eve@example.com',
    });

    // Asking for more than an invitation gives changes nothing
    const accepted = await accept(token, { role: 'admin', status: 'active' });
    expect(accepted.status).toBe(201);
    const body = (await accepted.json()) as {
      session: string;
      tokens: { accessToken: string };
      user: object;
    };
    expect(body.user).toMatchObject({ email: 'eve@example.com', displayName: 'Eve', role: 'user' });
    expect(body.user).toHaveProperty('avatar.kind');
    expect(
      await authService.authenticateAccessToken(body.tokens.accessToken, body.session)
    ).toMatchObject({ role: UserRole.USER });

    expect(await (await post('/auth/invitations/check', { token })).json()).toEqual({
      state: 'accepted',
    });
    const again = await accept(token, { email: 'second@example.com' });
    expect(again.status).toBe(410);
    expect(await again.json()).toMatchObject({ code: 'link_used' });
  });

  it('creates one profile from twenty simultaneous acceptances', async () => {
    const { links, actor } = await setupTest();
    const { token } = await links.createInvitation({}, actor);
    const before = await database.getRepository(User).count();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, n) =>
        links.acceptInvitation(token, {
          displayName: `Eve ${n}`,
          email: `eve${n}@example.com`,
          password: 'long enough',
        })
      )
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(await database.getRepository(User).count()).toBe(before + 1);
  });

  it('keeps an invitation usable when the email address is taken', async () => {
    const { links, accept, actor } = await setupTest();
    const { token } = await links.createInvitation({}, actor);
    const taken = await accept(token, { email: 'user@example.com' });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: 'email_taken' });
    expect((await accept(token)).status).toBe(201);
  });

  it("doesn't invite an address that has a profile, and says when it is being deleted", async () => {
    const { links, lifecycle, actor, user } = await setupTest();
    const invite = () => links.createInvitation({ email: user.email }, actor);
    await expect(invite()).rejects.toMatchObject({ code: 'email_taken' });
    await lifecycle.requestDeletion(user.id, actor);
    await expect(invite()).rejects.toMatchObject({ code: 'profile_pending_deletion' });
  });

  it('refuses expired, revoked, renewed-away and made-up links', async () => {
    const { links, accept, post, actor } = await setupTest();
    const answer = async (token: string) => {
      const response = await accept(token);
      return [response.status, ((await response.json()) as { code: string }).code];
    };
    const expired = await links.createInvitation({}, actor);
    await expire(ProfileInvitation, expired.invitation.id);
    expect(await answer(expired.token)).toEqual([410, 'link_expired']);
    expect((await links.listInvitations())[0].state).toBe('expired');

    const revoked = await links.createInvitation({}, actor);
    expect(await links.revokeInvitation(revoked.invitation.id, actor)).toMatchObject({
      state: 'revoked',
    });
    expect(await answer(revoked.token)).toEqual([410, 'link_revoked']);
    await expect(links.renewInvitation(revoked.invitation.id, actor)).rejects.toMatchObject({
      code: 'invitation_revoked',
    });

    // Renewing brings an expired invitation back, with another link
    const renewed = await links.renewInvitation(expired.invitation.id, actor);
    expect(await answer(expired.token)).toEqual([404, 'link_unknown']);
    expect(await answer('made-up')).toEqual([404, 'link_unknown']);
    expect((await post('/auth/invitations/check', { token: 'made-up' })).status).toBe(404);
    expect((await accept(renewed!.token)).status).toBe(201);
    expect(await links.renewInvitation(crypto.randomUUID(), actor)).toBeNull();
  });

  it('gives the new profile the AI subtitles choice of its invitation', async () => {
    const { accept, actor, links } = await setupTest();
    const users = database.getUserRepository();
    const allowed = await links.createInvitation({}, actor);
    expect(allowed.invitation.canUseAiSubtitles).toBe(true);
    const { invitation, token } = await links.createInvitation({ canUseAiSubtitles: false }, actor);
    expect(invitation.canUseAiSubtitles).toBe(false);
    await links.updateInvitation(allowed.invitation.id, { canUseAiSubtitles: false }, actor);
    await links.updateInvitation(allowed.invitation.id, { canUseAiSubtitles: true }, actor);

    expect((await accept(token)).status).toBe(201);
    expect((await accept(allowed.token, { email: 'joe@example.com' })).status).toBe(201);
    expect((await users.findByEmail('eve@example.com'))?.canUseAiSubtitles).toBe(false);
    expect((await users.findByEmail('joe@example.com'))?.canUseAiSubtitles).toBe(true);
  });

  it('gives the new profile the storage of its invitation', async () => {
    const { accept, actor, links } = await setupTest();
    const users = database.getUserRepository();
    const plain = await links.createInvitation({}, actor);
    expect(plain.invitation).toMatchObject({ storageQuotaBytes: null, canDownload: true });
    const { invitation, token } = await links.createInvitation({ storageQuotaBytes: 5_000 }, actor);
    expect(
      await links.updateInvitation(invitation.id, { canDownload: false }, actor)
    ).toMatchObject({ storageQuotaBytes: 5_000, canDownload: false });

    expect((await accept(token)).status).toBe(201);
    expect((await accept(plain.token, { email: 'joe@example.com' })).status).toBe(201);
    expect(await users.findByEmail('eve@example.com')).toMatchObject({
      storageQuotaBytes: 5_000,
      canDownload: false,
    });
    expect(await users.findByEmail('joe@example.com')).toMatchObject({
      storageQuotaBytes: null,
      canDownload: true,
    });
  });

  it('tells no space at all from no limit in an invitation', async () => {
    const { accept, actor, links } = await setupTest();
    const users = database.getUserRepository();
    const none = await links.createInvitation({ storageQuotaBytes: 0, canDownload: false }, actor);
    const cleared = await links.createInvitation({ storageQuotaBytes: 0 }, actor);
    await links.updateInvitation(cleared.invitation.id, { storageQuotaBytes: null }, actor);

    expect((await accept(none.token)).status).toBe(201);
    expect((await accept(cleared.token, { email: 'joe@example.com' })).status).toBe(201);
    expect(await users.findByEmail('eve@example.com')).toMatchObject({
      storageQuotaBytes: 0,
      canDownload: false,
    });
    expect(await users.findByEmail('joe@example.com')).toMatchObject({ storageQuotaBytes: null });
  });

  it('changes a pending invitation, keeping its link', async () => {
    const { links, actor } = await setupTest();
    const { invitation, token } = await links.createInvitation({ label: 'Eve' }, actor);
    expect(
      await links.updateInvitation(
        invitation.id,
        { email: 'eve@example.com', expiresInDays: 30 },
        actor
      )
    ).toMatchObject({ label: 'Eve', email: 'eve@example.com' });
    expect(await links.checkInvitation(token)).toMatchObject({ email: 'eve@example.com' });
  });

  it.each(['block', 'delete', 'demote'] as const)(
    'ends the links of an administrator after a %s, and refuses to make more',
    async change => {
      const { links, lifecycle, actor, otherActor, user } = await setupTest();
      const theirs = await links.createInvitation({}, otherActor);
      const mine = await links.createInvitation({}, actor);
      // Its new link is in the other administrator's hands
      const renewed = await links.renewInvitation(
        (await links.createInvitation({}, actor)).invitation.id,
        otherActor
      );
      const reset = await links.createResetLink(user.id, otherActor);

      if (change === 'block') await lifecycle.block(otherActor.id, actor);
      if (change === 'delete') await lifecycle.requestDeletion(otherActor.id, actor);
      if (change === 'demote')
        await lifecycle.update(otherActor.id, { role: UserRole.USER }, actor);

      expect(await links.checkInvitation(theirs.token)).toEqual({ state: 'revoked' });
      expect(await links.checkInvitation(renewed!.token)).toEqual({ state: 'revoked' });
      await expect(links.checkReset(reset!.token)).rejects.toMatchObject({ code: 'link_unknown' });
      expect(await links.checkInvitation(mine.token)).toMatchObject({ state: 'pending' });
      await expect(links.createInvitation({}, otherActor)).rejects.toThrow('permissions');
      await expect(links.createResetLink(user.id, otherActor)).rejects.toThrow('permissions');
    }
  );

  it('sets a new password once, and signs the profile out everywhere', async () => {
    const { links, authService, playback, post, actor, user } = await setupTest();
    const context = {
      req: { header: () => undefined },
      env: { requestIP: () => ({ address: '127.0.0.1', family: 'IPv4', port: 1 }) },
    } as never;
    const signedIn = await authService.generateTokens(user, context);
    const earlier = await links.createResetLink(user.id, actor);
    const { token } = (await links.createResetLink(user.id, actor))!;
    expect((await post('/auth/password-reset/check', { token: earlier!.token })).status).toBe(404);
    expect(await (await post('/auth/password-reset/check', { token })).json()).toMatchObject({
      state: 'pending',
    });
    expect((await post('/auth/password-reset', { token, password: 'short' })).status).toBe(400);

    // Locked out by wrong guesses, until the reset
    const login = (password: string) => post('/auth/login', { email: user.email, password });
    for (let attempt = 0; attempt < 30; attempt++) await login('wrong');
    expect((await login('password')).status).toBe(429);

    expect((await post('/auth/password-reset', { token, password: 'new password' })).status).toBe(
      200
    );
    await expect(
      authService.authenticateAccessToken(signedIn.accessToken, signedIn.session)
    ).rejects.toThrow();
    expect(playback.endUser).toHaveBeenCalledWith(user.id);
    expect((await login('new password')).status).toBe(200);
    expect((await login('password')).status).toBe(401);

    const again = await post('/auth/password-reset', { token, password: 'another one' });
    expect(again.status).toBe(410);
    expect(await links.checkReset(token)).toEqual({ state: 'used' });
  });

  it("makes no reset link for oneself or for a profile that can't sign in", async () => {
    const { links, lifecycle, authService, actor, user } = await setupTest();
    await expect(links.createResetLink(actor.id, actor)).rejects.toMatchObject({
      code: 'own_password',
    });
    const { token } = (await links.createResetLink(user.id, actor))!;
    await lifecycle.block(user.id, actor);
    await expect(links.createResetLink(user.id, actor)).rejects.toMatchObject({
      code: 'profile_inactive',
    });
    // Blocking ended the one there was, also after an unblock
    await lifecycle.unblock(user.id, actor);
    await expect(links.resetPassword(token, 'new password')).rejects.toMatchObject({
      code: 'link_unknown',
    });
    expect(await authService.validateUser(user.email, 'password')).not.toBeNull();
    expect(await links.createResetLink(crypto.randomUUID(), actor)).toBeNull();
  });

  it('refuses an expired reset link', async () => {
    const { links, actor, user } = await setupTest();
    const { token } = (await links.createResetLink(user.id, actor))!;
    const { id } = await database.getRepository(PasswordReset).findOneByOrFail({ userId: user.id });
    await expire(PasswordReset, id);
    expect(await links.checkReset(token)).toEqual({ state: 'expired' });
    await expect(links.resetPassword(token, 'new password')).rejects.toMatchObject({
      code: 'link_expired',
    });
  });

  it('ends a reset link when the profile changes its password itself', async () => {
    const { links, authService, actor, user, post } = await setupTest();
    const { token } = (await links.createResetLink(user.id, actor))!;
    const login = await post('/auth/login', { email: user.email, password: 'password' });
    const { session } = (await login.json()) as { session: string };
    expect(await authService.changePassword(user.id, session, 'password', 'my own one')).toBe(true);
    await expect(links.checkReset(token)).rejects.toMatchObject({ code: 'link_unknown' });
  });

  it('writes no token to the database or the audit log', async () => {
    const { links, accept, post, actor, user } = await setupTest();
    const { token } = await links.createInvitation({}, actor);
    const reset = (await links.createResetLink(user.id, actor))!;
    await post('/auth/invitations/check', { token });
    await accept(token);
    await accept(token);
    await post('/auth/password-reset/check', { token: reset.token });
    await post('/auth/password-reset', { token: reset.token, password: 'new password' });
    await audit.flush();
    const query = (sql: string) => database.getRepository(User).query(sql);
    let rows = '';
    for (const { name } of await query(`SELECT name FROM sqlite_master WHERE type = 'table'`))
      rows += JSON.stringify(await query(`SELECT * FROM "${name}"`));
    expect(rows).toContain('/auth/invitations/accept');
    expect(rows).not.toContain(token);
    expect(rows).not.toContain(reset.token);
  });

  it('shows what was done with links in the activity', async () => {
    const { links, accept, actor, user } = await setupTest();
    const managed = new ManagedProfilesService(
      database,
      {} as never,
      audit,
      {} as never,
      {} as never,
      {} as never
    );
    const { token, invitation } = await links.createInvitation({}, actor);
    await links.updateInvitation(invitation.id, { label: 'Eve' }, actor);
    await accept(token);
    const reset = (await links.createResetLink(user.id, actor))!;
    await links.resetPassword(reset.token, 'new password');
    const { items } = await managed.activity();
    const name = (profile: { name: string } | null) => profile?.name ?? null;
    expect(
      new Set(
        items
          .filter(({ action }) => action !== 'created')
          .map(entry => `${entry.action}: ${name(entry.actor)} > ${name(entry.target)}`)
      )
    ).toEqual(
      new Set([
        'invitation_created: admin@example.com > null',
        'invitation_updated: admin@example.com > null',
        'invitation_accepted: admin@example.com > Eve',
        'reset_link_created: admin@example.com > user@example.com',
        'password_reset: user@example.com > user@example.com',
      ])
    );
  });

  it('deletes links a while after they ended', async () => {
    const { links, actor, user } = await setupTest();
    const old = await links.createInvitation({}, actor);
    const recent = await links.createInvitation({}, actor);
    await links.createInvitation({}, actor);
    await links.createResetLink(user.id, actor);
    await expire(ProfileInvitation, old.invitation.id, 31 * DAY_MS);
    await expire(ProfileInvitation, recent.invitation.id, 29 * DAY_MS);
    expect(await links.cleanup()).toBe(1);
    expect(await links.cleanup(new Date(Date.now() + 40 * DAY_MS))).toBe(3);
  });

  describe('reset-password command', () => {
    // As it runs beside the server. In this process it would close the database file with an SQLite
    // of its own, which drops the locks of the server's
    const resetPassword = (email: string, dataDir = helper.getTestDir()) => {
      const { exitCode, stdout, stderr } = Bun.spawnSync(
        [process.execPath, join(import.meta.dir, '../commands/reset-password.ts'), email],
        { env: { ...process.env, DATA_DIR: dataDir } }
      );
      const output = stdout.toString();
      return {
        exitCode,
        output,
        error: stderr.toString(),
        token: output.match(/^ *\/reset-password#(\S+)$/m)?.[1] ?? '',
      };
    };

    it('makes a link the server accepts, while the server has the database open', async () => {
      const { links, authService, actor, user } = await setupTest();
      const earlier = (await links.createResetLink(user.id, actor))!;
      const { output, token } = resetPassword('USER@example.com');
      expect(output).toContain('a new password for user@example.com:');
      await expect(links.checkReset(earlier.token)).rejects.toMatchObject({ code: 'link_unknown' });
      const check = await links.checkReset(token);
      expect(check.state).toBe('pending');
      if (check.state === 'pending')
        expect((Date.parse(check.expiresAt) - Date.now()) / DAY_MS).toBeCloseTo(1, 2);
      await links.resetPassword(token, 'new password');
      expect(await authService.validateUser(user.email, 'new password')).not.toBeNull();
      const managed = new ManagedProfilesService(
        database,
        {} as never,
        audit,
        {} as never,
        {} as never,
        {} as never
      );
      // Nobody signed in made this one, unlike the earlier link
      expect((await managed.activity()).items).toContainEqual(
        expect.objectContaining({
          action: 'reset_link_created',
          actor: null,
          target: { id: user.id, name: user.email },
        })
      );
    });

    it('explains what is wrong', async () => {
      const { lifecycle, actor, user } = await setupTest();
      const refusal = (...args: Parameters<typeof resetPassword>) => {
        const { error, exitCode, token } = resetPassword(...args);
        expect({ exitCode, token }).toEqual({ exitCode: 1, token: '' });
        return error;
      };
      expect(refusal('nobody@example.com')).toMatch(
        /No profile uses nobody@example\.com\. Administrators: .*admin@example\.com/
      );
      await lifecycle.block(user.id, actor);
      expect(refusal(user.email)).toContain('blocked');
      expect(refusal(user.email, '/nowhere')).toContain('DATA_DIR');
    });

    it('asks which profile is meant when addresses differ only in case', async () => {
      const { authService, links } = await setupTest();
      const other = await authService.createUser('User@example.com', 'password');
      const unclear = resetPassword('USER@example.com');
      expect(unclear.exitCode).toBe(1);
      expect(unclear.error).toContain('user@example.com');
      expect(unclear.error).toContain('User@example.com');

      const { token } = resetPassword('User@example.com');
      await links.resetPassword(token, 'new password');
      expect((await authService.validateUser(other.email, 'new password'))?.id).toBe(other.id);
      expect(await authService.validateUser('user@example.com', 'password')).not.toBeNull();
    });
  });
});
