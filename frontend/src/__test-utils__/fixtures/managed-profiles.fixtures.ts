import type {
  Invitation,
  ManagedProfileListItem,
  ProfileActivity,
  StoragePoolsResponse,
  UserRole,
} from '@miauwatch/backend';

import { profilesFixture } from './profiles.fixtures';

const DAY_MS = 86_400_000;
export const GIB = 1024 ** 3;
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
    storagePoolId: null,
    canDownload: true,
    canUseAiSubtitles: true,
    storageUsedBytes: 0,
    storageRequest: null,
    lastActiveAt: ago(2 * 3_600_000),
    trakt: 'not_connected',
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
  managed(0, { role: 'admin' as UserRole, storagePoolId: 'pool-friends' }),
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

/** Invitations that wait, expired and were accepted: only the first two can still be managed. */
export const invitations = (): Invitation[] => [
  {
    id: '2f6b5f0e-0000-4000-8000-000000000001',
    label: 'Noa',
    email: 'noa@example.com',
    storagePoolId: 'pool-testers',
    canDownload: true,
    canUseAiSubtitles: true,
    state: 'pending',
    expiresAt: '2031-05-04T10:00:00.000Z',
    createdAt: ago(DAY_MS),
  },
  {
    id: '2f6b5f0e-0000-4000-8000-000000000002',
    label: null,
    email: null,
    storagePoolId: null,
    canDownload: true,
    canUseAiSubtitles: true,
    state: 'expired',
    expiresAt: '2026-01-04T10:00:00.000Z',
    createdAt: ago(10 * DAY_MS),
  },
  {
    id: '2f6b5f0e-0000-4000-8000-000000000003',
    label: 'Alex',
    email: null,
    storagePoolId: null,
    canDownload: true,
    canUseAiSubtitles: true,
    state: 'accepted',
    expiresAt: '2026-01-04T10:00:00.000Z',
    createdAt: ago(20 * DAY_MS),
  },
];

/** The pools a server starts with: new profiles join the second. */
export const storagePools = (): StoragePoolsResponse => ({
  pools: [
    {
      id: 'pool-friends',
      name: 'Friends',
      maxBytes: null,
      guaranteedBytes: 0,
      isDefault: false,
      people: 3,
      usedBytes: 140 * GIB,
    },
    {
      id: 'pool-testers',
      name: 'Testers',
      maxBytes: 75 * GIB,
      guaranteedBytes: 30 * GIB,
      isDefault: true,
      people: 8,
      usedBytes: 72 * GIB,
    },
  ],
  limitBytes: 300 * GIB,
  targetBytes: 200 * GIB,
});
