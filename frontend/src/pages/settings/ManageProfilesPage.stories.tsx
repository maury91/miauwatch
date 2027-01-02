import * as managedProfilesApi from '@features/profiles/api/managed-profiles.api';
import {
  useCreateInvitationMutation,
  useGetDeletionPreviewQuery,
  useGetInvitationsQuery,
  useGetManagedProfilesQuery,
  useGetProfileActivityInfiniteQuery,
  useGetStoragePoolsQuery,
} from '@features/profiles/api/managed-profiles.api';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Provider } from 'react-redux';
import { fn, mocked, screen, userEvent } from 'storybook/test';

import ManageProfilesPage from './ManageProfilesPage';

import {
  GIB,
  invitations,
  managedProfiles,
  profileActivity,
  storagePools,
} from '@/__test-utils__/fixtures/managed-profiles.fixtures';
import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';
import { mutationTrigger } from '@/__test-utils__/mutationTrigger';

const [{ session, user }] = profilesFixture as [(typeof profilesFixture)[number]];

const meta = {
  title: 'Settings/Manage profiles',
  component: ManageProfilesPage,
  args: { onDismiss: fn() },
  parameters: { layout: 'fullscreen' },
  decorators: [
    Story => (
      <Provider
        store={configureStore({
          reducer: { auth: authSlice.reducer },
          preloadedState: {
            auth: {
              currentSessionId: session,
              currentUser: user,
              availableSessions: profilesFixture,
            },
          },
        })}
      >
        <Story />
      </Provider>
    ),
  ],
  beforeEach: () => {
    for (const hook of [
      managedProfilesApi.useCreateAccountMutation,
      managedProfilesApi.useUpdateManagedProfileMutation,
      managedProfilesApi.useAnswerStorageRequestMutation,
      managedProfilesApi.useBlockProfileMutation,
      managedProfilesApi.useUnblockProfileMutation,
      managedProfilesApi.useRestoreProfileMutation,
      managedProfilesApi.useSignOutProfileMutation,
      managedProfilesApi.useDeleteProfileMutation,
      managedProfilesApi.useEraseProfileMutation,
      managedProfilesApi.useUpdateInvitationMutation,
      managedProfilesApi.useRevokeInvitationMutation,
    ]) {
      mocked(hook as () => unknown).mockReturnValue([
        mutationTrigger({ state: 'deleted' }),
        { isLoading: false },
      ]);
    }
    mocked(useCreateInvitationMutation as () => unknown).mockReturnValue([
      mutationTrigger({
        invitation: invitations()[0],
        token: 'Yk3vT0pXq8sLr5nUe1wBz7cJh2dGm4aKf6iOxQyRtSg',
      }),
      { isLoading: false },
    ]);
    mocked(managedProfilesApi.useRenewInvitationMutation as () => unknown).mockReturnValue([
      mutationTrigger({
        invitation: invitations()[0],
        token: 'Yk3vT0pXq8sLr5nUe1wBz7cJh2dGm4aKf6iOxQyRtSg',
      }),
      { isLoading: false },
    ]);
    mocked(managedProfilesApi.useCreateResetLinkMutation as () => unknown).mockReturnValue([
      mutationTrigger({
        token: 'Yk3vT0pXq8sLr5nUe1wBz7cJh2dGm4aKf6iOxQyRtSg',
        expiresAt: invitations()[0]!.expiresAt,
      }),
      { isLoading: false },
    ]);
    mocked(useGetInvitationsQuery).mockReturnValue({
      data: invitations(),
      refetch: fn(),
    } as never);
    mocked(useGetStoragePoolsQuery).mockReturnValue({ data: storagePools() } as never);
    mocked(useGetManagedProfilesQuery).mockReturnValue({
      data: managedProfiles(),
      isLoading: false,
      refetch: fn(),
    } as never);
    mocked(useGetProfileActivityInfiniteQuery).mockReturnValue({
      data: { pages: [{ items: profileActivity(), next: 'more' }], pageParams: [null] },
      isFetching: false,
      hasNextPage: true,
      fetchNextPage: fn(),
      refetch: fn(),
    } as never);
    mocked(useGetDeletionPreviewQuery).mockReturnValue({
      data: {
        devices: 2,
        watchlist: 34,
        progress: 121,
        ratings: 1,
        library: 12,
        libraryBytes: 60 * GIB,
        reclaimableBytes: 20 * GIB,
        traktConnected: true,
      },
      isLoading: false,
    } as never);
  },
} satisfies Meta<typeof ManageProfilesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A profile in every state, and what administrators did. */
export const Default: Story = {};

/** What an active profile offers. */
export const Details: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Alex' }));
  },
};

/** A profile that asked for storage. */
export const StorageRequest: Story = {
  beforeEach: () => {
    const [own, alex, ...others] = managedProfiles();
    mocked(useGetManagedProfilesQuery).mockReturnValue({
      data: [
        own,
        {
          ...alex,
          storageUsedBytes: 46 * GIB,
          storageRequest: {
            id: 'request-1',
            message: 'For the holidays',
            createdAt: new Date().toISOString(),
          },
        },
        ...others,
      ],
      isLoading: false,
      refetch: fn(),
    } as never);
  },
  play: async context => {
    await Details.play!(context);
    await userEvent.click(await screen.findByRole('button', { name: 'Answer storage request' }));
  },
};

/** Changing what a profile may do and keep. */
export const Edit: Story = {
  play: async context => {
    await Details.play!(context);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  },
};

/** Deleting shows what will be erased. */
export const Delete: Story = {
  play: async context => {
    await Details.play!(context);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  },
};

/** Who an invitation is for; both fields may stay empty. */
export const Invite: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Invite someone' }));
  },
};

/** The link just created: shown once, to copy or scan. */
export const InviteLink: Story = {
  play: async context => {
    await Invite.play!(context);
    await userEvent.click(await screen.findByRole('button', { name: 'Create link' }));
  },
};
