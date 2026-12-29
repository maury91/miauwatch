import { libraryApi } from '@features/library/api/library.api';
import type { LibraryStatus, PlayableRef, SaveResult } from '@miauwatch/backend';
import { configureStore } from '@reduxjs/toolkit';
import { NavigationProvider } from '@shared/navigation';
import { authSlice } from '@store/slices/auth';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isSaved, useTitleLibrary } from './useTitleLibrary';

import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

const GIB = 1024 ** 3;
const { session, user } = profilesFixture[0]!;
const MOVIE: PlayableRef = { kind: 'movie', mediaId: 7 };
const preferences = { audioLanguage: null } as never;

let status: LibraryStatus | null;
let answers: SaveResult[];
let saves: unknown[];
let held: Promise<void> | undefined;

const fakeFetch = async (input: unknown, init: RequestInit = {}) => {
  const { pathname } = new URL(String(input), 'http://localhost');
  const json = (code: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status: code,
      headers: { 'Content-Type': 'application/json' },
    });
  if (pathname.endsWith('/status'))
    return status ? json(200, status) : json(404, { error: 'Not found', message: 'Not found' });
  const body = JSON.parse(String(init.body));
  if (pathname.endsWith('/remove')) return json(200, { items: 1, recoveredBytes: 8 * GIB });
  saves.push(body);
  await held;
  return json(200, answers.shift());
};

const copy = (overrides: Partial<LibraryStatus['items'][number]> = {}) => ({
  id: 'copy-1',
  origin: 'manual' as const,
  playable: MOVIE,
  progressPercent: 100,
  reason: null,
  state: 'ready' as const,
  ...overrides,
});

function Harness({ kind, onOpenStorage }: { kind: 'movie' | 'show'; onOpenStorage: () => void }) {
  const library = useTitleLibrary({
    kind,
    mediaId: 7,
    season: { seasonNumber: 2, name: 'Season 2' },
    preferences,
    onOpenStorage,
  });
  return (
    <>
      <p>{library.offered ? 'offered' : 'not offered'}</p>
      <p>{isSaved(library.copyOf(MOVIE)) ? 'kept' : 'not kept'}</p>
      <p>{library.notice}</p>
      <button onClick={() => library.toggle(MOVIE, 'Example Film')}>toggle</button>
      <button onClick={library.saveEpisodes}>episodes</button>
      {library.dialogs}
    </>
  );
}

const setupTest = async (kind: 'movie' | 'show' = 'movie') => {
  const store = configureStore({
    reducer: { auth: authSlice.reducer, [libraryApi.reducerPath]: libraryApi.reducer },
    middleware: getDefault => getDefault().concat(libraryApi.middleware),
    preloadedState: {
      auth: { currentSessionId: session, currentUser: user, availableSessions: profilesFixture },
    },
  });
  const onOpenStorage = vi.fn();
  render(
    <Provider store={store}>
      <NavigationProvider>
        <Harness kind={kind} onOpenStorage={onOpenStorage} />
      </NavigationProvider>
    </Provider>
  );
  const dialog = () => within(screen.getByRole('dialog'));
  const press = (name: string) => fireEvent.click(dialog().getByRole('button', { name }));
  /** The answer about the title is in. */
  const answered = () =>
    waitFor(() => {
      const queries = Object.values(store.getState()[libraryApi.reducerPath].queries);
      expect(queries.map(query => query?.status)).toEqual([
        expect.stringMatching(/fulfilled|rejected/),
      ]);
    });
  return { onOpenStorage, dialog, press, answered };
};

describe('useTitleLibrary', () => {
  beforeEach(() => {
    status = { available: true, canDownload: true, items: [] };
    answers = [];
    saves = [];
    held = undefined;
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('saves a movie, and asks before removing it', async () => {
    const { press, dialog } = await setupTest();
    await screen.findByText('offered');
    answers = [{ status: 'saved', saved: 1 }];
    status!.items = [copy()];
    fireEvent.click(screen.getByText('toggle'));
    expect(await screen.findByText('Saved to your storage.')).toBeInTheDocument();
    expect(saves).toEqual([{ target: MOVIE, preferences }]);
    await screen.findByText('kept');

    fireEvent.click(screen.getByText('toggle'));
    expect(await dialog().findByText(/gives back 8 GiB/)).toBeInTheDocument();
    status!.items = [];
    press('Remove');
    expect(await screen.findByText('Removed. 8 GiB given back.')).toBeInTheDocument();
    expect(await screen.findByText('not kept')).toBeInTheDocument();
  });

  it("saves the watchlist's copy, and tries a failed one again", async () => {
    status!.items = [copy({ origin: 'watchlist' })];
    await setupTest();
    await screen.findByText('offered');
    expect(screen.getByText('not kept')).toBeInTheDocument();
    expect(isSaved(copy({ state: 'failed' }))).toBe(false);
  });

  it('says how much space is missing, and leads to My storage', async () => {
    const { press, dialog, onOpenStorage } = await setupTest();
    await screen.findByText('offered');
    answers = [{ status: 'refused', reason: 'quota', missingBytes: 3 * GIB }];
    fireEvent.click(screen.getByText('toggle'));
    await screen.findByRole('dialog', { name: 'Not saved' });
    expect(dialog().getByText(/this needs 3 GiB more/)).toBeInTheDocument();
    press('Open My storage');
    expect(onOpenStorage).toHaveBeenCalled();
  });

  it('asks before saving the episodes that fit', async () => {
    const { press, dialog } = await setupTest('show');
    await screen.findByText('offered');
    fireEvent.click(screen.getByText('episodes'));
    answers = [
      {
        status: 'confirm',
        total: 10,
        alreadySaved: 1,
        automatic: 0,
        unavailable: 2,
        fits: 4,
        fitsBytes: 8 * GIB,
        bytes: 14 * GIB,
        missingBytes: 6 * GIB,
      },
      { status: 'saved', saved: 4 },
    ];
    press('Season 2');
    expect(
      await dialog().findByText('4 episodes can be saved. They take 8 GiB.')
    ).toBeInTheDocument();
    expect(dialog().getByText('1 is already saved.')).toBeInTheDocument();
    expect(dialog().getByText('2 have no source to download.')).toBeInTheDocument();
    expect(
      dialog().getByText('Saving all of them needs 6 GiB more in your storage.')
    ).toBeInTheDocument();
    press('Save the 4 that fit');
    expect(await screen.findByText('4 episodes saved.')).toBeInTheDocument();
    const target = { kind: 'season', showMediaId: 7, seasonNumber: 2 };
    expect(saves).toEqual([
      { target, preferences },
      { target, preferences, confirmed: 4 },
    ]);
  });

  it('offers to keep what the watchlist downloaded, though nothing else fits', async () => {
    const { press, dialog } = await setupTest('show');
    await screen.findByText('offered');
    fireEvent.click(screen.getByText('episodes'));
    answers = [
      {
        status: 'confirm',
        total: 2,
        alreadySaved: 0,
        automatic: 2,
        unavailable: 0,
        fits: 0,
        fitsBytes: 0,
        bytes: 0,
        missingBytes: 0,
      },
      { status: 'saved', saved: 2 },
    ];
    press('Season 2');
    expect(
      await dialog().findByText('2 downloaded for your watchlist will be kept for good.')
    ).toBeInTheDocument();
    press('Save 2 episodes');
    expect(await screen.findByText('2 episodes saved.')).toBeInTheDocument();
    expect(saves.at(-1)).toMatchObject({ confirmed: 0 });
  });

  it('keeps reading copies that download or wait, also after a failed read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      status!.items = [copy({ state: 'downloading' })];
      await setupTest();
      await screen.findByText('kept');
      status = null;
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      expect(screen.getByText('kept')).toBeInTheDocument();
      status = {
        available: true,
        canDownload: true,
        items: [copy({ state: 'awaiting_storage', reason: 'disk' })],
      };
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      const reads = vi.mocked(fetch).mock.calls.length;
      status.items = [];
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(reads);
      expect(screen.getByText('not kept')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('can be left while the episodes are looked up', async () => {
    let release = () => {};
    held = new Promise(resolve => (release = resolve));
    const { press } = await setupTest('show');
    await screen.findByText('offered');
    fireEvent.click(screen.getByText('episodes'));
    answers = [{ status: 'refused', reason: 'no_source', missingBytes: null }];
    press('All seasons');
    await screen.findByText('Looking up the episodes…');
    press('Cancel');
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['an older server', null],
    ['a profile not allowed to', { available: true, canDownload: false, items: [] }],
    ['a download service that cannot', { available: false, canDownload: true, items: [] }],
  ])('offers nothing with %s', async (_, answer) => {
    status = answer;
    const { answered } = await setupTest();
    await answered();
    expect(screen.getByText('not offered')).toBeInTheDocument();
  });
});
