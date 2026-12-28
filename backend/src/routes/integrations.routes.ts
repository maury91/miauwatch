import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';

import { authGuard } from '@middleware/auth.middleware';

import type { RouteDeps } from './common.types';

const moveSchema = z.object({ accept: z.boolean() }).strict();

const settingsSchema = z
  .object({
    scrobble: z.boolean().optional(),
    syncHistory: z.boolean().optional(),
    syncWatchlist: z.boolean().optional(),
  })
  .strict();

export const createIntegrationRoutes = ({
  rateLimitGuard,
  listService,
  listClient,
  traktSyncService,
}: Pick<RouteDeps, 'listClient' | 'listService' | 'rateLimitGuard' | 'traktSyncService'>) => {
  return (
    new Hono()
      .post('/trakt/authorization', rateLimitGuard(2), authGuard(), async c => {
        const { user } = c.get('sessionInfo');
        return c.json(await listClient.beginTraktConnection(user.id));
      })
      .post(
        '/trakt/authorization/:authorizationId/check',
        rateLimitGuard(1),
        authGuard(),
        async c => {
          const { user } = c.get('sessionInfo');
          const result = await listClient.checkTraktConnection(
            user.id,
            c.req.param('authorizationId')
          );
          if (result.state === 'connected') {
            if (result.association.settings) traktSyncService.request(user.id);
            // A list service from before the settings: its watchlist is imported when connecting
            else await listService.reconcileRemoteWatchlist(user.id);
          }
          return c.json(result);
        }
      )
      /** Another profile has the Trakt account just signed in to: take it over, or leave it there. */
      .post(
        '/trakt/authorization/:authorizationId/move',
        rateLimitGuard(1),
        authGuard(),
        zValidator('json', moveSchema),
        async c => {
          const { user } = c.get('sessionInfo');
          const result = await listClient.moveTraktConnection(
            user.id,
            c.req.param('authorizationId'),
            c.req.valid('json').accept
          );
          if (result.state === 'connected') traktSyncService.request(user.id);
          return c.json(result);
        }
      )
      .get('/trakt/association', rateLimitGuard(5), authGuard(), async c => {
        const { user } = c.get('sessionInfo');
        return c.json(await listClient.getTraktAssociation(user.id));
      })
      .patch(
        '/trakt/association',
        rateLimitGuard(2),
        authGuard(),
        zValidator('json', settingsSchema),
        async c => {
          const { user } = c.get('sessionInfo');
          const settings = c.req.valid('json');
          const association = await listClient.updateTraktSettings(user.id, settings);
          if (settings.syncWatchlist || settings.syncHistory) traktSyncService.request(user.id);
          return c.json(association);
        }
      )
      .post('/trakt/sync', rateLimitGuard(1), authGuard(), async c => {
        const { user } = c.get('sessionInfo');
        const state = await listClient.syncTrakt(user.id);
        if (state === 'started') traktSyncService.request(user.id);
        return c.json({ state });
      })
      .delete('/trakt/association', rateLimitGuard(1), authGuard(), async c => {
        const { user } = c.get('sessionInfo');
        await listClient.disconnectTrakt(user.id);
        return c.json({ connected: false, provider: 'trakt', accountId: null, username: null });
      })
  );
};
