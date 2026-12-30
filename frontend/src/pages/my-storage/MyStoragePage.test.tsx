import { authApi } from '@features/auth/api/auth.api';
import { libraryApi } from '@features/library/api/library.api';
import { profilesApi } from '@features/profiles/api/profiles.api';
import type { LibraryItem, LibrarySummary } from '@miauwatch/backend';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import MyStoragePage from './MyStoragePage';

import {
  libraryItems,
  libraryPage,
  librarySuggestions,
  librarySummary,
} from '@/__test-utils__/fixtures/library.fixtures';
import { profilesFixture } from '@/__test-utils__/fixtures/profiles.fixtures';

const GIB = 1024 ** 3;
const { session, user } = profilesFixture[0]!;

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
}

let items: LibraryItem[];
let summary: LibrarySummary;
let calls: Call[];
/** Failures for this test, by `METHOD /path` under /api. */
let failures: Record<string, { status: number; code?: string }>;
/** Whether the list comes one title per page. */
let paged: boolean;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const fakeFetch = async (input: unknown, init: RequestInit = {}) => {
  const url = new URL(String(input), 'http://localhost');
  const call: Call = {
    method: init.method ?? 'GET',
    path: url.pathname.replace('/api', ''),
    query: Object.fromEntries(url.searchParams),
    body: typeof init.body === 'string' ? JSON.parse(init.body) : {},
  };
  calls.push(call);
  const failure = failures[`${call.method} ${call.path}`];
  if (failure)
    return json(failure.status, { error: 'Text', message: 'Text', errorId: 'e1', ...failure });
  switch (call.path) {
    case '/library/summary':
      return json(200, summary);
    case '/library': {
      if (!paged) return json(200, libraryPage(items));
      const offset = Number(call.query['offset']);
      return json(200, {
        ...libraryPage(items),
        items: items.slice(offset, offset + 1),
        nextOffset: offset + 1 < items.length ? offset + 1 : null,
      });
    }
    case '/library/remove': {
      const ids = call.body['ids'] as string[];
      const removed = items.filter(({ id }) => ids.includes(id));
      if (!call.body['dryRun']) items = items.filter(({ id }) => !ids.includes(id));
      return json(200, {
        items: removed.length,
        recoveredBytes: removed.reduce((sum, { bytes }) => sum + bytes, 0),
      });
    }
    case '/library/storage-request':
      summary = { ...summary, request: { id: 'r1', createdAt: '', ...call.body } as never };
      return json(200, summary.request);
    default:
      return json(200, { ...user, ...call.body });
  }
};

const setupTest = async () => {
  const store = configureStore({
    reducer: {
      auth: authSlice.reducer,
      [authApi.reducerPath]: authApi.reducer,
      [profilesApi.reducerPath]: profilesApi.reducer,
      [libraryApi.reducerPath]: libraryApi.reducer,
    },
    middleware: getDefault =>
      getDefault().concat(authApi.middleware, profilesApi.middleware, libraryApi.middleware),
    preloadedState: {
      auth: { currentSessionId: session, currentUser: user, availableSessions: profilesFixture },
    },
  });
  const onOpenTitle = vi.fn();
  render(
    <Provider store={store}>
      <MyStoragePage onDismiss={vi.fn()} onOpenTitle={onOpenTitle} />
    </Provider>
  );
  const lastList = () => calls.filter(({ path }) => path === '/library').at(-1)?.query;
  const sent = (path: string) => calls.filter(call => call.path === path).map(({ body }) => body);
  const dialog = () => within(screen.getByRole('dialog'));
  return { onOpenTitle, lastList, sent, dialog, store };
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('MyStoragePage', () => {
  beforeEach(() => {
    items = libraryItems();
    summary = librarySummary();
    calls = [];
    failures = {};
    paged = false;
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

  it('says how much is used, and how each title stands', async () => {
    const { onOpenTitle } = await setupTest();
    expect(await screen.findByRole('progressbar', { name: 'Space used' })).toHaveAttribute(
      'aria-valuetext',
      '24 GiB of 25 GiB'
    );
    expect(await screen.findByText('Saved · 8 GiB · Watched')).toBeInTheDocument();
    expect(screen.getByText('Downloading, 42% · 2 GiB')).toBeInTheDocument();
    expect(
      screen.getByText('Waiting for room in your storage · 8 GiB · From your watchlist')
    ).toBeInTheDocument();
    press('The End of Oak Street · S1 E1');
    expect(onOpenTitle).toHaveBeenCalledWith(items[1]!.playable);
  });

  it('suggests the watched titles when the space runs out', async () => {
    const { lastList } = await setupTest();
    expect(
      await screen.findByText(/Removing 1 finished title gives back 8 GiB/)
    ).toBeInTheDocument();
    press('Show watched titles');
    await waitFor(() => expect(lastList()).toMatchObject({ watched: 'true' }));
  });

  it('removes a title once it said what that gives back', async () => {
    const { onOpenTitle, sent, dialog } = await setupTest();
    await screen.findByText('The Housemaid');
    press('Remove The Housemaid from my storage');
    expect(await dialog().findByText('This gives back 8 GiB of your space.')).toBeInTheDocument();
    expect(sent('/library/remove')).toEqual([{ ids: [items[0]!.id], dryRun: true }]);
    fireEvent.click(dialog().getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Removed. 8 GiB given back.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('The Housemaid')).toBeNull());
    expect(onOpenTitle).not.toHaveBeenCalled();
  });

  it('keeps the question open when removing fails', async () => {
    const { dialog } = await setupTest();
    await screen.findByText('The Housemaid');
    press('Remove The Housemaid from my storage');
    await dialog().findByText(/gives back/);
    failures['POST /library/remove'] = { status: 500 };
    fireEvent.click(dialog().getByRole('button', { name: 'Remove' }));
    expect(await dialog().findByText("Couldn't remove this. Try again.")).toBeInTheDocument();
  });

  it('removes the ticked titles together', async () => {
    const { sent, dialog } = await setupTest();
    await screen.findByText('The Housemaid');
    press('Select');
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    press('Select all shown');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Obsession' }));
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    press('Remove');
    await dialog().findByText(/gives back/);
    fireEvent.click(dialog().getByRole('button', { name: 'Remove' }));
    await screen.findByText(/^Removed\./);
    const [first, second, , last] = libraryItems();
    expect(sent('/library/remove').at(-1)).toEqual({ ids: [first!.id, second!.id, last!.id] });
  });

  it('forgets the ticks when the filters change', async () => {
    await setupTest();
    await screen.findByText('The Housemaid');
    press('Select');
    press('Select all shown');
    press('Show watched titles');
    expect(await screen.findByText('0 selected')).toBeInTheDocument();
  });

  it('loads the next titles on request', async () => {
    paged = true;
    const { lastList } = await setupTest();
    await screen.findByText('The Housemaid');
    expect(screen.queryByText('Obsession')).toBeNull();
    press('Show more');
    expect(await screen.findByText('The End of Oak Street · S1 E1')).toBeInTheDocument();
    expect(lastList()).toMatchObject({ offset: '1' });
    expect(screen.getByText('The Housemaid')).toBeInTheDocument();
  });

  it('asks for more space', async () => {
    const { sent, dialog } = await setupTest();
    await screen.findByText('The Housemaid');
    press('Ask for more space');
    fireEvent.change(dialog().getByRole('textbox', { name: /^Message/ }), {
      target: { value: ' Holidays ' },
    });
    fireEvent.click(dialog().getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Request sent.')).toBeInTheDocument();
    // The first size above the 25 GiB it has
    expect(sent('/library/storage-request')).toEqual([
      { requestedBytes: 50 * GIB, message: 'Holidays' },
    ]);
    expect(await screen.findByText(/You asked for 50 GiB/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change request' })).toBeInTheDocument();
  });

  it('asks for a size above the limit, also when that is raised meanwhile', async () => {
    const { sent, dialog, store } = await setupTest();
    await screen.findByText('The Housemaid');
    press('Ask for more space');
    const size = () => dialog().getByRole('combobox', { name: 'Space you need' });
    const raise = async (quotaGib: number) => {
      summary = { ...summary, quotaBytes: quotaGib * GIB };
      act(() => void store.dispatch(libraryApi.util.invalidateTags(['Library'])));
    };
    fireEvent.change(size(), { target: { value: String(100 * GIB) } });
    await raise(50);
    await waitFor(() => expect(within(size()).queryByText('50 GiB')).toBeNull());
    expect(size()).toHaveValue(String(100 * GIB));
    await raise(100);
    await waitFor(() => expect(size()).toHaveValue(String(200 * GIB)));
    fireEvent.click(dialog().getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Request sent.')).toBeInTheDocument();
    expect(sent('/library/storage-request')).toEqual([
      { requestedBytes: 200 * GIB, message: null },
    ]);
  });

  it('saves the watchlist download choice, then reads the storage again', async () => {
    const { sent } = await setupTest();
    await screen.findByText('The Housemaid');
    const before = sent('/library/summary').length;
    fireEvent.click(screen.getByRole('switch', { name: 'Download my watchlist' }));
    await waitFor(() =>
      expect(sent('/auth/session/preferences')).toEqual([{ autoDownloadWatchlist: true }])
    );
    await waitFor(() => expect(sent('/library/summary').length).toBeGreaterThan(before));
  });

  it('removes a suggested title', async () => {
    summary = librarySummary({ suggestions: librarySuggestions() });
    const { sent, dialog } = await setupTest();
    const suggestions = within(await screen.findByRole('list', { name: 'Free up space' }));
    expect(suggestions.getByText('Watched · 8 GiB')).toBeInTheDocument();
    expect(suggestions.getByText('Not watched for two months · 2 GiB')).toBeInTheDocument();
    fireEvent.click(suggestions.getByRole('button', { name: /The End of Oak Street · 1 episode/ }));
    await dialog().findByText(/gives back/);
    fireEvent.click(dialog().getByRole('button', { name: 'Remove' }));
    await screen.findByText(/^Removed\./);
    expect(sent('/library/remove').at(-1)).toEqual({ ids: [items[0]!.id.replace(/1$/, '2')] });
  });

  it('saves after how long watched titles are removed', async () => {
    const { sent } = await setupTest();
    await screen.findByText('Kept titles');
    fireEvent.change(screen.getByRole('combobox', { name: /^Remove what I watched/ }), {
      target: { value: '14' },
    });
    await waitFor(() =>
      expect(sent('/auth/session/preferences')).toEqual([{ libraryCleanupDays: 14 }])
    );
  });

  it('says that titles cannot be saved, and offers no more space without a limit', async () => {
    summary = librarySummary({ canDownload: false, quotaBytes: null });
    await setupTest();
    expect(await screen.findByText(/You can't save titles\./)).toBeInTheDocument();
    expect(screen.getByText('24 GiB used, no limit')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask for more space' })).toBeNull();
  });

  it('offers another try when only the list fails', async () => {
    summary = librarySummary({ downloading: 0, waiting: 0 });
    failures['GET /library'] = { status: 500 };
    await setupTest();
    expect(await screen.findByText("Couldn't load your storage.")).toBeInTheDocument();
    failures = {};
    press('Try again');
    expect(await screen.findByText('The Housemaid')).toBeInTheDocument();
  });

  it('reads the list again until it shows what the summary says is finished', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      summary = librarySummary({ downloading: 0, waiting: 0 });
      await setupTest();
      expect(await screen.findByText('Downloading, 42% · 2 GiB')).toBeInTheDocument();
      items = items.map(item => ({ ...item, state: 'ready' as const, progressPercent: null }));
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      await waitFor(() => expect(screen.queryByText(/^Downloading/)).toBeNull());
      const reads = calls.length;
      await act(() => vi.advanceTimersByTimeAsync(25_000));
      expect(calls).toHaveLength(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers another try when nothing loads', async () => {
    failures['GET /library/summary'] = { status: 500 };
    await setupTest();
    expect(await screen.findByText("Couldn't load your storage.")).toBeInTheDocument();
    failures = {};
    press('Try again');
    expect(await screen.findByText('The Housemaid')).toBeInTheDocument();
  });
});
