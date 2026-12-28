import type { EntityManager } from 'typeorm';
import { IsNull, MoreThan } from 'typeorm';

import { PasswordReset } from '@entities/password-reset.entity';
import { ProfileInvitation } from '@entities/profile-invitation.entity';

/**
 * In the caller's transaction: end the links that would outlive the access of who made them, and
 * (`own`, when the profile itself lost its access) the one that resets its password.
 */
export async function endLinksOf(
  em: EntityManager,
  userId: string,
  { own }: { own: boolean }
): Promise<void> {
  await em.update(
    ProfileInvitation,
    {
      createdBy: userId,
      acceptedAt: IsNull(),
      revokedAt: IsNull(),
      expiresAt: MoreThan(new Date()),
    },
    { revokedAt: new Date() }
  );
  await em.delete(PasswordReset, { createdBy: userId, usedAt: IsNull() });
  if (own) await em.delete(PasswordReset, { userId });
}
