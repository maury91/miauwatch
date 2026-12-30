import { zValidator } from '@hono/zod-validator';
import { logger } from '@logger';
import { Hono } from 'hono';
import { z } from 'zod';

import { type User, UserRole } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';
import { authGuard } from '@middleware/auth.middleware';
import type {
  DeleteProfileResponse,
  ManagedProfile,
  ManagedProfileListItem,
  ProfileActivityPage,
  ProfileDeletionPreview,
} from '@mytypes/managed-profile.types';
import type { PasswordResetLink } from '@mytypes/profile-link.types';
import { toManagedProfile } from '@services/profile/managed-profiles.service';

import type { RouteDeps } from './common.types';
import { displayNameSchema, storageQuotaSchema } from './profile.schema';

const profileParam = z.object({ id: z.uuid() });

/** `next` of the previous activity page: the time and id of its last event. */
const activityCursor = z
  .string()
  .transform(value => {
    const [at, id] = value.split('_');
    return { at: new Date(at), id };
  })
  .pipe(z.object({ at: z.date(), id: z.uuid() }));

function found<T>(profile: T | null): T {
  if (!profile) throw new HttpError(404, 'Profile not found');
  return profile;
}

const managed = (user: User | null): ManagedProfile => toManagedProfile(found(user));

/** Administrators' profile management, mounted under `/api/admin/profiles`. */
export const createAdminProfileRoutes = ({
  rateLimitGuard,
  accountLifecycleService: lifecycle,
  managedProfilesService,
  profilePurgeService,
  profileLinksService,
  storageRequestsService,
}: Pick<
  RouteDeps,
  | 'accountLifecycleService'
  | 'managedProfilesService'
  | 'profileLinksService'
  | 'profilePurgeService'
  | 'rateLimitGuard'
  | 'storageRequestsService'
>) =>
  new Hono()
    .get('/', rateLimitGuard(5), authGuard(UserRole.ADMIN), async c =>
      c.json((await managedProfilesService.list()) satisfies ManagedProfileListItem[])
    )
    .get(
      '/activity',
      // A change reloads every page shown
      rateLimitGuard(20),
      authGuard(UserRole.ADMIN),
      zValidator('query', z.object({ before: activityCursor.optional() })),
      async c =>
        c.json(
          (await managedProfilesService.activity(
            c.req.valid('query').before
          )) satisfies ProfileActivityPage
        )
    )
    .patch(
      '/:id',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      zValidator(
        'json',
        z
          .object({
            displayName: displayNameSchema.optional(),
            email: z.email().optional(),
            role: z.enum(UserRole).optional(),
            storageQuotaBytes: storageQuotaSchema.nullable().optional(),
            canDownload: z.boolean().optional(),
            canUseAiSubtitles: z.boolean().optional(),
          })
          .strict()
      ),
      async c =>
        c.json(
          managed(
            await lifecycle.update(
              c.req.valid('param').id,
              c.req.valid('json'),
              c.get('sessionInfo').user
            )
          )
        )
    )
    .post(
      '/:id/block',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c =>
        c.json(managed(await lifecycle.block(c.req.valid('param').id, c.get('sessionInfo').user)))
    )
    .post(
      '/:id/unblock',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c =>
        c.json(managed(await lifecycle.unblock(c.req.valid('param').id, c.get('sessionInfo').user)))
    )
    .post(
      '/:id/restore',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c =>
        c.json(managed(await lifecycle.restore(c.req.valid('param').id, c.get('sessionInfo').user)))
    )
    .post(
      '/:id/reset-link',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c =>
        c.json(
          found(
            await profileLinksService.createResetLink(
              c.req.valid('param').id,
              c.get('sessionInfo').user
            )
          ) satisfies PasswordResetLink,
          201
        )
    )
    // Answers the request for more storage the administrator saw: yes sets the profile's quota
    .post(
      '/:id/storage-request',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      zValidator(
        'json',
        z.discriminatedUnion('answer', [
          z
            .object({
              answer: z.literal('approve'),
              requestId: z.uuid(),
              storageQuotaBytes: storageQuotaSchema.nullable(),
            })
            .strict(),
          z.object({ answer: z.literal('decline'), requestId: z.uuid() }).strict(),
        ])
      ),
      async c => {
        const { id } = c.req.valid('param');
        const answer = c.req.valid('json');
        const { user: actor } = c.get('sessionInfo');
        const answered =
          answer.answer === 'approve'
            ? await storageRequestsService.approve(
                id,
                answer.requestId,
                answer.storageQuotaBytes,
                actor
              )
            : await storageRequestsService.decline(id, answer.requestId, actor);
        if (!answered)
          throw new HttpError(404, 'This profile is not asking for storage any more', {
            code: 'no_request',
          });
        return c.json({ success: true as const });
      }
    )
    .delete(
      '/:id/sessions',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c =>
        c.json(managed(await lifecycle.signOut(c.req.valid('param').id, c.get('sessionInfo').user)))
    )
    .get(
      '/:id/deletion',
      rateLimitGuard(5),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c =>
        c.json(
          found(
            await managedProfilesService.deletionPreview(c.req.valid('param').id)
          ) satisfies ProfileDeletionPreview
        )
    )
    .delete(
      '/:id',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      async c => {
        const profile = managed(
          await lifecycle.requestDeletion(c.req.valid('param').id, c.get('sessionInfo').user)
        );
        return c.json({ state: 'pending', profile } satisfies DeleteProfileResponse);
      }
    )
    // Apart from DELETE: this can't be undone, so it needs the email address typed in a body
    .post(
      '/:id/erase',
      rateLimitGuard(1),
      authGuard(UserRole.ADMIN),
      zValidator('param', profileParam),
      zValidator('json', z.object({ email: z.string() }).strict()),
      async c => {
        const { id } = c.req.valid('param');
        const profile = await lifecycle.requestDeletion(id, c.get('sessionInfo').user, {
          immediately: true,
          email: c.req.valid('json').email,
        });
        found(profile);
        try {
          await profilePurgeService.purge(id);
          return c.json({ state: 'deleted' } as DeleteProfileResponse);
        } catch (error) {
          // It has lost its access; the daily cleanup finishes once the services answer
          logger.warn('ProfilePurge', `Could not erase profile ${id} yet`, error);
          return c.json({ state: 'pending', profile: managed(profile) } as DeleteProfileResponse);
        }
      }
    );
