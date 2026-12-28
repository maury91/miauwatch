import { authApi } from '@features/auth/api/auth.api';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import InvitationPage from './InvitationPage';
import PasswordResetPage from './PasswordResetPage';
import { useLinkCheck } from './useLinkCheck';

import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

type Reply = { status?: number; body: unknown; wait?: Promise<void> };
let replies: Record<string, Reply>;
let calls: { path: string; body: unknown }[];

const SESSIONS = '/api/auth/sessions';
const EXPIRES = '2031-05-04T10:00:00.000Z';
const refusal = (status: number, code?: string): Reply => ({
  status,
  body: { error: 'Server text', message: 'Server text', code, errorId: 'e1' },
});

const setupTest = (page: ReactElement) => {
  const store = configureStore({
    reducer: { auth: authSlice.reducer, [authApi.reducerPath]: authApi.reducer },
    middleware: getDefault => getDefault().concat(authApi.middleware),
  });
  render(<Provider store={store}>{page}</Provider>);
  return store;
};
/** The session list this page started with, still on its way; the server's answers change after. */
const slowSessionList = (store: ReturnType<typeof setupTest>, body: unknown) => {
  let arrive = () => {};
  replies[SESSIONS] = { body, wait: new Promise(resolve => (arrive = resolve)) };
  void store.dispatch(authApi.endpoints.listSessions.initiate());
  return { arrive: () => arrive() };
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.submit(document.querySelector('form') as HTMLFormElement);
const sentTo = (path: string) => calls.filter(call => call.path === path).map(({ body }) => body);

beforeEach(() => {
  calls = [];
  replies = {};
  vi.stubGlobal('fetch', async (input: unknown, init: RequestInit = {}) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    calls.push({
      path: pathname,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const { status = 200, body, wait } = replies[pathname] ?? { body: [] };
    await wait;
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('InvitationPage', () => {
  const CHECK = '/api/auth/invitations/check';
  const ACCEPT = '/api/auth/invitations/accept';
  const pending = { state: 'pending', expiresAt: EXPIRES, name: 'Noa', email: 'noa@example.com' };
  const open = (token: string | null = 'token') => {
    const onAccepted = vi.fn();
    const onLeave = vi.fn();
    const store = setupTest(
      <InvitationPage token={token} onAccepted={onAccepted} onLeave={onLeave} />
    );
    return { onAccepted, onLeave, store };
  };

  it('creates the profile and adds it to this device', async () => {
    replies[CHECK] = { body: pending };
    const [{ session, user }] = profilesFixture as [(typeof profilesFixture)[number]];
    replies[ACCEPT] = { status: 201, body: { session, user } };
    const { onAccepted, store } = open();
    expect(await screen.findByLabelText('Your name')).toHaveValue('Noa');
    expect(sentTo(CHECK)).toEqual([{ token: 'token' }]);
    submit();
    expect(sentTo(ACCEPT)).toEqual([]);

    type('Password', 'long enough');
    submit();
    await vi.waitFor(() => expect(onAccepted).toHaveBeenCalledWith({ session, userId: user.id }));
    expect(sentTo(ACCEPT)).toEqual([
      {
        token: 'token',
        displayName: 'Noa',
        email: 'noa@example.com',
        password: 'long enough',
      },
    ]);
    expect(store.getState().auth.availableSessions).toEqual([{ session, user }]);
  });

  it('keeps the new profile when an older session list arrives late', async () => {
    replies[CHECK] = { body: pending };
    const [{ session, user }] = profilesFixture as [(typeof profilesFixture)[number]];
    replies[ACCEPT] = { status: 201, body: { session, user } };
    const { onAccepted, store } = open();
    const list = slowSessionList(store, []);
    await screen.findByLabelText('Your name');
    type('Password', 'long enough');
    submit();
    await vi.waitFor(() => expect(sentTo(ACCEPT)).toHaveLength(1));
    await act(async () => list.arrive());
    await vi.waitFor(() => expect(onAccepted).toHaveBeenCalled());
    expect(store.getState().auth.availableSessions).toEqual([{ session, user }]);
  });

  it('keeps the form when the email address is taken', async () => {
    replies[CHECK] = { body: pending };
    replies[ACCEPT] = refusal(409, 'email_taken');
    const { onAccepted } = open();
    await screen.findByLabelText('Your name');
    type('Password', 'long enough');
    submit();
    expect(await screen.findByText(/Another profile already uses/)).toBeInTheDocument();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it('says so when the invitation ended while filling it in', async () => {
    replies[CHECK] = { body: pending };
    replies[ACCEPT] = refusal(410, 'link_revoked');
    open();
    await screen.findByLabelText('Your name');
    replies[CHECK] = { body: { state: 'revoked' } };
    type('Password', 'long enough');
    submit();
    expect(await screen.findByText('This link was withdrawn')).toBeInTheDocument();
  });

  it.each([
    ['expired', 'This link has expired'],
    ['revoked', 'This link was withdrawn'],
    ['accepted', 'This link was already used'],
  ])('explains a link that is %s', async (state, title) => {
    replies[CHECK] = { body: { state } };
    const { onLeave } = open();
    expect(await screen.findByText(title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Miauwatch' }));
    expect(onLeave).toHaveBeenCalled();
  });

  it('explains an unknown link, and one without its token', async () => {
    replies[CHECK] = refusal(404, 'link_unknown');
    open();
    expect(await screen.findByText("This link doesn't work")).toBeInTheDocument();
    cleanup();
    calls = [];
    open(null);
    expect(await screen.findByText("This link doesn't work")).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('checks again after a failure', async () => {
    replies[CHECK] = refusal(500);
    open();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    replies[CHECK] = { body: pending };
    fireEvent.click(retry);
    // Nothing to press twice while it checks
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText('Checking the link…')).toBeInTheDocument();
    expect(await screen.findByLabelText('Your name')).toBeInTheDocument();
  });
});

describe('PasswordResetPage', () => {
  const CHECK = '/api/auth/password-reset/check';
  const RESET = '/api/auth/password-reset';

  it('saves a new password typed twice, then leads into the app', async () => {
    replies[CHECK] = { body: { state: 'pending', expiresAt: EXPIRES } };
    replies[RESET] = { body: { success: true } };
    const onLeave = vi.fn();
    setupTest(<PasswordResetPage token="token" onLeave={onLeave} />);
    await screen.findByLabelText('New password');
    type('New password', 'long enough');
    type('Confirm password', 'different one');
    submit();
    expect(sentTo(RESET)).toEqual([]);

    type('Confirm password', 'long enough');
    submit();
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    expect(sentTo(RESET)).toEqual([{ token: 'token', password: 'long enough' }]);
    // The profile's sessions ended, here too
    expect(calls.some(({ path }) => path.endsWith('/auth/sessions'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open Miauwatch' }));
    expect(onLeave).toHaveBeenCalled();
  });

  it('asks for the sessions again when an older list was on its way', async () => {
    replies[CHECK] = { body: { state: 'pending', expiresAt: EXPIRES } };
    replies[RESET] = { body: { success: true } };
    const store = setupTest(<PasswordResetPage token="token" onLeave={vi.fn()} />);
    const list = slowSessionList(store, profilesFixture);
    await screen.findByLabelText('New password');
    type('New password', 'long enough');
    type('Confirm password', 'long enough');
    submit();
    await screen.findByText('Password changed');
    replies[SESSIONS] = { body: [] };
    await act(async () => list.arrive());
    await vi.waitFor(() => expect(sentTo(SESSIONS)).toHaveLength(2));
    await vi.waitFor(() => expect(store.getState().auth.availableSessions).toEqual([]));
  });

  it('explains a used link', async () => {
    replies[CHECK] = { body: { state: 'used' } };
    setupTest(<PasswordResetPage token="token" onLeave={vi.fn()} />);
    expect(await screen.findByText('This link was already used')).toBeInTheDocument();
  });
});

describe('useLinkCheck', () => {
  it('ignores the answer about an earlier link', async () => {
    const answers: Record<string, (value: { data: { state: string } }) => void> = {};
    const check = (token: string) =>
      new Promise<{ data: { state: string } }>(resolve => (answers[token] = resolve));
    const { result, rerender } = renderHook(({ token }) => useLinkCheck(token, check), {
      initialProps: { token: 'first' },
    });
    rerender({ token: 'second' });
    await act(async () => answers.second!({ data: { state: 'expired' } }));
    await act(async () => answers.first!({ data: { state: 'pending' } }));
    expect(result.current.phase).toEqual({ kind: 'ended', end: 'expired' });
  });
});
