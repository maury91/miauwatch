import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';

import { InvalidTokenError } from '@errors/auth.errors';
import { authGuard } from '@middleware/auth.middleware';
import { playableFromKey } from '@mytypes/playable.types';

import type { RouteDeps } from './common.types';

const MAX_PAGE = 100;
/** A long show has a thousand episodes; the body limit allows about five times that. */
const MAX_REMOVED_AT_ONCE = 5_000;

const queryId = z.coerce.number().int().positive().safe();

const listSchema = z.object({
  kind: z.enum(['episode', 'movie']).optional(),
  showMediaId: queryId.optional(),
  seasonNumber: z.coerce.number().int().nonnegative().optional(),
  watched: z
    .enum(['true', 'false'])
    .transform(value => value === 'true')
    .optional(),
  sort: z.enum(['added', 'lastWatched', 'size']).default('added'),
  order: z.enum(['asc', 'desc']).default('desc'),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(50),
});

const removeSchema = z
  .object({
    ids: z
      .array(
        z
          .string()
          .max(64)
          .refine(key => playableFromKey(key) !== null)
      )
      .min(1)
      .max(MAX_REMOVED_AT_ONCE),
    /** Only say what removing them would do. */
    dryRun: z.boolean().optional(),
  })
  .strict();

/** Apps from before pools also say how much they would like, which is left out. */
const storageRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .transform(message => message || null),
});

/** What is on the server for the signed-in profile, mounted under `/api/library`. */
export const createLibraryRoutes = ({
  rateLimitGuard,
  libraryViewService,
  profileLibraryService,
  storageRequestsService,
}: Pick<
  RouteDeps,
  'libraryViewService' | 'profileLibraryService' | 'rateLimitGuard' | 'storageRequestsService'
>) =>
  new Hono()
    .get('/', rateLimitGuard(10), authGuard(), zValidator('query', listSchema), async c =>
      c.json(await libraryViewService.list(c.get('sessionInfo').user.id, c.req.valid('query')))
    )
    .get('/summary', rateLimitGuard(10), authGuard(), async c => {
      const summary = await libraryViewService.summary(c.get('sessionInfo').user.id);
      if (!summary) throw new InvalidTokenError();
      return c.json(summary);
    })
    .post('/remove', rateLimitGuard(5), authGuard(), zValidator('json', removeSchema), async c => {
      const { ids, dryRun = false } = c.req.valid('json');
      const { user } = c.get('sessionInfo');
      return c.json(await profileLibraryService.remove(user.id, ids, { dryRun, role: user.role }));
    })
    .post(
      '/storage-request',
      rateLimitGuard(1),
      authGuard(),
      zValidator('json', storageRequestSchema),
      async c => {
        const { message } = c.req.valid('json');
        return c.json(await storageRequestsService.ask(c.get('sessionInfo').user.id, message));
      }
    );
