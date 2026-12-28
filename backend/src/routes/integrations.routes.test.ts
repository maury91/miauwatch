import { noRateLimit } from '@__test-utils__/routes';
import { Hono } from 'hono';

import { handleError } from '@middleware/error-handler.middleware';

import { createIntegrationRoutes } from './integrations.routes';

const setupTest = () => {
  const association = {
    connected: true,
    provider: 'trakt',
    accountId: 'a',
    username: 'alice',
    settings: { scrobble: true, syncHistory: true, syncWatchlist: false },
  };
  const listClient = {
    checkTraktConnection: jest.fn().mockResolvedValue({ state: 'connected', association }),
    moveTraktConnection: jest.fn().mockResolvedValue({ state: 'connected', association }),
    updateTraktSettings: jest.fn().mockResolvedValue(association),
    syncTrakt: jest.fn().mockResolvedValue('started'),
  };
  const listService = { reconcileRemoteWatchlist: jest.fn() };
  const traktSyncService = { request: jest.fn() };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('sessionInfo', { sessionId: 's', user: { id: 'user' } } as never);
    await next();
  });
  app.onError(handleError);
  app.route(
    '/',
    createIntegrationRoutes({
      rateLimitGuard: noRateLimit,
      listClient: listClient as never,
      listService: listService as never,
      traktSyncService: traktSyncService as never,
    })
  );
  const send = (method: string, path: string, body?: object) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return { association, listClient, listService, traktSyncService, send };
};

describe('integration routes', () => {
  it('imports the watchlist on connecting only for a list service without settings', async () => {
    const { association, listClient, listService, traktSyncService, send } = setupTest();
    await send('POST', '/trakt/authorization/1/check');
    expect(listService.reconcileRemoteWatchlist).not.toHaveBeenCalled();
    expect(traktSyncService.request).toHaveBeenCalledWith('user');

    listClient.checkTraktConnection.mockResolvedValue({
      state: 'connected',
      association: { ...association, settings: undefined },
    });
    await send('POST', '/trakt/authorization/1/check');
    expect(listService.reconcileRemoteWatchlist).toHaveBeenCalledWith('user');
  });

  it('passes the answer to an account in use on, and only an answer', async () => {
    const { listClient, send, traktSyncService } = setupTest();
    expect((await send('POST', '/trakt/authorization/1/move', {})).status).toBe(400);
    listClient.moveTraktConnection.mockResolvedValueOnce({ state: 'denied' });
    await send('POST', '/trakt/authorization/1/move', { accept: false });
    expect(listClient.moveTraktConnection).toHaveBeenCalledWith('user', '1', false);
    expect(traktSyncService.request).not.toHaveBeenCalled();
    await send('POST', '/trakt/authorization/1/move', { accept: true });
    expect(traktSyncService.request).toHaveBeenCalledWith('user');
  });

  it('changes settings, and synchronizes when asked', async () => {
    const { listClient, send, traktSyncService } = setupTest();
    expect((await send('PATCH', '/trakt/association', { other: true })).status).toBe(400);
    await send('PATCH', '/trakt/association', { scrobble: false });
    expect(listClient.updateTraktSettings).toHaveBeenCalledWith('user', { scrobble: false });
    expect(traktSyncService.request).not.toHaveBeenCalled();
    await send('PATCH', '/trakt/association', { syncWatchlist: true });
    expect(traktSyncService.request).toHaveBeenCalledTimes(1);

    listClient.syncTrakt.mockResolvedValueOnce('too_soon');
    expect(await (await send('POST', '/trakt/sync')).json()).toEqual({ state: 'too_soon' });
    expect(traktSyncService.request).toHaveBeenCalledTimes(1);
    await send('POST', '/trakt/sync');
    expect(traktSyncService.request).toHaveBeenCalledTimes(2);
  });
});
