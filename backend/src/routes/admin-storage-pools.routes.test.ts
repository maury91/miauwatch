jest.mock('@logger');

import { Hono } from 'hono';

import { UserRole } from '@entities/user.entity';
import { handleError } from '@middleware/error-handler.middleware';

import { createAdminStoragePoolRoutes } from './admin-storage-pools.routes';

const ID = '7f0cbb2e-5fb4-4f0c-8f36-0d1f7f3c1c11';
const OTHER = '0d6f4f0a-3d0c-4d7f-9f43-5c1a4f0e2b22';
const list = { pools: [], limitBytes: 300, targetBytes: 200 };

const setupTest = (role = UserRole.ADMIN) => {
  const service = {
    list: jest.fn().mockResolvedValue(list),
    create: jest.fn().mockResolvedValue(undefined),
    update: jest.fn().mockResolvedValue(undefined),
    reorder: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const actor = { id: 'admin-1', email: 'admin@example.com', role };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('sessionInfo', { sessionId: 'session-1', user: actor });
    await next();
  });
  app.route(
    '/',
    createAdminStoragePoolRoutes({
      rateLimitGuard: () => async (_, next) => next(),
      storagePoolsService: service as never,
    })
  );
  app.onError(handleError);
  const send = (method: string, path: string, body?: object) =>
    app.request(path, {
      method,
      ...(body && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
  return { service, actor, send };
};

const pool = { name: 'Friends', maxBytes: null, guaranteedBytes: 0 };

describe('admin storage pool routes', () => {
  it('answers every change with all pools', async () => {
    const { service, actor, send } = setupTest();
    const responses = [
      await send('GET', '/'),
      await send('POST', '/', pool),
      await send('PATCH', `/${ID}`, { isDefault: true }),
      await send('PUT', '/order', { ids: [OTHER, ID] }),
      await send('DELETE', `/${ID}`, { moveTo: OTHER }),
    ];
    expect(responses.map(({ status }) => status)).toEqual([200, 201, 200, 200, 200]);
    for (const response of responses) expect(await response.json()).toEqual(list);
    expect(service.create).toHaveBeenCalledWith(pool, actor);
    expect(service.update).toHaveBeenCalledWith(ID, { isDefault: true }, actor);
    expect(service.reorder).toHaveBeenCalledWith([OTHER, ID], actor);
    expect(service.remove).toHaveBeenCalledWith(ID, OTHER, actor);
  });

  it('refuses what is not a pool', async () => {
    const { send } = setupTest();
    const statuses = [
      await send('POST', '/', { ...pool, name: ' ' }),
      await send('POST', '/', { ...pool, maxBytes: 0 }),
      await send('PATCH', `/${ID}`, { guaranteedBytes: -1 }),
      await send('PATCH', `/${ID}`, { isDefault: false }),
      await send('DELETE', `/${ID}`, {}),
    ].map(({ status }) => status);
    expect(statuses).toEqual(Array(5).fill(400));
  });

  it('is for administrators', async () => {
    const { service, send } = setupTest(UserRole.USER);
    const statuses = [
      await send('GET', '/'),
      await send('POST', '/', pool),
      await send('PATCH', `/${ID}`, {}),
      await send('PUT', '/order', { ids: [] }),
      await send('DELETE', `/${ID}`, { moveTo: OTHER }),
    ].map(({ status }) => status);
    expect(statuses).toEqual(Array(5).fill(403));
    expect(service.remove).not.toHaveBeenCalled();
  });
});
