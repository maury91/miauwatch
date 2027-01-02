import {
  useGetLibraryInfiniteQuery,
  useGetLibrarySummaryQuery,
  useGetRemovalPreviewQuery,
} from '@features/library/api/library.api';
import { profilesApi } from '@features/profiles/api/profiles.api';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Provider } from 'react-redux';
import { fn, mocked, screen, userEvent } from 'storybook/test';

import MyStoragePage from './MyStoragePage';

import {
  libraryPage,
  librarySuggestions,
  librarySummary,
} from '@/__test-utils__/fixtures/library.fixtures';
import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

const [{ session, user }] = profilesFixture as [(typeof profilesFixture)[number]];

const show = (summary = librarySummary(), page = libraryPage()) => {
  mocked(useGetLibrarySummaryQuery).mockReturnValue({ data: summary, refetch: fn() } as never);
  mocked(useGetLibraryInfiniteQuery).mockReturnValue({
    currentData: { pages: [page], pageParams: [0] },
    refetch: fn(),
  } as never);
  mocked(useGetRemovalPreviewQuery).mockReturnValue({
    data: { items: 1, recoveredBytes: 8 * 1024 ** 3 },
  } as never);
};

const meta = {
  title: 'Settings/My storage',
  component: MyStoragePage,
  args: { onDismiss: fn(), onOpenTitle: fn() },
  parameters: {
    layout: 'fullscreen',
    // This rule counts only labels on screen: it fails the selects further down the page
    a11y: { config: { rules: [{ id: 'label-title-only', enabled: false }] } },
  },
  decorators: [
    Story => (
      <Provider
        store={configureStore({
          reducer: { auth: authSlice.reducer, [profilesApi.reducerPath]: profilesApi.reducer },
          middleware: getDefault => getDefault().concat(profilesApi.middleware),
          preloadedState: {
            auth: {
              currentSessionId: session,
              currentUser: { ...user, autoDownloadWatchlist: true },
              availableSessions: profilesFixture,
            },
          },
        })}
      >
        <Story />
      </Provider>
    ),
  ],
  beforeEach: () => show(),
} satisfies Meta<typeof MyStoragePage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A shared space that is almost full, with a title in every state. */
export const Default: Story = {};

/** Titles that could go, above the list. */
export const Suggestions: Story = {
  beforeEach: () => show(librarySummary({ suggestions: librarySuggestions() })),
};

/** Nothing there, and no limit. */
export const Empty: Story = {
  beforeEach: () =>
    show(
      librarySummary({
        usedBytes: 0,
        shared: null,
        movies: { count: 0, bytes: 0 },
        episodes: { count: 0, bytes: 0 },
        watched: { count: 0, bytes: 0 },
        downloading: 0,
        waiting: 0,
        shows: [],
      }),
      libraryPage([])
    ),
};

/** Ticking titles to remove them together. */
export const Selecting: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Select' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'The Housemaid' }));
  },
};

/** Removing says how much space comes back. */
export const Remove: Story = {
  play: async () => {
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove The Housemaid from my storage' })
    );
    await screen.findByRole('dialog');
  },
};

export const AskForMore: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Ask for more space' }));
    await screen.findByRole('dialog');
  },
};
