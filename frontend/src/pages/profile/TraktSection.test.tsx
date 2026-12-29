import { traktApi } from '@features/integrations/api/trakt-connection.api';
import { libraryApi } from '@features/library/api/library.api';
import { profilesApi } from '@features/profiles/api/profiles.api';
import type { ProviderAssociation } from '@miauwatch/service-contracts';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const { session, user } = profilesFixture[0]!;
const TRAKT_PATH = '/api/integrations/trakt/association';
const NO_TRAKT = { connected: false, provider: 'trakt', accountId: null, username: null };
const TRAKT: ProviderAssociation = {
  connected: true,
  provider: 'trakt',
  accountId: 'alice',
  username: 'alice',
  state: 'ok',
  lastSuccessAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  settings: { scrobble: true, syncHistory: true, syncWatchlist: false },
};
/** The connection as the server has it: saves change it, and it is what they answer. */
let trakt: ProviderAssociation;
let syncAnswer: string;
let calls: Call[];
/** Holds back the answers to saves and syncs. */
let held: Promise<void> | null;
/** Failures for this test, by `METHOD /path`. */
let failures: Record<string, { status: number; code?: string }>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const fakeFetch = async (input: unknown, init: RequestInit = {}) => {
  const { pathname: path } = new URL(String(input), 'http://localhost');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
  calls.push({ method, path, body, session: new Headers(init.headers).get('X-Session-Id') });
  if (path === '/api/integrations/trakt/sync') await held;
  const failure = failures[`${method} ${path}`];
  if (failure)
    return json(failure.status, {
      error: 'Server text',
      message: 'Server text',
      errorId: 'e1',
      ...failure,
    });
  if (path === '/api/integrations/trakt/sync') return json(200, { state: syncAnswer });
  if (path === '/api/auth/devices') return json(200, []);
  if (path === '/api/library/summary') return json(200, librarySummary());
  if (path !== TRAKT_PATH) throw new Error(`Unexpected request to ${path}`);
  if (method === 'DELETE') trakt = NO_TRAKT;
  if (method === 'PATCH') {
    trakt = { ...trakt, settings: { ...trakt.settings!, ...body } };
    const answer = json(200, trakt);
    await held;
    return answer;
  }
  return json(200, trakt);
};

const setupTest = async () => {
  const store = configureStore({
    reducer: {
      auth: authSlice.reducer,
      [profilesApi.reducerPath]: profilesApi.reducer,
      [libraryApi.reducerPath]: libraryApi.reducer,
      [traktApi.reducerPath]: traktApi.reducer,
    },
    middleware: getDefault =>
      getDefault().concat(profilesApi.middleware, libraryApi.middleware, traktApi.middleware),
    preloadedState: {
      auth: {
        currentSessionId: session,
        currentUser: user,
        availableSessions: [{ session, user }],
      },
    },
  });
  render(
    <Provider store={store}>
      <MyProfilePage onDismiss={vi.fn()} onEdit={vi.fn()} onOpenStorage={vi.fn()} />
    </Provider>
  );
  await waitFor(() => expect(calls).not.toEqual([]));
  const saves = () => calls.filter(({ method }) => method !== 'GET');
  const dialog = () => within(screen.getByRole('dialog'));
  return { saves, dialog };
};

const toggleOf = (name: string) => screen.getByRole('switch', { name });

describe('TraktSection', () => {
  beforeEach(() => {
    trakt = NO_TRAKT;
    syncAnswer = 'started';
    calls = [];
    failures = {};
    held = null;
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

  it('shows how the connection does, and saves what it exchanges', async () => {
    trakt = TRAKT;
    const { saves } = await setupTest();
    expect(await screen.findByText('@alice')).toBeInTheDocument();
    expect(screen.getByText('Last synced 5m ago')).toBeInTheDocument();
    fireEvent.click(toggleOf('Send what I watch to Trakt'));
    fireEvent.click(toggleOf('Keep watchlists in sync'));
    expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
    expect(saves().at(-1)).toEqual({
      method: 'PATCH',
      path: TRAKT_PATH,
      body: { scrobble: false, syncWatchlist: true },
      session,
    });
    expect(toggleOf('Send what I watch to Trakt')).toHaveAttribute('aria-checked', 'false');
    expect(toggleOf('Import my Trakt history')).toHaveAttribute('aria-checked', 'true');
  });

  it('says when the sync that was asked for is done, or came too soon', async () => {
    trakt = TRAKT;
    await setupTest();
    const sync = await screen.findByRole('button', { name: 'Sync now' });
    fireEvent.click(sync);
    expect(await screen.findByText('Syncing with Trakt…')).toBeInTheDocument();
    trakt = { ...TRAKT, lastSuccessAt: new Date().toISOString() };
    expect(
      await screen.findByText('Synced with Trakt.', {}, { timeout: 6_000 })
    ).toBeInTheDocument();
    expect(screen.getByText('Last synced just now')).toBeInTheDocument();
    syncAnswer = 'too_soon';
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText(/Try again in a minute/)).toBeInTheDocument();
    syncAnswer = 'nothing_to_sync';
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('Nothing is waiting to be sent to Trakt.')).toBeInTheDocument();
  }, 10_000);

  it('disconnects after asking', async () => {
    trakt = TRAKT;
    const { saves, dialog } = await setupTest();
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(saves()).toEqual([]);
    fireEvent.click(dialog().getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Trakt is disconnected.')).toBeInTheDocument();
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Import my Trakt history' })).toBeNull();
  });

  it('keeps saying that a save failed, waits while something still fails, and forgets both with the account', async () => {
    trakt = { ...TRAKT, state: 'error' };
    failures[`PATCH ${TRAKT_PATH}`] = { status: 500 };
    const { dialog } = await setupTest();
    fireEvent.click(await screen.findByRole('switch', { name: 'Send what I watch to Trakt' }));
    const failed = /try again/i;
    expect(await screen.findByRole('alert')).toHaveTextContent(failed);
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    // Something was exchanged, but another kind still fails
    trakt = { ...trakt, lastSuccessAt: new Date().toISOString() };
    expect(await screen.findByText(/Last synced just now/, {}, { timeout: 5_000 })).toBeVisible();
    expect(screen.getByText('Syncing with Trakt…')).toBeInTheDocument();
    trakt = { ...trakt, state: 'ok' };
    expect(
      await screen.findByText('Synced with Trakt.', {}, { timeout: 5_000 })
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(failed);

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  }, 15_000);

  it('stays disconnected when the answer to a save comes late', async () => {
    trakt = TRAKT;
    const { dialog } = await setupTest();
    let release = () => {};
    held = new Promise(resolve => (release = resolve));
    fireEvent.click(await screen.findByRole('switch', { name: 'Keep watchlists in sync' }));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Trakt is disconnected.')).toBeInTheDocument();
    release();
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.queryByText('Preferences saved')).toBeNull();
  });

  it.each(['failed', 'too_soon'])(
    'says it is disconnected, not what became of an earlier sync: %s',
    async outcome => {
      trakt = TRAKT;
      const { dialog } = await setupTest();
      let release = () => {};
      held = new Promise(resolve => (release = resolve));
      fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
      fireEvent.click(dialog().getByRole('button', { name: 'Disconnect' }));
      expect(await screen.findByText('Trakt is disconnected.')).toBeInTheDocument();
      if (outcome === 'failed') failures['POST /api/integrations/trakt/sync'] = { status: 500 };
      else syncAnswer = outcome;
      release();
      expect(await screen.findByText('Not connected')).toBeInTheDocument();
      expect(screen.getByText('Trakt is disconnected.')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  it('says it is disconnected after a setting was changed, and stops waiting for a sync', async () => {
    trakt = TRAKT;
    const { dialog } = await setupTest();
    fireEvent.click(await screen.findByRole('switch', { name: 'Keep watchlists in sync' }));
    expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('Syncing with Trakt…')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Trakt is disconnected.')).toBeInTheDocument();
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(screen.queryByText('Syncing with Trakt…')).toBeNull();
    // Longer than it is looked at while a sync is waited for
    calls = [];
    await new Promise(resolve => setTimeout(resolve, 3_500));
    expect(calls).toEqual([]);
    expect(screen.getByText('Trakt is disconnected.')).toBeInTheDocument();
  }, 10_000);

  it.each([
    [{ state: 'needs_reconnect' }, /no longer accepts/, 'Trakt account Connect again'],
    [{ state: 'moved', connected: false }, /@alice was moved/, 'Trakt account Connect'],
  ] as const)('offers to connect when it is %j', async (change, text, button) => {
    trakt = { ...TRAKT, ...change };
    const { dialog } = await setupTest();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(dialog().queryByRole('button', { name: 'Don’t ask again' })).toBeNull();
  });

  it('offers no settings on a server without them, and nothing without Trakt', async () => {
    trakt = { ...TRAKT, state: undefined, settings: undefined, lastSuccessAt: undefined };
    await setupTest();
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Import my Trakt history' })).toBeNull();
    cleanup();
    failures[`GET ${TRAKT_PATH}`] = { status: 503, code: 'service_not_configured' };
    await setupTest();
    await waitFor(() => expect(screen.queryByText('Trakt account')).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Trakt' })).toBeNull();
  });
});
