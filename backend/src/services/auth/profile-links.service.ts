import { randomBytes } from 'crypto';
import type { EntityManager } from 'typeorm';

import type { Database } from '@database/database';
import { AuditEventSeverity, AuditEventType } from '@entities/audit-log.entity';
import { PasswordReset } from '@entities/password-reset.entity';
import { ProfileInvitation } from '@entities/profile-invitation.entity';
import { User, UserRole } from '@entities/user.entity';
import { EmailTakenError, ProfilePendingDeletionError, RoleError } from '@errors/auth.errors';
import { HttpError } from '@errors/http.error';
import type { ProfileAction } from '@mytypes/managed-profile.types';
import type {
  Invitation,
  InvitationCheck,
  InvitationLink,
  InvitationState,
  PasswordResetCheck,
  PasswordResetLink,
} from '@mytypes/profile-link.types';
import type { AvatarLook } from '@mytypes/user.types';
import { defaultPoolId, requirePool } from '@repositories/storage-pool.repository';
import { randomAvatar } from '@services/profile/random-avatar.util';
import type { AuditLogService } from '@services/security/audit-log.service';
import { hashToken } from '@utils/token-hash.util';

import type { AccountLifecycleService, LifecycleActor } from './account-lifecycle.service';
import { hashPassword } from './auth.service';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_INVITATION_DAYS = 7;
/** How long a password reset link works. */
export const RESET_LINK_MS = DAY_MS;
/** Links that ended this long ago are deleted; until then their holder learns why they ended. */
const ENDED_LINK_RETENTION_MS = 30 * DAY_MS;

export interface InvitationDetails {
  label?: string | null;
  email?: string | null;
  expiresInDays?: number;
  /** The pool it joins; null for the one new profiles join. */
  storagePoolId?: string | null;
  canDownload?: boolean;
  canUseAiSubtitles?: boolean;
}

export interface AcceptedProfile {
  displayName: string;
  email: string;
  password: string;
  avatar?: AvatarLook;
}

/** The same for every token that isn't a link of ours, replaced ones included. */
class UnknownLinkError extends HttpError {
  constructor() {
    super(404, "This link doesn't work. Ask an administrator for a new one.", {
      code: 'link_unknown',
    });
  }
}

/** Said only to someone who holds a real link. */
class EndedLinkError extends HttpError {
  constructor(state: Exclude<InvitationState | PasswordResetCheck['state'], 'pending'>) {
    const code = state === 'accepted' ? 'link_used' : `link_${state}`;
    super(410, `This link has ${ENDED[code]}. Ask an administrator for a new one.`, { code });
  }
}
const ENDED: Record<string, string> = {
  link_used: 'already been used',
  link_expired: 'expired',
  link_revoked: 'been cancelled',
};

export interface ProfileLinksServiceOptions {
  db: Pick<Database, 'getRepository' | 'transaction'>;
  lifecycle: Pick<AccountLifecycleService, 'accessEnded' | 'endAccess'>;
  auditLogService: Pick<AuditLogService, 'logSecurityEvent'>;
  /** Someone new shares the server's storage. */
  onProfileCreated?: () => void;
}

/**
 * One-time links an administrator hands over: an invitation to create a profile, and a password
 * reset. Only a hash of a link's token is stored, so it can be shown once and never again.
 */
export class ProfileLinksService {
  constructor(private readonly options: ProfileLinksServiceOptions) {}

  /** Every invitation, latest first. */
  async listInvitations(): Promise<Invitation[]> {
    const invitations = await this.options.db
      .getRepository(ProfileInvitation)
      .find({ order: { createdAt: 'DESC', id: 'DESC' } });
    return invitations.map(toInvitation);
  }

  async createInvitation(
    {
      label = null,
      email = null,
      expiresInDays = DEFAULT_INVITATION_DAYS,
      storagePoolId = null,
      canDownload = true,
      canUseAiSubtitles = true,
    }: InvitationDetails,
    actor: LifecycleActor
  ): Promise<InvitationLink> {
    const token = createToken();
    const invitation = await this.options.db.transaction(async em => {
      await requireAdministrator(em, actor);
      if (email) await requireFreeEmail(em, email);
      if (storagePoolId) await requirePool(em, storagePoolId);
      return em.save(
        em.create(ProfileInvitation, {
          tokenHash: hashToken(token),
          label,
          email,
          storagePoolId,
          canDownload,
          canUseAiSubtitles,
          expiresAt: inDays(expiresInDays),
          createdBy: actor.id,
        })
      );
    });
    await this.audit('invitation_created', actor);
    return { invitation: toInvitation(invitation), token };
  }

  /** Change a pending invitation; its link stays the same. Null when there is no such invitation. */
  async updateInvitation(
    id: string,
    {
      label,
      email,
      expiresInDays,
      storagePoolId,
      canDownload,
      canUseAiSubtitles,
    }: InvitationDetails,
    actor: LifecycleActor
  ): Promise<Invitation | null> {
    const invitation = await this.change(id, actor, ['pending'], async (em, current) => {
      if (email && email !== current.email) await requireFreeEmail(em, email);
      if (storagePoolId) await requirePool(em, storagePoolId);
      return {
        ...(label !== undefined && { label }),
        ...(email !== undefined && { email }),
        ...(expiresInDays !== undefined && { expiresAt: inDays(expiresInDays) }),
        ...(storagePoolId !== undefined && { storagePoolId }),
        ...(canDownload !== undefined && { canDownload }),
        ...(canUseAiSubtitles !== undefined && { canUseAiSubtitles }),
      };
    });
    if (!invitation) return null;
    await this.audit('invitation_updated', actor);
    return toInvitation(invitation);
  }

  /** Replace an invitation's link, whose old one stops working, and start its time again. */
  async renewInvitation(id: string, actor: LifecycleActor): Promise<InvitationLink | null> {
    const token = createToken();
    const invitation = await this.change(id, actor, ['pending', 'expired'], async () => ({
      tokenHash: hashToken(token),
      expiresAt: inDays(DEFAULT_INVITATION_DAYS),
      // Whoever holds the new link: it ends with their administrator access
      createdBy: actor.id,
    }));
    if (!invitation) return null;
    await this.audit('invitation_renewed', actor);
    return { invitation: toInvitation(invitation), token };
  }

  /** Cancel an invitation; its link stops working. */
  async revokeInvitation(id: string, actor: LifecycleActor): Promise<Invitation | null> {
    const invitation = await this.change(id, actor, ['pending', 'expired'], async () => ({
      revokedAt: new Date(),
    }));
    if (!invitation) return null;
    await this.audit('invitation_revoked', actor);
    return toInvitation(invitation);
  }

  /** What an invitation link is good for; looking doesn't use it. */
  async checkInvitation(token: string): Promise<InvitationCheck> {
    const invitation = await this.findInvitation(token);
    const state = invitationState(invitation);
    return state === 'pending'
      ? {
          state,
          expiresAt: invitation.expiresAt.toISOString(),
          name: invitation.label,
          email: invitation.email,
        }
      : { state };
  }

  /** Create the invited profile, once. A taken email address leaves the invitation usable. */
  async acceptInvitation(
    token: string,
    { displayName, email, password, avatar }: AcceptedProfile
  ): Promise<User> {
    const state = invitationState(await this.findInvitation(token));
    if (state !== 'pending') throw new EndedLinkError(state);
    // Slow on purpose, so not while the transaction keeps every other write waiting
    const passwordHash = await hashPassword(password);
    const { user, createdBy } = await this.options.db.transaction(async em => {
      const invitation = await em.findOneBy(ProfileInvitation, { tokenHash: hashToken(token) });
      if (!invitation) throw new UnknownLinkError();
      const current = invitationState(invitation);
      if (current !== 'pending') throw new EndedLinkError(current);
      if (await em.existsBy(User, { email })) throw new EmailTakenError();
      const created = await em.save(
        em.create(User, {
          email,
          passwordHash,
          displayName,
          avatar: avatar ?? randomAvatar(),
          // Never from the request: a link can't make an administrator
          role: UserRole.USER,
          storagePoolId: invitation.storagePoolId ?? (await defaultPoolId(em)),
          canDownload: invitation.canDownload,
          canUseAiSubtitles: invitation.canUseAiSubtitles,
        })
      );
      // The address belongs to the profile from here on, which can change it or be erased
      await em.update(ProfileInvitation, invitation.id, {
        acceptedAt: new Date(),
        acceptedUserId: created.id,
        email: null,
      });
      // Read back for the columns' defaults, which sign-in and the answer need
      const user = await em.findOneByOrFail(User, { id: created.id });
      return { user, createdBy: invitation.createdBy };
    });
    this.options.onProfileCreated?.();
    await this.options.auditLogService.logSecurityEvent({
      eventType: AuditEventType.USER_CREATION,
      severity: AuditEventSeverity.INFO,
      description: 'User created with an invitation',
      userEmail: user.email,
      metadata: {
        role: user.role,
        action: 'invitation_accepted' satisfies ProfileAction,
        actorUserId: createdBy,
        targetUserId: user.id,
      },
    });
    return user;
  }

  /** A link to choose a new password, replacing any earlier one. Null for an unknown profile. */
  async createResetLink(userId: string, actor: LifecycleActor): Promise<PasswordResetLink | null> {
    // One's own password needs the current one, or a borrowed session could take the account over
    if (userId === actor.id)
      throw new HttpError(409, 'Change your own password with your current one', {
        code: 'own_password',
      });
    const token = createToken();
    const expiresAt = new Date(Date.now() + RESET_LINK_MS);
    const found = await this.options.db.transaction(async em => {
      await requireAdministrator(em, actor);
      const user = await em.findOneBy(User, { id: userId });
      if (!user) return false;
      if (user.status !== 'active')
        throw new HttpError(409, "This profile can't sign in. Unblock or restore it first.", {
          code: 'profile_inactive',
        });
      await em.delete(PasswordReset, { userId });
      await em.insert(PasswordReset, {
        tokenHash: hashToken(token),
        userId,
        createdBy: actor.id,
        expiresAt,
      });
      return true;
    });
    if (!found) return null;
    await this.options.auditLogService.logSecurityEvent({
      eventType: AuditEventType.PASSWORD_RESET_REQUEST,
      severity: AuditEventSeverity.WARNING,
      description: 'Password reset link created',
      userEmail: actor.email,
      metadata: {
        action: 'reset_link_created' satisfies ProfileAction,
        actorUserId: actor.id,
        targetUserId: userId,
      },
    });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async checkReset(token: string): Promise<PasswordResetCheck> {
    const reset = await this.findReset(token);
    const state = resetState(reset);
    return state === 'pending' ? { state, expiresAt: reset.expiresAt.toISOString() } : { state };
  }

  /** Set the password a reset link is for, once, and sign the profile out everywhere. */
  async resetPassword(token: string, password: string): Promise<User> {
    const state = resetState(await this.findReset(token));
    if (state !== 'pending') throw new EndedLinkError(state);
    const passwordHash = await hashPassword(password);
    const { user, sessions } = await this.options.db.transaction(async em => {
      const reset = await em.findOne(PasswordReset, {
        where: { tokenHash: hashToken(token) },
        relations: { user: true },
      });
      if (!reset) throw new UnknownLinkError();
      const current = resetState(reset);
      if (current !== 'pending') throw new EndedLinkError(current);
      await em.update(PasswordReset, reset.id, { usedAt: new Date() });
      await em.update(User, reset.userId, { passwordHash });
      return {
        user: reset.user,
        sessions: await this.options.lifecycle.endAccess(em, reset.userId),
      };
    });
    this.options.lifecycle.accessEnded(user.id, sessions);
    await this.options.auditLogService.logSecurityEvent({
      eventType: AuditEventType.PASSWORD_RESET_COMPLETE,
      severity: AuditEventSeverity.WARNING,
      description: 'Password set with a reset link; every session ended',
      userEmail: user.email,
      metadata: {
        action: 'password_reset' satisfies ProfileAction,
        actorUserId: user.id,
        targetUserId: user.id,
      },
    });
    return user;
  }

  /** Delete links that ended a while ago. */
  async cleanup(now = new Date()): Promise<number> {
    const { db } = this.options;
    const before = new Date(now.getTime() - ENDED_LINK_RETENTION_MS);
    return db.transaction(async em => {
      const invitations = await em
        .createQueryBuilder()
        .delete()
        .from(ProfileInvitation)
        .where('COALESCE(acceptedAt, revokedAt, expiresAt) < :before', { before })
        .execute();
      const resets = await em
        .createQueryBuilder()
        .delete()
        .from(PasswordReset)
        .where('COALESCE(usedAt, expiresAt) < :before', { before })
        .execute();
      return (invitations.affected ?? 0) + (resets.affected ?? 0);
    });
  }

  /** Change an invitation in one of `states`, as an administrator. */
  private change(
    id: string,
    actor: LifecycleActor,
    states: InvitationState[],
    changes: (
      em: EntityManager,
      current: ProfileInvitation
    ) => Promise<Partial<Omit<ProfileInvitation, 'acceptedUser' | 'creator'>>>
  ): Promise<ProfileInvitation | null> {
    return this.options.db.transaction(async em => {
      await requireAdministrator(em, actor);
      const invitation = await em.findOneBy(ProfileInvitation, { id });
      if (!invitation) return null;
      const state = invitationState(invitation);
      if (!states.includes(state))
        throw new HttpError(409, `This invitation is ${state}.`, { code: `invitation_${state}` });
      const changed = await changes(em, invitation);
      if (Object.keys(changed).length) await em.update(ProfileInvitation, id, changed);
      return Object.assign(invitation, changed);
    });
  }

  private async findInvitation(token: string): Promise<ProfileInvitation> {
    const invitation = await this.options.db
      .getRepository(ProfileInvitation)
      .findOneBy({ tokenHash: hashToken(token) });
    if (!invitation) throw new UnknownLinkError();
    return invitation;
  }

  private async findReset(token: string): Promise<PasswordReset> {
    const reset = await this.options.db
      .getRepository(PasswordReset)
      .findOneBy({ tokenHash: hashToken(token) });
    if (!reset) throw new UnknownLinkError();
    return reset;
  }

  private audit(action: ProfileAction, actor: LifecycleActor): Promise<void> {
    return this.options.auditLogService.logSecurityEvent({
      eventType: AuditEventType.USER_UPDATE,
      severity: AuditEventSeverity.INFO,
      description: DESCRIPTIONS[action],
      userEmail: actor.email,
      metadata: { action, actorUserId: actor.id },
    });
  }
}

const DESCRIPTIONS: Partial<Record<ProfileAction, string>> = {
  invitation_created: 'Invitation created',
  invitation_updated: 'Invitation changed',
  invitation_renewed: 'Invitation link replaced',
  invitation_revoked: 'Invitation cancelled',
};

const createToken = (): string => randomBytes(32).toString('base64url');
const inDays = (days: number): Date => new Date(Date.now() + days * DAY_MS);

function invitationState(invitation: ProfileInvitation): InvitationState {
  if (invitation.acceptedAt) return 'accepted';
  if (invitation.revokedAt) return 'revoked';
  return invitation.expiresAt > new Date() ? 'pending' : 'expired';
}

function resetState(reset: PasswordReset): PasswordResetCheck['state'] {
  if (reset.usedAt) return 'used';
  return reset.expiresAt > new Date() ? 'pending' : 'expired';
}

const toInvitation = (invitation: ProfileInvitation): Invitation => ({
  id: invitation.id,
  label: invitation.label,
  email: invitation.email,
  storagePoolId: invitation.storagePoolId ?? null,
  canDownload: invitation.canDownload ?? true,
  canUseAiSubtitles: invitation.canUseAiSubtitles ?? true,
  state: invitationState(invitation),
  expiresAt: invitation.expiresAt.toISOString(),
  createdAt: invitation.createdAt.toISOString(),
});

/**
 * The route checked this too, but a block or demotion may have ended the actor's links since: one
 * made after that would never be ended.
 */
async function requireAdministrator(em: EntityManager, actor: LifecycleActor): Promise<void> {
  const administrator = { id: actor.id, role: UserRole.ADMIN, status: 'active' as const };
  if (!(await em.existsBy(User, administrator))) throw new RoleError(UserRole.USER, actor.email);
}

async function requireFreeEmail(em: EntityManager, email: string): Promise<void> {
  const user = await em.findOneBy(User, { email });
  if (user?.status === 'pending_deletion')
    throw new ProfilePendingDeletionError(
      'This email belongs to a profile waiting to be deleted. Restore that profile, or delete it now.'
    );
  if (user) throw new EmailTakenError();
}
