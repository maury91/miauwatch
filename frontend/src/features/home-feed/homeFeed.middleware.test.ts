import { listsApi } from '@features/media/api/lists.api';
import { configureStore } from '@reduxjs/toolkit';
import { authSlice, clearAuth } from '@store/slices/auth';
import { homeNavigationActions, homeNavigationSlice } from '@store/slices/homeNavigation';
import type { RootState } from '@store/store';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  homeFeedMiddleware,
  RELEASE_AFTER_MS,
  REQUESTS_PER_SECOND,
  RETRY_MS,
  wantedListPages,
} from './homeFeed.middleware';
import { homeFeedActions, homeFeedSlice } from './homeFeed.slice';
import { listPageArgs, selectEmptyListSlugs, selectListPage } from './listPages';

const requests = vi.hoisted(() => [] as Array<{ slug: string; page: number; priority: string }>);
/** The errors a list answers with, in turn, before it answers. */
const failing = vi.hoisted(() => ({ statuses: {} as Record<string, number[]> }));
/** Answers held until the test gives them, in the order asked, for the lists named here. */
const held = vi.hoisted(() => ({ slugs: new Set<string>(), release: [] as Array<() => void> }));
const totals = vi.hoisted(() => ({ value: {} as Record<string, number> }));

vi.mock('@shared/api/backend-client', () => ({
  backendClient: {
    api: {
      list: {
        ':slug': {
          $get: ({
            param,
            query,
          }: {
            param: { slug: string };
            query: { page: string; priority: string };
          }) => {
            requests.push({ slug: param.slug, page: Number(query.page), priority: query.priority });
            return { slug: param.slug, page: Number(query.page), total: totals.value[param.slug] };
          },
        },
      },
    },
  },
}));
vi.mock('@shared/api/authenticated-request', () => ({
  authenticatedRequest: async ({ requestFn }: { requestFn: () => { slug: string } }) => {
    const data = requestFn();
    const status = failing.statuses[data.slug]?.shift();
    if (held.slugs.has(data.slug)) await new Promise<void>(resolve => held.release.push(resolve));
    return status ? { error: { status, data: 'failed' } } : { data };
  },
}));

const setupTest = (listTotals: Record<string, number> = {}) => {
  requests.length = 0;
  totals.value = listTotals;
  failing.statuses = {};
  held.slugs.clear();
  held.release.length = 0;
  const store = configureStore({
    reducer: {
      [authSlice.name]: authSlice.reducer,
      [homeNavigationSlice.name]: homeNavigationSlice.reducer,
      [homeFeedSlice.name]: homeFeedSlice.reducer,
      [listsApi.reducerPath]: listsApi.reducer,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().concat(listsApi.middleware, homeFeedMiddleware),
  });
  const state = () => store.getState() as unknown as RootState;
  const settle = () => vi.waitFor(() => expect(pendingQueries(state())).toBe(0));
  return { store, state, settle };
};

const pendingQueries = (state: RootState) =>
  Object.values(state.listsApi.queries).filter(entry => entry?.status === 'pending').length;

const subscribedPages = (state: RootState) =>
  Object.values(state.listsApi.queries)
    .filter(entry => entry && entry.status !== 'uninitialized')
    .map(entry => {
      const args = entry!.originalArgs as { category: string; page: number };
      return `${args.category}|${args.page}`;
    })
    .sort();

describe('homeFeedMiddleware', () => {
  afterEach(() => vi.useRealTimers());

  it('loads the selected page of each wanted row, with its intent', async () => {
    const { store, settle } = setupTest({ popular: 10, trending: 10 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'prefetch' }));
    await settle();

    expect(requests).toEqual([
      { slug: 'popular', page: 0, priority: 'visible' },
      { slug: 'trending', page: 0, priority: 'prefetch' },
    ]);
  });

  it('adds the neighbouring pages once the list size is known', async () => {
    const { store, state, settle } = setupTest({ popular: 70 });
    store.dispatch(homeNavigationActions.setCategorySelection({ slug: 'popular', index: 25 }));
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await settle();

    expect(subscribedPages(state())).toEqual(['popular|0', 'popular|1', 'popular|2']);
  });

  it('loads only the page they show for rows ahead of navigation', async () => {
    const { store, state, settle } = setupTest({ popular: 70, trending: 70 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'prefetch', trending: 'prefetch' }));
    await settle();
    expect(requests).toEqual([
      { slug: 'popular', page: 0, priority: 'prefetch' },
      { slug: 'trending', page: 0, priority: 'prefetch' },
    ]);
    // Focus gets there
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'prefetch' }));
    await settle();
    expect(subscribedPages(state())).toEqual(['popular|0', 'popular|1', 'trending|0']);
  });

  it('does not ask for pages past the end of the list', async () => {
    const { store, state, settle } = setupTest({ popular: 15 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await settle();

    expect(subscribedPages(state())).toEqual(['popular|0']);
  });

  it('follows the selection to the next page', async () => {
    const { store, settle } = setupTest({ popular: 100 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await settle();
    store.dispatch(homeNavigationActions.setCategorySelection({ slug: 'popular', index: 45 }));
    await settle();

    expect(requests.map(request => request.page).sort()).toEqual([0, 1, 2, 3]);
  });

  it('releases the pages of rows it no longer wants', async () => {
    const { store, state, settle } = setupTest({ popular: 10, trending: 10 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'visible' }));
    await settle();
    vi.useFakeTimers();

    store.dispatch(homeFeedActions.rowsWanted({ trending: 'visible' }));
    // Released after a while; the cache drops a page once it has had no subscriber for a minute.
    await vi.advanceTimersByTimeAsync(RELEASE_AFTER_MS + 61_000);

    expect(subscribedPages(state())).toEqual(['trending|0']);
  });

  it('keeps a page wanted again before its release', async () => {
    const { store, state, settle } = setupTest({ popular: 10, trending: 10 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'visible' }));
    await settle();
    vi.useFakeTimers();

    store.dispatch(homeFeedActions.rowsWanted({ trending: 'visible' }));
    await vi.advanceTimersByTimeAsync(RELEASE_AFTER_MS / 2);
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'visible' }));
    await vi.advanceTimersByTimeAsync(RELEASE_AFTER_MS + 61_000);

    expect(subscribedPages(state())).toEqual(['popular|0', 'trending|0']);
    expect(requests.filter(request => request.slug === 'popular')).toHaveLength(1);
  });

  it('starts no more requests in a second than the backend takes, in the order of the rows', async () => {
    vi.useFakeTimers();
    const slugs = Array.from({ length: 2 * REQUESTS_PER_SECOND + 4 }, (_, index) => `list${index}`);
    const { store, state } = setupTest(Object.fromEntries(slugs.map(slug => [slug, 10])));
    store.dispatch(
      homeFeedActions.rowsWanted(Object.fromEntries(slugs.map(slug => [slug, 'prefetch' as const])))
    );
    await vi.advanceTimersByTimeAsync(900);
    expect(requests.map(request => request.slug)).toEqual(slugs.slice(0, REQUESTS_PER_SECOND));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(2 * REQUESTS_PER_SECOND);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests.map(request => request.slug)).toEqual(slugs);
    expect(slugs.every(slug => selectListPage(state(), slug, 0).data)).toBe(true);
  });

  it('loads rows with nothing to show before the next pages of others', async () => {
    const { store, state, settle } = setupTest({ popular: 70, trending: 10 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await settle();
    store.dispatch(homeNavigationActions.setCategorySelection({ slug: 'popular', index: 25 }));
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'prefetch' }));

    expect([...wantedListPages(state()).keys()].slice(0, 2)).toEqual(['popular|1', 'trending|0']);
  });

  it('asks again for a page the backend refused, waiting longer each time', async () => {
    vi.useFakeTimers();
    const { store, state } = setupTest({ popular: 10 });
    failing.statuses.popular = [429, 503];
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(requests).toHaveLength(1);
    // Refused for now: the row waits for its titles rather than showing an error
    expect(selectListPage(state(), 'popular', 0)).toMatchObject({ isError: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2 * RETRY_MS - 1);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(3);
    expect(selectListPage(state(), 'popular', 0)).toMatchObject({
      data: { total: 10 },
      isError: false,
    });
    // Answered: nothing more to ask, and the page keeps its one subscription
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toHaveLength(3);
    expect(subscribedPages(state())).toEqual(['popular|0']);
  });

  it('asks again soon for pages that failed once another is answered', async () => {
    vi.useFakeTimers();
    const { store } = setupTest({ popular: 10, trending: 10 });
    // The network drops out for longer and longer waits, then it is back
    failing.statuses.popular = [500, 500, 500, 500];
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await vi.advanceTimersByTimeAsync((1 + 2 + 4) * RETRY_MS);
    expect(requests).toHaveLength(4);
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', trending: 'prefetch' }));
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(requests.map(request => request.slug).slice(4)).toEqual(['trending', 'popular']);
  });

  it('loads the wanted pages again once the cache is emptied', async () => {
    vi.useFakeTimers();
    const { store, state } = setupTest({ popular: 10, trending: 10, failing: 10 });
    failing.statuses.failing = [429];
    const wanted = { popular: 'visible', failing: 'visible' } as const;
    store.dispatch(homeFeedActions.rowsWanted({ ...wanted, trending: 'prefetch' }));
    await vi.advanceTimersByTimeAsync(0);
    // One page waits for its release and another for its retry
    store.dispatch(homeFeedActions.rowsWanted(wanted));
    requests.length = 0;

    store.dispatch(listsApi.util.resetApiState());
    store.dispatch(homeFeedActions.rowsWanted(wanted));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests.map(request => request.slug)).toEqual(['popular', 'failing']);
    expect(selectListPage(state(), 'popular', 0).data).toMatchObject({ total: 10 });

    // The timers from before it do nothing, and the new subscriptions keep the pages
    await vi.advanceTimersByTimeAsync(RELEASE_AFTER_MS + 61_000);
    expect(requests).toHaveLength(2);
    expect(subscribedPages(state())).toEqual(['failing|0', 'popular|0']);
  });

  it('asks again for a page that failed although an answer from before the reset arrives', async () => {
    vi.useFakeTimers();
    const { store, state } = setupTest({ popular: 10 });
    held.slugs.add('popular');
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await vi.advanceTimersByTimeAsync(0);
    store.dispatch(listsApi.util.resetApiState());
    failing.statuses.popular = [503];
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(2);
    held.slugs.clear();
    const [before, after] = held.release;
    after!();
    await vi.advanceTimersByTimeAsync(0);
    before!();
    await vi.advanceTimersByTimeAsync(0);
    expect(selectListPage(state(), 'popular', 0).data).toBeUndefined();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(requests).toHaveLength(3);
    expect(selectListPage(state(), 'popular', 0).data).toMatchObject({ total: 10 });
  });

  it('leaves a retry alone when an answer from two resets ago arrives', async () => {
    vi.useFakeTimers();
    const { store, state } = setupTest({ popular: 10 });
    held.slugs.add('popular');
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await vi.advanceTimersByTimeAsync(0);
    store.dispatch(listsApi.util.resetApiState());
    await vi.advanceTimersByTimeAsync(0);
    store.dispatch(listsApi.util.resetApiState());
    failing.statuses.popular = [503];
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(3);
    held.slugs.clear();
    const [, second, third] = held.release;
    third!();
    await vi.advanceTimersByTimeAsync(0);
    second!();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(requests).toHaveLength(4);
    expect(selectListPage(state(), 'popular', 0).data).toMatchObject({ total: 10 });
  });

  it('loads the rows of the next profile, named after the cache is emptied', async () => {
    const { store, state, settle } = setupTest({ popular: 10 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await settle();
    store.dispatch(clearAuth());
    store.dispatch(listsApi.util.resetApiState());
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible' }));
    await settle();

    expect(requests).toHaveLength(2);
    expect(selectListPage(state(), 'popular', 0).data).toMatchObject({ total: 10 });
  });

  it('asks for a refused page no more once its row is left, nor for one that is not there', async () => {
    vi.useFakeTimers();
    const { store } = setupTest({ popular: 10, gone: 10 });
    failing.statuses = { popular: [429], gone: [404] };
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', gone: 'visible' }));
    await vi.advanceTimersByTimeAsync(RETRY_MS / 2);
    store.dispatch(homeFeedActions.rowsWanted({ gone: 'visible' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(2);
  });
});

describe('wantedListPages', () => {
  it('wants nothing until Home names its rows', () => {
    const { state } = setupTest();
    expect(wantedListPages(state()).size).toBe(0);
  });
});

describe('list page selectors', () => {
  it('reads a loaded page and the lists that loaded empty', async () => {
    const { store, state, settle } = setupTest({ popular: 3, watchlist: 0 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', watchlist: 'prefetch' }));
    await settle();

    expect(selectListPage(state(), 'popular', 0)).toMatchObject({
      data: { total: 3 },
      isLoading: false,
      isError: false,
    });
    expect(selectListPage(state(), 'popular', 1).data).toBeUndefined();
    expect([...selectEmptyListSlugs(state())]).toEqual(['watchlist']);
  });

  it('keys pages without their priority', () => {
    expect(listPageArgs('popular', 2, 'prefetch')).toEqual({
      category: 'popular',
      page: 2,
      limit: 20,
      priority: 'prefetch',
    });
  });
});

describe('selectEmptyListSlugs', () => {
  it('keeps the same set while the empty lists stay the same', async () => {
    const { store, state, settle } = setupTest({ popular: 3, watchlist: 0, trending: 5 });
    store.dispatch(homeFeedActions.rowsWanted({ popular: 'visible', watchlist: 'prefetch' }));
    await settle();
    const before = selectEmptyListSlugs(state());

    store.dispatch(
      homeFeedActions.rowsWanted({
        popular: 'visible',
        watchlist: 'prefetch',
        trending: 'prefetch',
      })
    );
    await settle();

    expect(selectEmptyListSlugs(state())).toBe(before);
  });
});
