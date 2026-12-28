import * as managedProfilesApi from '@features/profiles/api/managed-profiles.api';
import {
  useGetDeletionPreviewQuery,
  useGetManagedProfilesQuery,
  useGetProfileActivityInfiniteQuery,
} from '@features/profiles/api/managed-profiles.api';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Provider } from 'react-redux';
import { fn, mocked, screen, userEvent } from 'storybook/test';

import ManageProfilesPage from './ManageProfilesPage';

import {
  managedProfiles,
  profileActivity,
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
      managedProfilesApi.useBlockProfileMutation,
      managedProfilesApi.useUnblockProfileMutation,
      managedProfilesApi.useRestoreProfileMutation,
      managedProfilesApi.useSignOutProfileMutation,
      managedProfilesApi.useDeleteProfileMutation,
      managedProfilesApi.useEraseProfileMutation,
    ]) {
      mocked(hook as () => unknown).mockReturnValue([
        mutationTrigger({ state: 'deleted' }),
        { isLoading: false },
      ]);
    }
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
      data: { devices: 2, watchlist: 34, progress: 121, ratings: 1, traktConnected: true },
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

/** Deleting shows what will be erased. */
export const Delete: Story = {
  play: async context => {
    await Details.play!(context);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  },
};
