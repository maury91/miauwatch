import { configureStore } from '@reduxjs/toolkit';
import { authSlice, type SessionInfo } from '@store/slices/auth';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Provider } from 'react-redux';
import { expect, fn, screen, waitFor, within } from 'storybook/test';

import WhosWatchingPage from './WhosWatchingPage';

import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

const withProfiles = (sessions: SessionInfo[]) => (Story: () => React.ReactElement) => {
  const store = configureStore({
    reducer: { auth: authSlice.reducer },
    preloadedState: {
      auth: { currentSessionId: null, currentUser: null, availableSessions: sessions },
    },
  });
  return (
    <Provider store={store}>
      <Story />
    </Provider>
  );
};

const meta = {
  title: 'Profiles/Who’s Watching',
  component: WhosWatchingPage,
  args: {
    onSelect: fn(),
    onEdit: fn(),
    onSignIn: fn(),
    onCreate: fn(),
    onBack: fn(),
  },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof WhosWatchingPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** An admin is signed in: Add profile asks whether to sign in or create an account. */
export const WithAdmin: Story = {
  decorators: [withProfiles(profilesFixture)],
  play: async ({ canvas }) => {
    // The page fades in.
    await waitFor(() =>
      expect(canvas.getByRole('heading', { name: 'Who’s watching?' })).toBeVisible()
    );
    await expect(canvas.getByRole('button', { name: 'Maurizio' })).toHaveFocus();
    await expect(canvas.getByRole('button', { name: 'Add profile' })).toBeInTheDocument();
  },
};

/** Without an admin profile on the device, Add profile goes straight to signing in. */
export const WithoutAdmin: Story = {
  decorators: [withProfiles(profilesFixture.slice(1))],
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add profile' }));
    await expect(args.onSignIn).toHaveBeenCalled();
  },
};

/** The choice an admin gets from Add profile. */
export const AddProfile: Story = {
  decorators: [withProfiles(profilesFixture)],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add profile' }));
    // The dialog renders outside the story's root
    const dialog = within(await screen.findByRole('dialog', { name: 'Add profile' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Sign in' })).toHaveFocus());
    await expect(dialog.getByRole('button', { name: 'Create profile' })).toBeInTheDocument();
  },
};

/** Down from the focused profile reaches its edit button, which opens the profile editor. */
export const EditProfile: Story = {
  decorators: [withProfiles(profilesFixture)],
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole('button', { name: 'Maurizio' })).toHaveFocus();
    // Only the focused profile shows its edit button
    await expect(canvas.getAllByRole('button', { name: /^Edit / })).toHaveLength(1);
    await userEvent.keyboard('{ArrowRight}');
    await expect(canvas.getByRole('button', { name: 'Edit Alex' })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}');
    await expect(canvas.getByRole('button', { name: 'Edit Alex' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(args.onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ displayName: 'Alex' }) })
    );
  },
};
