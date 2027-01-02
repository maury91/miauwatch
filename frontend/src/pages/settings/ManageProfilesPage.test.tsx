import { authApi } from '@features/auth/api/auth.api';
import { managedProfilesApi } from '@features/profiles/api/managed-profiles.api';
import type { Invitation, ManagedProfileListItem } from '@miauwatch/backend';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ManageProfilesPage from './ManageProfilesPage';

import {
  GIB,
  invitations,
  managedProfiles,
  profileActivity,
  storagePools,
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
  if (path === '/api/admin/storage-pools') return { body: storagePools() };
  if (path === '/api/admin/profiles') return { body: profiles };
  if (path === '/api/admin/profiles/activity') {
    return { body: { items: profileActivity(), next: null } };
  }
  if (path === '/api/admin/invitations') return { body: invitations() };
  if (path.endsWith('/deletion')) {
    return {
      body: {
        devices: 2,
        watchlist: 34,
        progress: 121,
        ratings: 1,
        library: 3,
        libraryBytes: 12 * GIB,
        reclaimableBytes: 4 * GIB,
        traktConnected: true,
      },
    };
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

  it('says that someone changed their own email address', async () => {
    const alex = { id: 'alex', name: 'Alex' };
    replies['GET /api/admin/profiles/activity'] = {
      body: {
        items: [{ ...profileActivity()[0], action: 'email_changed', actor: alex, target: alex }],
        next: null,
      },
    };
    await setupTest();
    expect(await screen.findByText('Alex changed their own email address')).toBeInTheDocument();
  });

  it('lists every profile with its state, your own first', async () => {
    await setupTest();
    const rows = within(screen.getByRole('list', { name: 'Profiles' })).getAllByRole('listitem');
    expect(rows.map(row => within(row).getByRole('button').textContent)).toEqual([
      expect.stringMatching(/^Maurizio.*You.*Administrator$/),
      expect.stringMatching(/^Alex.*alex@example\.com.*Last active: 2h ago.*Trakt not connected$/),
      expect.stringMatching(/^Sam.*Never signed in.*Trakt not connected$/),
      expect.stringMatching(/^Robin.*Blocked$/),
      expect.stringMatching(/^Kim.*Deleted in 5 days$/),
      expect.stringMatching(/^Lee.*Being deleted$/),
    ]);
    expect(calls[0]?.session).toBe('session-maurizio');
  });

  it.each([
    ['Maurizio', ['Edit', 'Close']],
    [
      'Alex',
      ['Edit', 'Create password reset link', 'Sign out everywhere', 'Block', 'Delete', 'Close'],
    ],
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
    // jsdom lays nothing out: put every element under the one before it
    const rectOf = (element: Element) =>
      new DOMRect(0, [...document.querySelectorAll('*')].indexOf(element) * 20, 10, 10);
    const rects = [
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        return [rectOf(this)] as unknown as DOMRectList;
      }),
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element
      ) {
        return rectOf(this);
      }),
    ];
    await setupTest();
    const list = await screen.findByRole('list', { name: 'Recent activity' });
    const rows = within(list).getAllByRole('listitem');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    for (let step = 0; step < 40 && !rows.at(-1)!.hasAttribute('data-focused'); step++) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' });
      fireEvent.keyUp(document.activeElement ?? document.body, { key: 'ArrowDown' });
    }
    expect(rows.at(-1)).toHaveAttribute('data-focused');
    rects.forEach(mock => mock.mockRestore());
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
    expect(within(dialog).getByText('3 titles on the server, 12 GiB')).toBeInTheDocument();
    expect(within(dialog).getByText('4 GiB can then be freed on the server')).toBeInTheDocument();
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
    expect(screen.queryByRole('switch', { name: 'Administrator' })).toBeNull();
  });

  it('says when a profile has to connect Trakt again', async () => {
    Object.assign(byName('Alex'), { trakt: 'needs_reconnect' });
    await setupTest();
    expect(screen.getByText('Trakt needs connecting again')).toBeInTheDocument();
  });

  it('moves a profile to another pool', async () => {
    Object.assign(byName('Alex'), { storageUsedBytes: 60 * GIB });
    const { open, press, sent } = await setupTest();
    expect(await screen.findByText('Storage: 60 GiB · Testers')).toBeInTheDocument();
    open('Alex');
    press('Edit');
    const pool = within(screen.getByRole('dialog')).getByLabelText('Storage pool');
    expect(pool).toHaveValue('pool-testers');
    expect(screen.getByText('72 GiB of 75 GiB')).toBeInTheDocument();
    fireEvent.change(pool, { target: { value: 'pool-friends' } });
    expect(screen.getByText('140 GiB, no maximum')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Can download its watchlist' }));
    press('Save');
    await screen.findByText('Saved.');
    expect(sent('PATCH').map(({ body }) => body)).toEqual([
      { storagePoolId: 'pool-friends', canDownload: false },
    ]);
  });

  it("says when what a profile holds isn't known", async () => {
    Object.assign(byName('Alex'), { storageUsedBytes: null });
    await setupTest();
    expect(await screen.findByText('Storage: Unavailable · Testers')).toBeInTheDocument();
  });

  it('leaves the storage out with a server from before it', async () => {
    Object.assign(byName('Alex'), {
      canDownload: undefined,
      storagePoolId: undefined,
      storageUsedBytes: undefined,
    });
    const { open, press } = await setupTest();
    open('Alex');
    press('Edit');
    expect(screen.queryByRole('switch', { name: 'Can download its watchlist' })).toBeNull();
    expect(screen.queryByLabelText('Storage pool')).toBeNull();
  });

  it('turns AI subtitles off for a profile', async () => {
    const { open, press, sent } = await setupTest();
    open('Alex');
    expect(screen.queryByText("Can't use AI subtitles")).toBeNull();
    press('Edit');
    fireEvent.click(screen.getByRole('switch', { name: 'Can use AI subtitles' }));
    press('Save');
    await screen.findByText('Saved.');
    expect(sent('PATCH').map(({ body }) => body)).toEqual([{ canUseAiSubtitles: false }]);
  });

  it("doesn't undo what changed on the server while a form was open", async () => {
    const { open, press, sent, store } = await setupTest();
    open('Alex');
    press('Edit');
    Object.assign(byName('Alex'), { canUseAiSubtitles: false, email: 'moved@example.com' });
    const reload = managedProfilesApi.endpoints.getManagedProfiles;
    await act(async () => {
      await store.dispatch(reload.initiate(undefined, { forceRefetch: true }));
    });
    expect(await screen.findByText(/moved@example\.com/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Alexis' } });
    press('Save');
    await screen.findByText('Saved.');
    expect(sent('PATCH').map(({ body }) => body)).toEqual([{ displayName: 'Alexis' }]);
  });

  it('says who may not use AI subtitles', async () => {
    Object.assign(byName('Alex'), { canUseAiSubtitles: false });
    const { open, press } = await setupTest();
    open('Alex');
    expect(screen.getByText("Can't use AI subtitles")).toBeInTheDocument();
    press('Edit');
    expect(screen.getByRole('switch', { name: 'Can use AI subtitles' })).not.toBeChecked();
  });

  it("doesn't offer the AI subtitles choice on a server without it", async () => {
    Object.assign(byName('Alex'), { canUseAiSubtitles: undefined });
    const { open, press } = await setupTest();
    open('Alex');
    press('Edit');
    expect(screen.queryByRole('switch', { name: 'Can use AI subtitles' })).toBeNull();
  });

  it.each([
    [
      'Approve',
      'The request of Alex is approved.',
      { answer: 'approve', requestId: 'r1', storagePoolId: 'pool-friends' },
    ],
    ['Decline', 'The request is declined.', { answer: 'decline', requestId: 'r1' }],
  ])('answers a storage request: %s', async (button, notice, body) => {
    Object.assign(byName('Alex'), {
      storageRequest: {
        id: 'r1',
        message: 'For the holidays',
        createdAt: '2026-12-20T10:00:00.000Z',
      },
    });
    const { open, press, sent } = await setupTest();
    expect(screen.getByText('Asks for storage')).toBeInTheDocument();
    open('Alex');
    press('Answer storage request');
    expect(screen.getByText('Asks for more storage.')).toBeInTheDocument();
    expect(screen.getByText('For the holidays')).toBeInTheDocument();
    const pool = await within(screen.getByRole('dialog')).findByLabelText('Storage pool');
    // Where it is now
    expect(pool).toHaveValue('pool-testers');
    fireEvent.change(pool, { target: { value: 'pool-friends' } });
    press(button);
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(sent('POST')).toMatchObject([
      { path: `/api/admin/profiles/${byName('Alex').id}/storage-request`, body },
    ]);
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

  describe('links', () => {
    const [pending, expired] = invitations() as [Invitation, Invitation];
    const type = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const submit = () =>
      fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

    it('invites someone, and shows the link once', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal(
        'navigator',
        Object.assign(Object.create(navigator), { clipboard: { writeText } })
      );
      const { sent } = await setupTest();
      replies['POST /api/admin/invitations'] = {
        status: 201,
        body: { invitation: pending, token: 'secret-token' },
      };
      fireEvent.click(screen.getByRole('button', { name: 'Invite someone' }));
      type(/^Their email address/, 'not an address');
      submit();
      expect(sent('POST')).toEqual([]);
      type(/^Their email address/, '');
      type(/^Their name/, ' Noa ');
      fireEvent.click(screen.getByRole('radio', { name: '30 days' }));
      fireEvent.click(screen.getByRole('switch', { name: 'Can use AI subtitles' }));
      submit();

      const dialog = await screen.findByRole('dialog', { name: 'Invitation link for Noa' });
      expect(sent('POST').map(({ body }) => body)).toEqual([
        { label: 'Noa', email: null, expiresInDays: 30, canUseAiSubtitles: false },
      ]);
      const link = `${window.location.origin}/invite#secret-token`;
      expect(within(dialog).getByLabelText('Link')).toHaveValue(link);
      expect(within(dialog).getByRole('img', { name: 'Code that opens the link' })).toBeVisible();
      expect(within(dialog).getByText(/opens only on the device that runs/)).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Copy link' }));
      expect(await within(dialog).findByText('Link copied.')).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(link);

      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.body.innerHTML).not.toContain('secret-token');
    });

    it('lists the invitations that can still be used or renewed', async () => {
      const { open } = await setupTest();
      const list = await screen.findByRole('list', { name: 'Invitations' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(2);
      expect(within(list).getByText('Works until May 4, 2031')).toBeInTheDocument();
      expect(buttonsOf(open('Noa'))).toEqual([
        'Edit',
        'Create a new link',
        'Withdraw invitation',
        'Close',
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(buttonsOf(open('Anyone with the link'))).toEqual([
        'Create a new link',
        'Withdraw invitation',
        'Close',
      ]);
    });

    it('changes an invitation without moving its end unless asked', async () => {
      const { open, press, sent } = await setupTest();
      await screen.findByRole('list', { name: 'Invitations' });
      replies[`PATCH /api/admin/invitations/${pending.id}`] = { body: pending };
      open('Noa');
      press('Edit');
      type(/^Their name/, 'Noah');
      submit();
      expect(await screen.findByText('Saved.')).toBeInTheDocument();
      expect(sent('PATCH').map(({ body }) => body)).toEqual([
        { label: 'Noah', email: 'noa@example.com' },
      ]);
    });

    it('changes the pool an invited profile joins', async () => {
      const { open, press, sent } = await setupTest();
      await screen.findByRole('list', { name: 'Invitations' });
      replies[`PATCH /api/admin/invitations/${pending.id}`] = { body: pending };
      open('Noa');
      press('Edit');
      fireEvent.change(await screen.findByLabelText('Storage pool'), {
        target: { value: 'pool-friends' },
      });
      fireEvent.click(screen.getByRole('switch', { name: 'Can download its watchlist' }));
      submit();
      expect(await screen.findByText('Saved.')).toBeInTheDocument();
      expect(sent('PATCH').map(({ body }) => body)).toEqual([
        {
          label: 'Noa',
          email: 'noa@example.com',
          storagePoolId: 'pool-friends',
          canDownload: false,
        },
      ]);
    });

    it('renews and withdraws an invitation after a confirmation', async () => {
      const { open, press, sent } = await setupTest();
      await screen.findByRole('list', { name: 'Invitations' });
      const path = `/api/admin/invitations/${expired.id}`;
      replies[`POST ${path}/renew`] = {
        body: { invitation: { ...expired, state: 'pending' }, token: 'renewed' },
      };
      replies[`DELETE ${path}`] = { body: { ...expired, state: 'revoked' } };
      open('Anyone with the link');
      press('Create a new link');
      expect(sent('POST')).toEqual([]);
      press('Create link');
      await screen.findByRole('dialog', { name: 'Invitation link' });
      expect(screen.getByLabelText('Link')).toHaveValue(`${window.location.origin}/invite#renewed`);
      press('Close');

      open('Anyone with the link');
      press('Withdraw invitation');
      press('Withdraw invitation');
      expect(await screen.findByText('The invitation is withdrawn.')).toBeInTheDocument();
      expect(sent('DELETE').map(call => call.path)).toEqual([path]);
    });

    it('creates a password reset link for a profile', async () => {
      const { open, press } = await setupTest();
      replies[`POST /api/admin/profiles/${byName('Alex').id}/reset-link`] = {
        status: 201,
        body: { token: 'reset-token', expiresAt: '2031-05-04T10:00:00.000Z' },
      };
      open('Alex');
      press('Create password reset link');
      expect(buttonsOf(screen.getByRole('dialog'))).toEqual(['Cancel', 'Create link']);
      press('Create link');
      await screen.findByRole('dialog', { name: 'Password reset link for Alex' });
      expect(screen.getByLabelText('Link')).toHaveValue(
        `${window.location.origin}/reset-password#reset-token`
      );
    });

    it('says who made an invitation, which has no profile', async () => {
      replies['GET /api/admin/profiles/activity'] = {
        body: {
          items: [{ ...profileActivity()[0], action: 'invitation_created', target: null }],
          next: null,
        },
      };
      await setupTest();
      expect(await screen.findByText('Maurizio created an invitation')).toBeInTheDocument();
    });

    it('offers to load the invitations again', async () => {
      replies['GET /api/admin/invitations'] = failure(500, 'internal');
      await setupTest();
      expect(await screen.findByText("Couldn't load the invitations.")).toBeInTheDocument();
      delete replies['GET /api/admin/invitations'];
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('list', { name: 'Invitations' })).toBeInTheDocument();
    });
  });
});
