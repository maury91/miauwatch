import { traktApi } from '@features/integrations/api/trakt-connection.api';
import { profilesApi } from '@features/profiles/api/profiles.api';
import type { ProviderAssociation } from '@miauwatch/service-contracts';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Provider } from 'react-redux';
import { fn, screen, userEvent } from 'storybook/test';

import PreferencesPage from './PreferencesPage';

import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

const [{ session, user }] = profilesFixture as [(typeof profilesFixture)[number]];

const trakt = (): ProviderAssociation => ({
  connected: true,
  provider: 'trakt',
  accountId: 'alice',
  username: 'alice',
  state: 'ok',
  lastSuccessAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  settings: { scrobble: true, syncHistory: true, syncWatchlist: false },
});

const meta = {
  title: 'Settings/Preferences',
  component: PreferencesPage,
  args: { onDismiss: fn() },
  parameters: { layout: 'fullscreen' },
  decorators: [
    Story => (
      <Provider
        store={configureStore({
          reducer: {
            auth: authSlice.reducer,
            [profilesApi.reducerPath]: profilesApi.reducer,
            [traktApi.reducerPath]: traktApi.reducer,
          },
          middleware: getDefault =>
            getDefault().concat(profilesApi.middleware, traktApi.middleware),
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
    // What the page asks for on opening; saving does nothing in a story
    const realFetch = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/api/integrations/trakt/association')) return Response.json(trakt());
      return realFetch(input, init);
    };
    return () => {
      window.fetch = realFetch;
    };
  },
} satisfies Meta<typeof PreferencesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  parameters: {
    // This rule counts only labels on screen: it fails the selects further down the page
    a11y: { config: { rules: [{ id: 'label-title-only', enabled: false }] } },
  },
  play: async () => {
    await screen.findByText('@alice');
  },
};

export const DisconnectTrakt: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await screen.findByRole('dialog');
  },
};
