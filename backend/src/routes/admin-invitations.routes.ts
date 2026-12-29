import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';

import { UserRole } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';
import { authGuard } from '@middleware/auth.middleware';
import type { Invitation, InvitationLink } from '@mytypes/profile-link.types';

import type { RouteDeps } from './common.types';
import { displayNameSchema, storageQuotaSchema } from './profile.schema';

const invitationParam = z.object({ id: z.uuid() });

const invitationDetails = z
  .object({
    label: displayNameSchema.nullable().optional(),
    email: z.email().nullable().optional(),
    expiresInDays: z.number().int().min(1).max(30).optional(),
    storageQuotaBytes: storageQuotaSchema.nullable().optional(),
    canDownload: z.boolean().optional(),
    canUseAiSubtitles: z.boolean().optional(),
  })
  .strict();

function found<T>(invitation: T | null): T {
  if (!invitation) throw new HttpError(404, 'Invitation not found');
  return invitation;
}

/** Administrators' invitations, mounted under `/api/admin/invitations`. */
export const createAdminInvitationRoutes = ({
  rateLimitGuard,
  profileLinksService: links,
}: Pick<RouteDeps, 'profileLinksService' | 'rateLimitGuard'>) =>
  new Hono()
    .get('/', rateLimitGuard(5), authGuard(UserRole.ADMIN), async c =>
      c.json((await links.listInvitations()) satisfies Invitation[])
    )
    .post(
      '/',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('json', invitationDetails),
      async c =>
        c.json(
          (await links.createInvitation(
            c.req.valid('json'),
            c.get('sessionInfo').user
          )) satisfies InvitationLink,
          201
        )
    )
    .patch(
      '/:id',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', invitationParam),
      zValidator('json', invitationDetails),
      async c =>
        c.json(
          found(
            await links.updateInvitation(
              c.req.valid('param').id,
              c.req.valid('json'),
              c.get('sessionInfo').user
            )
          ) satisfies Invitation
        )
    )
    .post(
      '/:id/renew',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', invitationParam),
      async c =>
        c.json(
          found(
            await links.renewInvitation(c.req.valid('param').id, c.get('sessionInfo').user)
          ) satisfies InvitationLink
        )
    )
    .delete(
      '/:id',
      rateLimitGuard(2),
      authGuard(UserRole.ADMIN),
      zValidator('param', invitationParam),
      async c =>
        c.json(
          found(
            await links.revokeInvitation(c.req.valid('param').id, c.get('sessionInfo').user)
          ) satisfies Invitation
        )
    );
