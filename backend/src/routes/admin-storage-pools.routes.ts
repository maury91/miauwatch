import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';

import { UserRole } from '@entities/user.entity';
import { authGuard } from '@middleware/auth.middleware';
import type { StoragePoolsResponse } from '@mytypes/storage-pool.types';

import type { RouteDeps } from './common.types';
import { displayNameSchema } from './profile.schema';

const poolParam = z.object({ id: z.uuid() });
const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const poolDetails = z
  .object({
    name: displayNameSchema,
    maxBytes: bytes.min(1).nullable(),
    guaranteedBytes: bytes,
    /** Only ever taken over by another pool. */
    isDefault: z.literal(true).optional(),
  })
  .strict();

/**
 * The pools profiles share storage in, mounted under `/api/admin/storage-pools`. Every change
 * answers with all of them, as it may concern more than one.
 */
export const createAdminStoragePoolRoutes = ({
  rateLimitGuard,
  storagePoolsService: pools,
}: Pick<RouteDeps, 'rateLimitGuard' | 'storagePoolsService'>) =>
  new Hono()
    .get('/', rateLimitGuard(5), authGuard(UserRole.ADMIN), async c =>
      c.json((await pools.list()) satisfies StoragePoolsResponse)
    )
    .post(
      '/',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('json', poolDetails),
      async c => {
        await pools.create(c.req.valid('json'), c.get('sessionInfo').user);
        return c.json((await pools.list()) satisfies StoragePoolsResponse, 201);
      }
    )
    .put(
      '/order',
      rateLimitGuard(5),
      authGuard(UserRole.ADMIN),
      zValidator('json', z.object({ ids: z.array(z.uuid()).max(100) }).strict()),
      async c => {
        await pools.reorder([...new Set(c.req.valid('json').ids)], c.get('sessionInfo').user);
        return c.json((await pools.list()) satisfies StoragePoolsResponse);
      }
    )
    .patch(
      '/:id',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', poolParam),
      zValidator('json', poolDetails.partial()),
      async c => {
        await pools.update(c.req.valid('param').id, c.req.valid('json'), c.get('sessionInfo').user);
        return c.json((await pools.list()) satisfies StoragePoolsResponse);
      }
    )
    .delete(
      '/:id',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', poolParam),
      // Where its profiles and invitations go
      zValidator('json', z.object({ moveTo: z.uuid() }).strict()),
      async c => {
        await pools.remove(
          c.req.valid('param').id,
          c.req.valid('json').moveTo,
          c.get('sessionInfo').user
        );
        return c.json((await pools.list()) satisfies StoragePoolsResponse);
      }
    );
