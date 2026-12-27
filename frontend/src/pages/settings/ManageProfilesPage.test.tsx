import { authApi } from '@features/auth/api/auth.api';
import { managedProfilesApi } from '@features/profiles/api/managed-profiles.api';
import type { ManagedProfileListItem } from '@miauwatch/backend';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ManageProfilesPage from './ManageProfilesPage';

import {
  managedProfiles,
  profileActivity,
} from '@/__test-utils__/fixtures/managed-profiles.fixtures';
import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

interface Call {
  method: string;
  path: string;
  body: unknown;
  session: string | null;
}
type Reply = { status?: number; body: unknown; wait?: Promise<void> };

let profiles: ManagedProfileListItem[];
let calls: Call[];
/** Answers for this test, by `METHOD /path`; the defaults cover the rest. */
let replies: Record<string, Reply>;

const byName = (name: string) => profiles.find(({ displayName }) => displayName === name)!;
const failure = (status: number, code: string): Reply => ({
  status,
  body: { error: 'Server text', message: 'Server text', code, errorId: 'e1' },
});

function answer({ method, path }: Call): Reply {
  const reply = replies[`${method} ${path}`];
  if (reply) return reply;
  if (path.endsWith('/auth/sessions')) return { body: profilesFixture };
  if (path === '/api/admin/profiles') return { body: profiles };
  if (path === '/api/admin/profiles/activity') {
    return { body: { items: profileActivity(), next: null } };
  }
  if (path.endsWith('/deletion')) {
    return { body: { devices: 2, watchlist: 34, progress: 121, ratings: 1, traktConnected: true } };
  }
  return { body: profiles[1] };
}

const fakeFetch = async (input: unknown, init: RequestInit = {}) => {
  const url = new URL(String(input), 'http://localhost');
  const call: Call = {
    method: init.method ?? 'GET',
    path: url.pathname + url.search,
    body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    session: new Headers(init.headers).get('X-Session-Id'),
  };
  calls.push(call);
  const { status = 200, body, wait } = answer(call);
  await wait;
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
};

const setupTest = async () => {
  const { session, user } = profilesFixture[0]!;
  const store = configureStore({
    reducer: {
      auth: authSlice.reducer,
      [authApi.reducerPath]: authApi.reducer,
      [managedProfilesApi.reducerPath]: managedProfilesApi.reducer,
    },
    middleware: getDefault =>
      getDefault().concat(authApi.middleware, managedProfilesApi.middleware),
    preloadedState: {
      auth: { currentSessionId: session, currentUser: user, availableSessions: profilesFixture },
    },
  });
  render(
    <Provider store={store}>
      <ManageProfilesPage onDismiss={vi.fn()} />
    </Provider>
  );
  await screen.findByRole('button', { name: 'Alex' });
  const press = (name: string) =>
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
  const open = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    return screen.getByRole('dialog');
  };
  const sent = (method: string) => calls.filter(call => call.method === method);
  return { open, press, sent, store };
};

const buttonsOf = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole('button')
    .map(button => button.textContent);

describe('ManageProfilesPage', () => {
  beforeEach(() => {
    profiles = managedProfiles();
    calls = [];
    replies = {};
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists every profile with its state, your own first', async () => {
    await setupTest();
    const rows = within(screen.getByRole('list', { name: 'Profiles' })).getAllByRole('listitem');
    expect(rows.map(row => within(row).getByRole('button').textContent)).toEqual([
      expect.stringMatching(/^Maurizio.*You.*Administrator$/),
      expect.stringMatching(/^Alex.*alex@example\.com.*Last active: 2h ago$/),
      expect.stringMatching(/^Sam.*Never signed in$/),
      expect.stringMatching(/^Robin.*Blocked$/),
      expect.stringMatching(/^Kim.*Deleted in 5 days$/),
      expect.stringMatching(/^Lee.*Being deleted$/),
    ]);
    expect(calls[0]?.session).toBe('session-maurizio');
  });

  it.each([
    ['Maurizio', ['Edit', 'Close']],
    ['Alex', ['Edit', 'Sign out everywhere', 'Block', 'Delete', 'Close']],
    ['Robin', ['Unblock', 'Edit', 'Delete', 'Close']],
    ['Kim', ['Restore', 'Delete now', 'Close']],
    ['Lee', ['Close']],
  ])("offers what %s's state allows", async (name, expected) => {
    const { open } = await setupTest();
    expect(buttonsOf(open(name))).toEqual(expected);
  });

  it('blocks a profile only after a confirmation that starts on Cancel', async () => {
    const { open, press, sent } = await setupTest();
    open('Alex');
    press('Block');
    expect(screen.getByRole('dialog', { name: 'Block Alex?' })).toBeInTheDocument();
    expect(buttonsOf(screen.getByRole('dialog'))).toEqual(['Cancel', 'Block']);
    expect(sent('POST')).toEqual([]);

    press('Block');
    expect(await screen.findByText('Alex is blocked.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent('POST').map(({ path }) => path)).toEqual([
      `/api/admin/profiles/${byName('Alex').id}/block`,
    ]);
    // The list and this device's profiles are read again
    await waitFor(() => {
      expect(calls.filter(({ path }) => path === '/api/admin/profiles')).toHaveLength(2);
      expect(calls.some(({ path }) => path.endsWith('/auth/sessions'))).toBe(true);
    });
  });

  it.each([
    ['Robin', 'Unblock', 'Robin can sign in again.'],
    ['Kim', 'Restore', 'Kim is restored.'],
  ])('keeps the dialog of %s open until %s is done', async (name, label, notice) => {
    const { open, press } = await setupTest();
    let finish = () => undefined as void;
    replies[`POST /api/admin/profiles/${byName(name).id}/${label.toLowerCase()}`] = {
      body: byName('Alex'),
      wait: new Promise(resolve => (finish = resolve)),
    };
    const dialog = open(name);
    press(label);
    for (const button of within(dialog).getAllByRole('button')) {
      if (!button.textContent?.includes(label)) expect(button).toBeDisabled();
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name })).toBeInTheDocument();
    finish();
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("doesn't sign out a profile chosen while another one's request was refused", async () => {
    const { open, press, store } = await setupTest();
    let finish = () => undefined as void;
    replies[`POST /api/admin/profiles/${byName('Robin').id}/unblock`] = {
      ...failure(401, 'invalid_session'),
      wait: new Promise(resolve => (finish = resolve)),
    };
    for (const { session } of profilesFixture)
      replies[`POST /api/auth/refresh/${session}`] = failure(401, 'invalid_session');
    open('Robin');
    press('Unblock');
    const other = profilesFixture[1]!;
    act(() => void store.dispatch(authSlice.actions.setSession(other.session)));
    finish();
    await waitFor(() =>
      expect(calls.some(({ path }) => path.endsWith('/auth/sessions'))).toBe(true)
    );
    expect(store.getState().auth.currentSessionId).toBe(other.session);
  });

  it('lets a remote reach every activity entry', async () => {
    // jsdom lays nothing out: without rectangles nothing could take focus
    const rects = vi
      .spyOn(Element.prototype, 'getClientRects')
      .mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    await setupTest();
    const list = await screen.findByRole('list', { name: 'Recent activity' });
    const rows = within(list).getAllByRole('listitem');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    for (let step = 0; step < 40 && !rows.at(-1)!.hasAttribute('data-focused'); step++) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' });
      fireEvent.keyUp(document.activeElement ?? document.body, { key: 'ArrowDown' });
    }
    expect(rows.at(-1)).toHaveAttribute('data-focused');
    rects.mockRestore();
  });

  it('shows what deleting erases, and starts the recovery period', async () => {
    const { open, press, sent } = await setupTest();
    const { id } = byName('Alex');
    replies[`DELETE /api/admin/profiles/${id}`] = {
      body: { state: 'pending', profile: byName('Kim') },
    };
    open('Alex');
    press('Delete');
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('34 watchlist titles')).toBeInTheDocument();
    expect(within(dialog).getByText('1 rating')).toBeInTheDocument();
    expect(within(dialog).getByText('The Trakt connection')).toBeInTheDocument();

    press('Delete');
    expect(await screen.findByText('Alex will be deleted in 7 days.')).toBeInTheDocument();
    expect(sent('DELETE').map(({ path }) => path)).toEqual([`/api/admin/profiles/${id}`]);
  });

  it('says when what deleting erases is unknown, and asks again', async () => {
    const { open, press } = await setupTest();
    const preview = `GET /api/admin/profiles/${byName('Alex').id}/deletion`;
    replies[preview] = failure(500, 'internal');
    open('Alex');
    press('Delete');
    const dialog = screen.getByRole('dialog');
    expect(
      await within(dialog).findByText("Couldn't check what will be deleted.")
    ).toBeInTheDocument();

    delete replies[preview];
    press('Try again');
    expect(await within(dialog).findByText('34 watchlist titles')).toBeInTheDocument();
    expect(within(dialog).queryByText("Couldn't check what will be deleted.")).toBeNull();
  });

  it('erases for good only with the email address typed', async () => {
    const { open, press, sent } = await setupTest();
    const { id } = byName('Kim');
    replies[`POST /api/admin/profiles/${id}/erase`] = { body: { state: 'deleted' } };
    open('Kim');
    press('Delete now');
    const confirm = () =>
      within(screen.getByRole('dialog')).getByText('Delete now').closest('button');
    const field = screen.getByLabelText('Email address of the profile');
    fireEvent.change(field, { target: { value: 'alex@example.com' } });
    expect(confirm()).toBeDisabled();

    fireEvent.change(field, { target: { value: 'KIM@example.com' } });
    fireEvent.submit(field.closest('form')!);
    expect(await screen.findByText('Kim was deleted.')).toBeInTheDocument();
    expect(sent('POST').map(({ body }) => body)).toEqual([{ email: 'KIM@example.com' }]);
  });

  it('sends only what an edit changed, and explains a refusal', async () => {
    const { open, press, sent } = await setupTest();
    const path = `PATCH /api/admin/profiles/${byName('Alex').id}`;
    replies[path] = failure(409, 'email_taken');
    open('Alex');
    press('Edit');
    const email = screen.getByLabelText('Email address');
    fireEvent.change(email, { target: { value: 'sam@example.com' } });
    fireEvent.submit(email.closest('form')!);
    expect(
      await screen.findByText('Another profile already uses this email address.')
    ).toBeInTheDocument();

    delete replies[path];
    fireEvent.change(email, { target: { value: 'new@example.com' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Administrator' }));
    fireEvent.submit(email.closest('form')!);
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(sent('PATCH').map(({ body }) => body)).toEqual([
      { email: 'sam@example.com' },
      { email: 'new@example.com', role: 'admin' },
    ]);
  });

  it("doesn't offer to change your own role", async () => {
    const { open, press } = await setupTest();
    open('Maurizio');
    press('Edit');
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('creates an account without signing it in on this device', async () => {
    const { sent } = await setupTest();
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }));
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type('Profile name', 'Noa');
    type('Email address', 'noa@example.com');
    type('Password', 'short');
    const form = screen.getByLabelText('Profile name').closest('form')!;
    fireEvent.submit(form);
    expect(sent('POST')).toEqual([]);

    type('Password', 'long enough');
    fireEvent.submit(form);
    expect(await screen.findByText('Noa can sign in now.')).toBeInTheDocument();
    expect(sent('POST').map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: '/api/auth/users',
        body: {
          displayName: 'Noa',
          email: 'noa@example.com',
          password: 'long enough',
          role: 'user',
        },
      },
    ]);
  });

  it('says what administrators did, a page at a time', async () => {
    const [first, ...rest] = profileActivity();
    const next = '2026-12-01T00:00:00.000Z';
    replies['GET /api/admin/profiles/activity'] = { body: { items: [first], next } };
    replies[`GET /api/admin/profiles/activity?before=${encodeURIComponent(next)}`] = {
      body: { items: rest, next: null },
    };
    await setupTest();
    expect(await screen.findByText('Maurizio deleted Kim')).toBeInTheDocument();
    expect(screen.queryByText('Maurizio blocked Robin')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Maurizio blocked Robin')).toBeInTheDocument();
    expect(screen.getByText('The data of a deleted profile was erased')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});
