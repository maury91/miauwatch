import type {
  Invitation,
  ManagedProfile,
  ManagedProfileListItem,
  ProfileAction,
  ProfileActivity,
  StoragePoolView,
} from '@miauwatch/backend';
import type { ApiRequestError } from '@shared/api/authenticated-request';
import { type MessageKey, t } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';

const DAY_MS = 86_400_000;

/** The profile's name, or its email address when it has none. */
export const profileName = (profile: Pick<ManagedProfile, 'displayName' | 'email'>): string =>
  profile.displayName || profile.email;

export type ProfileState =
  | { kind: 'active' }
  | { kind: 'blocked' }
  /** Deleted, and it can still be restored. */
  | { kind: 'recoverable'; daysLeft: number; until: string }
  /** The recovery period is over: its data is being erased. */
  | { kind: 'erasing' };

export function profileState(
  { purgeAfter, status }: Pick<ManagedProfile, 'purgeAfter' | 'status'>,
  now = Date.now()
): ProfileState {
  if (status === 'active' || status === 'blocked') return { kind: status };
  const left = purgeAfter ? Date.parse(purgeAfter) - now : 0;
  return purgeAfter && left > 0
    ? { kind: 'recoverable', daysLeft: Math.ceil(left / DAY_MS), until: purgeAfter }
    : { kind: 'erasing' };
}

/** Who an invitation is for, as far as the administrator said; null when it doesn't say. */
export const invitationName = ({ email, label }: Pick<Invitation, 'email' | 'label'>) =>
  label || email;

/** Invitations that can still be used, or given a new link; the latest first. */
export const openInvitations = (invitations: Invitation[]): Invitation[] =>
  invitations
    .filter(({ state }) => state === 'pending' || state === 'expired')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const formatDay = (iso: string): string =>
  new Date(iso).toLocaleDateString(t('meta.locale'), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

/** Whether the server lets administrators decide what a profile may keep on it. */
export const supportsStorage = ({ canDownload }: { canDownload?: boolean }): boolean =>
  typeof canDownload === 'boolean';

/** The pool a profile or an invitation is in: without one of its own, the one new profiles join. */
export const poolOf = (
  { storagePoolId }: { storagePoolId: string | null },
  pools: StoragePoolView[] | undefined
): StoragePoolView | undefined =>
  pools?.find(pool => pool.id === storagePoolId) ?? pools?.find(pool => pool.isDefault);

/** "60 GiB of 75 GiB", or what it uses when it has no maximum. */
export const poolUsage = ({ maxBytes, usedBytes }: StoragePoolView): string =>
  maxBytes === null
    ? t('storage.poolUnlimited', { used: formatBytes(usedBytes) })
    : t('storage.poolUsed', { used: formatBytes(usedBytes), max: formatBytes(maxBytes) });

/** "Storage: 12 GiB · Friends"; without the pool while the pools aren't known. */
export const storageUsage = (
  profile: Pick<ManagedProfileListItem, 'storagePoolId' | 'storageUsedBytes'>,
  pools: StoragePoolView[] | undefined
): string => {
  const pool = poolOf(profile, pools);
  const used = formatBytes(profile.storageUsedBytes);
  return pool
    ? t('manageProfiles.usageIn', { used, pool: pool.name })
    : t('manageProfiles.usage', { used });
};

/** Whether the server lets administrators decide who may use AI subtitles. */
export const supportsAiSubtitles = ({
  canUseAiSubtitles,
}: {
  canUseAiSubtitles?: boolean;
}): boolean => typeof canUseAiSubtitles === 'boolean';

const STATE_ORDER: Record<ProfileState['kind'], number> = {
  active: 0,
  blocked: 1,
  recoverable: 2,
  erasing: 3,
};

/** Your own profile first, then by state and by name. */
export function sortProfiles(
  profiles: ManagedProfileListItem[],
  ownId: string | undefined
): ManagedProfileListItem[] {
  const rank = (profile: ManagedProfileListItem) =>
    profile.id === ownId ? -1 : STATE_ORDER[profileState(profile).kind];
  return [...profiles].sort(
    (a, b) => rank(a) - rank(b) || profileName(a).localeCompare(profileName(b), t('meta.locale'))
  );
}

const ERROR_KEYS: Record<string, MessageKey> = {
  last_administrator: 'manageProfiles.error.last_administrator',
  email_taken: 'manageProfiles.error.email_taken',
  profile_pending_deletion: 'manageProfiles.error.profile_pending_deletion',
  profile_being_deleted: 'manageProfiles.error.profile_being_deleted',
  wrong_password: 'manageProfiles.error.wrong_password',
  too_many_attempts: 'manageProfiles.error.too_many_attempts',
  email_mismatch: 'manageProfiles.error.email_mismatch',
  profile_inactive: 'manageProfiles.error.profile_inactive',
  invitation_accepted: 'manageProfiles.error.invitation_accepted',
  invitation_expired: 'manageProfiles.error.invitation_expired',
  invitation_revoked: 'manageProfiles.error.invitation_revoked',
  no_request: 'manageProfiles.error.no_request',
  no_limit: 'library.askNoLimit',
  pool_name_taken: 'storage.poolError.nameTaken',
  guarantee_over_maximum: 'storage.poolError.overMaximum',
  guarantee_over_limit: 'storage.poolError.overLimit',
  pools_changed: 'storage.poolError.changed',
  no_pool: 'storage.poolError.gone',
};

/** Why a request failed, in the user's language when the reason is a known one. */
export function profileErrorMessage(error: unknown): string {
  const code = (error as Partial<ApiRequestError> | undefined)?.details?.code;
  return t((code && ERROR_KEYS[code]) || 'manageProfiles.actionFailed');
}

const ACTION_KEYS: Record<ProfileAction, MessageKey> = {
  ai_subtitles_changed: 'manageProfiles.action.ai_subtitles_changed',
  blocked: 'manageProfiles.action.blocked',
  created: 'manageProfiles.action.created',
  deleted: 'manageProfiles.action.deleted',
  deletion_requested: 'manageProfiles.action.deletion_requested',
  email_changed: 'manageProfiles.action.email_changed',
  invitation_accepted: 'manageProfiles.action.invitation_accepted',
  invitation_created: 'manageProfiles.action.invitation_created',
  invitation_renewed: 'manageProfiles.action.invitation_renewed',
  invitation_revoked: 'manageProfiles.action.invitation_revoked',
  invitation_updated: 'manageProfiles.action.invitation_updated',
  password_reset: 'manageProfiles.action.password_reset',
  renamed: 'manageProfiles.action.renamed',
  reset_link_created: 'manageProfiles.action.reset_link_created',
  restored: 'manageProfiles.action.restored',
  role_changed: 'manageProfiles.action.role_changed',
  signed_out: 'manageProfiles.action.signed_out',
  storage_changed: 'manageProfiles.action.storage_changed',
  storage_pools_changed: 'manageProfiles.action.storage_pools_changed',
  storage_request_declined: 'manageProfiles.action.storage_request_declined',
  unblocked: 'manageProfiles.action.unblocked',
};

/** The sentence of an activity entry; people also change their own address, in My profile. */
export const activityKey = ({ action, actor, target }: ProfileActivity): MessageKey =>
  action === 'email_changed' && actor && actor.id === target?.id
    ? 'manageProfiles.action.own_email_changed'
    : ACTION_KEYS[action];

export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
