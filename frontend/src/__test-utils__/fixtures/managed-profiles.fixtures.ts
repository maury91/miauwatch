import type { ManagedProfileListItem, ProfileActivity, UserRole } from '@miauwatch/backend';

import { profilesFixture } from './profiles.fixtures';

const DAY_MS = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const managed = (
  index: number,
  overrides: Partial<ManagedProfileListItem> = {}
): ManagedProfileListItem => {
  const { user } = profilesFixture[index]!;
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    avatar: user.avatar,
    avatarVersion: null,
    status: 'active',
    statusChangedAt: null,
    purgeAfter: null,
    createdAt: '2026-03-02T10:00:00.000Z',
    lastActiveAt: ago(2 * 3_600_000),
    ...overrides,
  };
};

const other = (n: number, displayName: string, overrides: Partial<ManagedProfileListItem>) =>
  managed(1, {
    id: `1f6b5f0e-0000-4000-8000-00000000001${n}`,
    email: `${displayName.toLowerCase()}@example.com`,
    displayName,
    avatar: null,
    ...overrides,
  });

/** One profile in every state; the first is the administrator watching. */
export const managedProfiles = (): ManagedProfileListItem[] => [
  managed(0, { role: 'admin' as UserRole }),
  managed(1),
  managed(2, { lastActiveAt: null }),
  other(1, 'Robin', { status: 'blocked', statusChangedAt: ago(3 * DAY_MS) }),
  other(2, 'Kim', {
    status: 'pending_deletion',
    statusChangedAt: ago(2 * DAY_MS),
    // Just under 5 days left
    purgeAfter: new Date(Date.now() + 5 * DAY_MS - 60_000).toISOString(),
  }),
  other(3, 'Lee', {
    status: 'pending_deletion',
    statusChangedAt: ago(8 * DAY_MS),
    purgeAfter: ago(DAY_MS),
  }),
];

const actor = { id: profilesFixture[0]!.user.id, name: 'Maurizio' };

export const profileActivity = (): ProfileActivity[] => [
  {
    id: 'activity-1',
    action: 'deletion_requested',
    at: ago(2 * DAY_MS),
    actor,
    target: { id: 'kim', name: 'Kim' },
  },
  {
    id: 'activity-2',
    action: 'blocked',
    at: ago(3 * DAY_MS),
    actor,
    target: { id: 'robin', name: 'Robin' },
  },
  { id: 'activity-3', action: 'deleted', at: ago(9 * DAY_MS), actor: null, target: null },
];
