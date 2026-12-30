import { traktApi } from '@features/integrations/api/trakt-connection.api';
import { profilesApi } from '@features/profiles/api/profiles.api';
import type { DeviceSession } from '@miauwatch/backend';
import type { ProviderAssociation } from '@miauwatch/service-contracts';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Provider } from 'react-redux';
import { fn, screen, userEvent } from 'storybook/test';

import MyProfilePage from './MyProfilePage';

import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

const [{ session, user }] = profilesFixture as [(typeof profilesFixture)[number]];
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const devices = (): DeviceSession[] => [
  {
    id: 'device-1',
    current: true,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/140.0 Safari/537.36',
    lastIpAddress: '192.0.2.10',
    lastAccessedAt: ago(0),
    createdAt: ago(9000),
  },
  {
    id: 'device-2',
    current: false,
    userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.5) Chrome/69.0',
    lastIpAddress: '192.0.2.23',
    lastAccessedAt: ago(130),
    createdAt: ago(9000),
  },
];

const trakt = (): ProviderAssociation => ({
  connected: true,
  provider: 'trakt',
  accountId: 'alice',
  username: 'alice',
  state: 'ok',
  lastSuccessAt: ago(5),
  settings: { scrobble: true, syncHistory: true, syncWatchlist: false },
});

const meta = {
  title: 'Settings/My profile',
  component: MyProfilePage,
  args: { onDismiss: fn(), onEdit: fn(), onOpenStorage: fn() },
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
      if (url.includes('/api/auth/devices')) return Response.json(devices());
      if (url.includes('/api/integrations/trakt/association')) return Response.json(trakt());
      return realFetch(input, init);
    };
    return () => {
      window.fetch = realFetch;
    };
  },
} satisfies Meta<typeof MyProfilePage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  parameters: {
    // This rule counts only labels on screen: it fails the selects further down the page
    a11y: { config: { rules: [{ id: 'label-title-only', enabled: false }] } },
  },
  play: async () => {
    await screen.findByText('Samsung TV');
  },
};

export const ChangeEmail: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Email address Change' }));
    await screen.findByRole('dialog');
  },
};

export const ChangePassword: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Password Change' }));
    await screen.findByRole('dialog');
  },
};

export const SignOutDevice: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Samsung TV Sign out' }));
    await screen.findByRole('dialog');
  },
};

export const DisconnectTrakt: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await screen.findByRole('dialog');
  },
};
