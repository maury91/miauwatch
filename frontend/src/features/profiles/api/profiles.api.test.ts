import { configureStore } from '@reduxjs/toolkit';
import { addSession, authSlice, setSession } from '@store/slices/auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({
  createUser: vi.fn(),
  login: vi.fn(),
  refresh: vi.fn(),
  changeEmail: vi.fn(),
  setWatchOnce: vi.fn(),
}));

vi.mock('@shared/api/backend-client', () => ({
  backendClient: {
    api: {
      auth: {
        users: { $post: backend.createUser },
        login: { $post: backend.login },
        refresh: { ':session': { $post: backend.refresh } },
        session: {
          email: { $put: backend.changeEmail },
          'watch-once': { $put: backend.setWatchOnce },
        },
      },
    },
  },
}));

import { profilesApi } from './profiles.api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const user = {
  id: 'user-2',
  email: 'alex@example.com',
  displayName: 'Alex',
  role: 'user' as const,
  avatar: { kind: 'pill' },
  avatarVersion: null,
};

const setupTest = () => {
  const store = configureStore({
    reducer: { auth: authSlice.reducer, [profilesApi.reducerPath]: profilesApi.reducer },
    middleware: getDefault => getDefault().concat(profilesApi.middleware),
  });
  const create = () =>
    store.dispatch(
      profilesApi.endpoints.createProfile.initiate({
        adminSession: 'admin-session',
        email: user.email,
        password: 'a-password',
        displayName: user.displayName,
        avatar: user.avatar,
      })
    );
  return { store, create };
};

describe('createProfile', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('signs in an account an earlier try created, instead of reporting it taken', async () => {
    const { store, create } = setupTest();
    backend.createUser.mockResolvedValue(
      json(409, { error: 'An account with this email already exists' })
    );
    backend.login.mockResolvedValue(json(200, { session: 'new-session', user }));

    const result = await create();

    expect(result).toEqual({ data: { session: 'new-session', user } });
    expect(store.getState().auth.availableSessions).toEqual([{ session: 'new-session', user }]);
  });

  it('reports a taken email when its password does not sign it in', async () => {
    const { store, create } = setupTest();
    backend.createUser.mockResolvedValue(
      json(409, { error: 'An account with this email already exists' })
    );
    backend.login.mockResolvedValue(json(401, { error: 'Invalid credentials' }));

    const result = await create();

    expect(result).toEqual({
      error: { status: 409, data: 'An account with this email already exists' },
    });
    expect(store.getState().auth.availableSessions).toEqual([]);
  });
});

describe('changing a profile', () => {
  it('keeps a new email address when an older preference save answers after it', async () => {
    const { store } = setupTest();
    const profile = { ...user, watchOnce: false } as unknown as Parameters<
      typeof addSession
    >[0]['user'];
    store.dispatch(addSession({ session: 's', user: profile }));
    store.dispatch(setSession('s'));
    let answer: (response: Response) => void = () => {};
    backend.setWatchOnce.mockReturnValue(new Promise(resolve => (answer = resolve)));
    backend.changeEmail.mockResolvedValue(json(200, { ...profile, email: 'new@example.com' }));

    const { updateWatchOnce, changeEmail } = profilesApi.endpoints;
    const saving = store.dispatch(updateWatchOnce.initiate({ session: 's', watchOnce: true }));
    await store.dispatch(
      changeEmail.initiate({ session: 's', currentPassword: 'p', email: 'new@example.com' })
    );
    answer(json(200, { ...profile, watchOnce: true }));
    await saving;

    const { currentUser, availableSessions } = store.getState().auth;
    // Everything else of the profile stays
    expect(currentUser).toEqual({ ...profile, email: 'new@example.com', watchOnce: true });
    expect(availableSessions[0]!.user).toEqual(currentUser);
  });
});
