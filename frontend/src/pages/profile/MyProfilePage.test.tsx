import { authApi } from '@features/auth/api/auth.api';
import { traktApi } from '@features/integrations/api/trakt-connection.api';
import { libraryApi } from '@features/library/api/library.api';
import { profilesApi } from '@features/profiles/api/profiles.api';
import type { DeviceSession, UserDto } from '@miauwatch/backend';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import MyProfilePage from './MyProfilePage';

import { librarySummary } from '@/__test-utils__/fixtures/library.fixtures';
import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown>;
  session: string | null;
}

const { session, user: fixture } = profilesFixture[0]!;
const THIS_DEVICE: DeviceSession = {
  id: 'device-1',
  current: true,
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/140.0 Safari/537.36',
  lastIpAddress: '192.0.2.10',
  lastAccessedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
};
const TV: DeviceSession = {
  ...THIS_DEVICE,
  id: 'device-2',
  current: false,
  userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.5) Chrome/69.0',
  lastIpAddress: null,
};

const NO_TRAKT = { connected: false, provider: 'trakt', accountId: null, username: null };

/** The profile as the server has it: saves change it, and it is what they answer. */
let stored: UserDto;
let devices: DeviceSession[];
let calls: Call[];
/** Failures for this test, by `METHOD /path` under /api/auth. */
let failures: Record<string, { status: number; code?: string }>;
/** Awaited by every save, so a test can keep one from landing. */
let held: Promise<void> | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const fakeFetch = async (input: unknown, init: RequestInit = {}) => {
  const url = new URL(String(input), 'http://localhost');
  const method = init.method ?? 'GET';
  const path = url.pathname.replace('/api/auth', '');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
  calls.push({ method, path, body, session: new Headers(init.headers).get('X-Session-Id') });
  if (method !== 'GET') await held;
  const failure = failures[`${method} ${path}`];
  if (failure)
    return json(failure.status, {
      error: 'Server text',
      message: 'Server text',
      errorId: 'e1',
      ...failure,
    });
  if (path === '/api/integrations/trakt/association') return json(200, NO_TRAKT);
  if (path === '/api/library/summary') return json(200, librarySummary());
  if (path === '/devices' && method === 'GET') return json(200, devices);
  if (method === 'DELETE') {
    devices = devices.filter(
      ({ id, current }) => current || !['/devices', `/devices/${id}`].includes(path)
    );
    return json(200, { revoked: 1 });
  }
  if (path === '/session/password') return json(200, { success: true });
  const changes = { ...body };
  if (body.notifications)
    changes.notifications = { ...stored.notifications, ...body.notifications };
  delete changes.currentPassword;
  stored =
    path === '/session/preferences' && method === 'PUT'
      ? { ...stored, languagePreferences: body }
      : { ...stored, ...changes };
  return json(200, stored);
};

const setupTest = async ({ olderServer = false } = {}) => {
  if (olderServer) {
    const older: Partial<UserDto> = { ...stored };
    delete older.autoplayNext;
    delete older.showSourceStats;
    delete older.dualSourceOffer;
    delete older.maxVideoQuality;
    delete older.autoDownloadWatchlist;
    delete older.notifications;
    stored = older as UserDto;
  }
  const store = configureStore({
    reducer: {
      auth: authSlice.reducer,
      [authApi.reducerPath]: authApi.reducer,
      [profilesApi.reducerPath]: profilesApi.reducer,
      [libraryApi.reducerPath]: libraryApi.reducer,
      [traktApi.reducerPath]: traktApi.reducer,
    },
    middleware: getDefault =>
      getDefault().concat(
        authApi.middleware,
        profilesApi.middleware,
        libraryApi.middleware,
        traktApi.middleware
      ),
    preloadedState: {
      auth: {
        currentSessionId: session,
        currentUser: stored,
        availableSessions: [{ session, user: stored }],
      },
    },
  });
  const onEdit = vi.fn();
  const onOpenStorage = vi.fn();
  render(
    <Provider store={store}>
      <MyProfilePage onDismiss={vi.fn()} onEdit={onEdit} onOpenStorage={onOpenStorage} />
    </Provider>
  );
  if (!olderServer) await screen.findByText('This device');
  const saves = () => calls.filter(({ method }) => method !== 'GET');
  const dialog = () => within(screen.getByRole('dialog'));
  return { store, onEdit, onOpenStorage, saves, dialog };
};

const toggleOf = (name: string) => screen.getByRole('switch', { name });
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

describe('MyProfilePage', () => {
  beforeEach(() => {
    stored = { ...fixture };
    devices = [TV, THIS_DEVICE];
    calls = [];
    failures = {};
    held = undefined;
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
    // jsdom lays nothing out; the navigation layer only sees elements with a box
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(
      () => [{}] as unknown as DOMRectList
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ['Play the next episode automatically', 'PATCH', '/session/preferences', 'autoplayNext'],
    ['Search for better video quality', 'PUT', '/session/dual-source', 'dualSourceOffer'],
    ['Watch-once downloads', 'PUT', '/session/watch-once', 'watchOnce'],
    ['Live source details', 'PUT', '/session/source-stats', 'showSourceStats'],
  ] as const)('saves "%s" as soon as it changes', async (name, method, path, field) => {
    const { saves, store } = await setupTest();
    const before = Boolean(stored[field]);
    expect(toggleOf(name)).toHaveAttribute('aria-checked', String(before));
    fireEvent.click(toggleOf(name));
    expect(toggleOf(name)).toHaveAttribute('aria-checked', String(!before));
    expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
    expect(saves()).toEqual([{ method, path, body: { [field]: !before }, session }]);
    expect(store.getState().auth.currentUser?.[field]).toBe(!before);
  });

  it('saves only the latest choice once the earlier save lands', async () => {
    const { saves } = await setupTest();
    let land = () => {};
    held = new Promise(resolve => (land = resolve));
    const toggle = toggleOf('Watch-once downloads');
    fireEvent.click(toggle);
    await waitFor(() => expect(saves()).toHaveLength(1));
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    land();
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]!.body).toEqual({ watchOnce: false });
    expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('saves the highest picture quality and bitrate together, each as chosen', async () => {
    const { saves } = await setupTest();
    let land = () => {};
    held = new Promise(resolve => (land = resolve));
    const quality = screen.getByRole('combobox', { name: /^Highest picture quality/ });
    const bitrate = screen.getByRole('combobox', { name: /^Highest bitrate/ });
    expect(quality).toHaveValue('none');
    expect(bitrate).toHaveValue('none');
    type(quality, 'FHD');
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.body).toEqual({ maxVideoQuality: 'FHD' });
    // Chosen before the first save lands: the next save carries both
    type(bitrate, '11000');
    expect(bitrate).toHaveValue('11000');
    land();
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]!.body).toEqual({ maxVideoQuality: 'FHD', maxBitrateKbps: 11_000 });
  });

  it('keeps a language that could not be saved, and saves it with the next one', async () => {
    const { saves } = await setupTest();
    failures['PUT /session/preferences'] = { status: 500 };
    const [audio, anime] = screen
      .getAllByRole('combobox')
      .filter(select => within(select).queryByText('Original language'));
    type(audio!, 'it');
    expect(await screen.findByText("Couldn't save your preferences. Try again.")).toBeVisible();
    expect(audio).toHaveValue('it');
    failures = {};
    type(anime!, 'ja');
    await screen.findByText('Preferences saved');
    expect(saves()[1]!.body).toMatchObject({ audio: { default: 'it', anime: 'ja' } });
  });

  it('says how much storage is used, and opens it', async () => {
    const { onOpenStorage } = await setupTest();
    expect(await screen.findByText('24 GiB')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'My storage Open' }));
    expect(onOpenStorage).toHaveBeenCalled();
  });

  it("shows how each section's own changes were saved", async () => {
    await setupTest();
    const section = (name: string) =>
      within(screen.getByRole('heading', { name }).closest('section')!);
    const failed = "Couldn't save your preferences. Try again.";
    failures['PUT /session/preferences'] = { status: 500 };
    const audio = section('Audio').getAllByRole('combobox')[0]!;
    type(audio, 'it');
    expect(await section('Audio').findByText(failed)).toBeInTheDocument();

    fireEvent.click(toggleOf('Watch-once downloads'));
    expect(await section('Playback').findByText('Preferences saved')).toBeInTheDocument();
    expect(section('Playback').queryByText(failed)).toBeNull();
    expect(section('Audio').getByText(failed)).toBeInTheDocument();

    // Languages are saved together: the next one that lands settles both sections
    failures = {};
    fireEvent.click(toggleOf('Automatic subtitles'));
    expect(await section('Subtitles').findByText('Preferences saved')).toBeInTheDocument();
    expect(screen.queryByText(failed)).toBeNull();
    expect(screen.getAllByText('Preferences saved')).toHaveLength(1);
  });

  it('opens the editor of the name and Plushie', async () => {
    const { onEdit } = await setupTest();
    fireEvent.click(screen.getByRole('button', { name: 'Name and Plushie Edit' }));
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('changes the email address with the password', async () => {
    const { dialog, saves, store } = await setupTest();
    fireEvent.click(screen.getByRole('button', { name: 'Email address Change' }));
    const save = dialog().getByRole('button', { name: 'Save' });
    type(dialog().getByLabelText('New email address'), 'new@example.com');
    expect(save).toBeDisabled();
    type(dialog().getByLabelText('Current password'), 'wrong');

    failures['PUT /session/email'] = { status: 403, code: 'wrong_password' };
    fireEvent.click(save);
    expect(await dialog().findByText("That isn't your current password.")).toBeInTheDocument();
    failures['PUT /session/email'] = { status: 429, code: 'too_many_attempts' };
    fireEvent.click(save);
    expect(await dialog().findByText(/^Too many wrong passwords/)).toBeInTheDocument();

    failures = {};
    type(dialog().getByLabelText('Current password'), 'right');
    fireEvent.click(save);
    expect(await screen.findByText('Your email address is changed.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saves().at(-1)!.body).toEqual({ currentPassword: 'right', email: 'new@example.com' });
    expect(store.getState().auth.currentUser?.email).toBe('new@example.com');
    expect(screen.getByText('new@example.com')).toBeInTheDocument();
  });

  it('changes the password, then shows which devices are left', async () => {
    const { dialog, saves } = await setupTest();
    expect(screen.getByText('Samsung TV')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Password Change' }));
    type(dialog().getByLabelText('Current password'), 'old-password');
    type(dialog().getByLabelText('New password'), 'short');
    expect(dialog().getByRole('button', { name: 'Save' })).toBeDisabled();
    type(dialog().getByLabelText('New password'), 'long-enough');
    devices = [THIS_DEVICE];
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Your password is changed/)).toBeInTheDocument();
    expect(saves()[0]!.body).toEqual({
      currentPassword: 'old-password',
      newPassword: 'long-enough',
    });
    await waitFor(() => expect(screen.queryByText('Samsung TV')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Sign out other devices' })).toBeNull();
  });

  it('lists this device first, without a way to sign it out here', async () => {
    await setupTest();
    const rows = within(screen.getByRole('list', { name: 'Devices' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Chrome on macOSLast used just now · 192.0.2.10This device');
    expect(within(rows[0]!).queryByRole('button')).toBeNull();
    expect(rows[1]).toHaveTextContent('Samsung TVLast used just now');
  });

  it.each([
    ['one device', 'Samsung TV Sign out', '/devices/device-2', 'Samsung TV is signed out.'],
    [
      'all the other devices',
      'Sign out other devices',
      '/devices',
      'Your other devices are signed out.',
    ],
  ])('signs out %s after asking', async (_what, button, path, notice) => {
    const { dialog, saves } = await setupTest();
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(saves()).toEqual([]);
    fireEvent.click(dialog().getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(saves()).toEqual([{ method: 'DELETE', path, body: {}, session }]);
    await waitFor(() => expect(screen.queryByText('Samsung TV')).toBeNull());
  });

  it('offers another try when the devices do not load', async () => {
    failures['GET /devices'] = { status: 500 };
    const setup = setupTest();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    failures = {};
    fireEvent.click(retry);
    await act(() => setup);
    expect(screen.getByText('Samsung TV')).toBeInTheDocument();
  });

  it('leaves out what an older server does not have', async () => {
    await setupTest({ olderServer: true });
    expect(screen.getAllByRole('switch')).toEqual([
      toggleOf('Watch-once downloads'),
      toggleOf('Automatic subtitles'),
    ]);
    expect(screen.queryByRole('combobox', { name: /^Highest/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Email address Change' })).toBeNull();
    expect(screen.queryByText('Security')).toBeNull();
    // Connecting Trakt is older than what this server lacks
    expect(calls.map(({ path }) => path)).toEqual(['/api/integrations/trakt/association']);
  });

  it('turns notifications off and on', async () => {
    const { saves } = await setupTest();
    await waitFor(() => expect(toggleOf('Trakt')).toBeInTheDocument());
    fireEvent.click(toggleOf('New episodes'));
    expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
    expect(toggleOf('New episodes')).toHaveAttribute('aria-checked', 'false');
    expect(toggleOf('Better quality')).toHaveAttribute('aria-checked', 'true');
    expect(saves().map(({ path, body }) => [path, body])).toEqual([
      ['/session/preferences', { notifications: { newEpisodes: false } }],
    ]);
  });

  it('offers storage requests to administrators, and Trakt where the server has it', async () => {
    stored = { ...stored, role: 'user' as UserDto['role'] };
    failures['GET /api/integrations/trakt/association'] = {
      status: 503,
      code: 'service_not_configured',
    };
    await setupTest();
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'Trakt' })).toBeNull());
    expect(toggleOf('Storage')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Saved titles' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Storage requests' })).toBeNull();
  });
});
