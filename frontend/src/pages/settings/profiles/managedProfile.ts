import type { ManagedProfile, ManagedProfileListItem, ProfileAction } from '@miauwatch/backend';
import type { ApiRequestError } from '@shared/api/authenticated-request';
import { type MessageKey, t } from '@shared/i18n';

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

export const formatDay = (iso: string): string =>
  new Date(iso).toLocaleDateString(t('meta.locale'), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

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
  email_mismatch: 'manageProfiles.error.email_mismatch',
};

/** Why a request failed, in the user's language when the reason is a known one. */
export function profileErrorMessage(error: unknown): string {
  const code = (error as Partial<ApiRequestError> | undefined)?.details?.code;
  return t((code && ERROR_KEYS[code]) || 'manageProfiles.actionFailed');
}

export const ACTION_KEYS: Record<ProfileAction, MessageKey> = {
  blocked: 'manageProfiles.action.blocked',
  created: 'manageProfiles.action.created',
  deleted: 'manageProfiles.action.deleted',
  deletion_requested: 'manageProfiles.action.deletion_requested',
  email_changed: 'manageProfiles.action.email_changed',
  renamed: 'manageProfiles.action.renamed',
  restored: 'manageProfiles.action.restored',
  role_changed: 'manageProfiles.action.role_changed',
  signed_out: 'manageProfiles.action.signed_out',
  unblocked: 'manageProfiles.action.unblocked',
};
