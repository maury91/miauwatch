import { noRateLimit } from '@__test-utils__/routes';
import { Hono } from 'hono';

import { UserRole } from '@entities/user.entity';
import { LastAdministratorError } from '@errors/auth.errors';
import { handleError } from '@middleware/error-handler.middleware';

import { createAdminProfileRoutes } from './admin-profiles.routes';

const ID = '7f1c1a8e-6f3b-4c55-9a41-2b7c6c3f9d10';
const stored = {
  id: ID,
  email: 'user@example.com',
  passwordHash: 'secret-hash',
  displayName: 'Sam',
  role: UserRole.USER,
  status: 'blocked',
  statusChangedAt: new Date('2026-12-27T10:00:00Z'),
  purgeAfter: null,
  createdAt: new Date('2026-12-01T10:00:00Z'),
};

const setupTest = (role: UserRole = UserRole.ADMIN) => {
  const accountLifecycleService = {
    block: jest.fn().mockResolvedValue(stored),
    unblock: jest.fn().mockResolvedValue({ ...stored, status: 'active' }),
    update: jest.fn().mockResolvedValue({ ...stored, role: UserRole.ADMIN }),
    restore: jest.fn().mockResolvedValue({ ...stored, status: 'active' }),
    signOut: jest.fn().mockResolvedValue(stored),
    requestDeletion: jest.fn().mockResolvedValue({ ...stored, status: 'pending_deletion' }),
  };
  const profilePurgeService = { purge: jest.fn().mockResolvedValue(true) };
  const managedProfilesService = {
    list: jest.fn().mockResolvedValue([]),
    activity: jest.fn().mockResolvedValue({ items: [], next: null }),
    deletionPreview: jest.fn().mockResolvedValue(null),
  };
  const profileLinksService = {
    createResetLink: jest.fn().mockResolvedValue({ token: 'token', expiresAt: 'later' }),
  };
  const storageRequestsService = {
    approve: jest.fn().mockResolvedValue(true),
    decline: jest.fn().mockResolvedValue(false),
  };
  const actor = { id: 'admin-1', email: 'admin@example.com', role };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('sessionInfo', { sessionId: 'session-1', user: actor });
    await next();
  });
  app.route(
    '/',
    createAdminProfileRoutes({
      rateLimitGuard: noRateLimit,
      accountLifecycleService: accountLifecycleService as never,
      profilePurgeService: profilePurgeService as never,
      managedProfilesService: managedProfilesService as never,
      profileLinksService: profileLinksService as never,
      storageRequestsService: storageRequestsService as never,
    })
  );
  app.onError(handleError);
  return {
    app,
    accountLifecycleService,
    profilePurgeService,
    managedProfilesService,
    storageRequestsService,
    actor,
  };
};

describe('admin profile routes', () => {
  it('blocks a profile without sending its credentials', async () => {
    const { app, accountLifecycleService, actor } = setupTest();
    const response = await app.request(`/${ID}/block`, { method: 'POST' });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain('secret-hash');
    expect(JSON.parse(body)).toMatchObject({ id: ID, status: 'blocked' });
    expect(accountLifecycleService.block).toHaveBeenCalledWith(ID, actor);
  });

  it('refuses regular users everywhere', async () => {
    const { app, accountLifecycleService } = setupTest(UserRole.USER);
    const responses = await Promise.all([
      app.request('/'),
      app.request('/activity'),
      app.request(`/${ID}/deletion`),
      app.request(`/${ID}`, { method: 'DELETE' }),
      app.request(`/${ID}/sessions`, { method: 'DELETE' }),
      app.request(`/${ID}/reset-link`, { method: 'POST' }),
      app.request(`/${ID}/restore`, { method: 'POST' }),
      app.request(`/${ID}/erase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: stored.email }),
      }),
      app.request(`/${ID}/block`, { method: 'POST' }),
      app.request(`/${ID}/unblock`, { method: 'POST' }),
      app.request(`/${ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'admin' }),
      }),
    ]);
    expect(responses.map(response => response.status)).toEqual(Array(11).fill(403));
    expect(accountLifecycleService.update).not.toHaveBeenCalled();
  });

  it('answers 409 for the last administrator and 404 for an unknown profile', async () => {
    const { app, accountLifecycleService } = setupTest();
    accountLifecycleService.block.mockRejectedValueOnce(new LastAdministratorError());
    const last = await app.request(`/${ID}/block`, { method: 'POST' });
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ code: 'last_administrator' });

    accountLifecycleService.unblock.mockResolvedValueOnce(null);
    expect((await app.request(`/${ID}/unblock`, { method: 'POST' })).status).toBe(404);
  });

  it("changes a profile's storage, and refuses a size that is none", async () => {
    const { app, accountLifecycleService, actor } = setupTest();
    const patch = (body: object) =>
      app.request(`/${ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await patch({ storageQuotaBytes: null, canDownload: false })).status).toBe(200);
    expect(accountLifecycleService.update).toHaveBeenCalledWith(
      ID,
      { storageQuotaBytes: null, canDownload: false },
      actor
    );
    expect((await patch({ storageQuotaBytes: -1 })).status).toBe(400);
  });

  it("answers a profile's request for storage", async () => {
    const { app, storageRequestsService, actor } = setupTest();
    const requestId = crypto.randomUUID();
    const answer = (body: object) =>
      app.request(`/${ID}/storage-request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await answer({ answer: 'approve', requestId, storageQuotaBytes: 5_000 })).status).toBe(
      200
    );
    expect(storageRequestsService.approve).toHaveBeenCalledWith(ID, requestId, 5_000, actor);
    // Another administrator answered it meanwhile
    expect((await answer({ answer: 'decline', requestId })).status).toBe(404);
    expect((await answer({ answer: 'decline' })).status).toBe(400);
    expect((await answer({ answer: 'approve', requestId })).status).toBe(400);
  });

  it('changes whether a profile may use AI subtitles', async () => {
    const { app, accountLifecycleService, actor } = setupTest();
    const patch = (canUseAiSubtitles: unknown) =>
      app.request(`/${ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ canUseAiSubtitles }),
      });
    expect((await patch(false)).status).toBe(200);
    expect(accountLifecycleService.update).toHaveBeenCalledWith(
      ID,
      { canUseAiSubtitles: false },
      actor
    );
    expect((await patch('no')).status).toBe(400);
  });

  it('says whether an immediate deletion finished or waits for a service', async () => {
    const { app, accountLifecycleService, profilePurgeService, actor } = setupTest();
    const erase = () =>
      app.request(`/${ID}/erase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: stored.email }),
      });
    expect(await (await erase()).json()).toEqual({ state: 'deleted' });
    expect(accountLifecycleService.requestDeletion).toHaveBeenCalledWith(ID, actor, {
      immediately: true,
      email: stored.email,
    });
    profilePurgeService.purge.mockRejectedValueOnce(new Error('list service is away'));
    expect(await (await erase()).json()).toMatchObject({ state: 'pending', profile: { id: ID } });
  });

  it('continues the activity after the time and id of the last event', async () => {
    const { app, managedProfilesService } = setupTest();
    const at = '2026-12-27T10:00:00.000Z';
    expect((await app.request(`/activity?before=${at}_${ID}`)).status).toBe(200);
    expect(managedProfilesService.activity).toHaveBeenCalledWith({ at: new Date(at), id: ID });
    for (const before of [at, `x_${ID}`, `${at}_x`])
      expect((await app.request(`/activity?before=${before}`)).status).toBe(400);
  });

  it('starts the recovery period on DELETE without erasing anything', async () => {
    const { app, profilePurgeService } = setupTest();
    const response = await app.request(`/${ID}`, { method: 'DELETE' });
    expect(await response.json()).toMatchObject({ profile: { status: 'pending_deletion' } });
    expect(profilePurgeService.purge).not.toHaveBeenCalled();
  });
});
