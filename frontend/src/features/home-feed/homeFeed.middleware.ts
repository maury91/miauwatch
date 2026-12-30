import { ROW_PAGE_SIZE } from '@features/home-feed/row-pages';
import { listsApi } from '@features/media/api/lists.api';
import type { Middleware, ThunkDispatch, UnknownAction } from '@reduxjs/toolkit';
import type { RootState } from '@store/store';

import { type ListPageArgs, listPageArgs, selectListPage } from './listPages';

type Subscription = { unsubscribe: () => void };

/**
 * How long a page no row wants any more keeps its subscription (ms): focus going back up or down
 * wants it again, and every release and new subscription is an action through the whole store.
 * The cache keeps the page for a minute after that.
 */
export const RELEASE_AFTER_MS = 10_000;

/**
 * How many list requests start within a second at most. The backend takes 30 a second from an
 * address and refuses the rest (429): half of that, so two devices at home can browse at once.
 */
export const REQUESTS_PER_SECOND = 15;
const SECOND = 1_000;
/** A page that failed is asked for again after this long, doubling per failure (ms). */
export const RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

const pageKey = (category: string, page: number) => `${category}|${page}`;

/** Failures worth asking again for: refused for now, or the server or the network failing. */
const canRetry = (status: unknown) =>
  typeof status === 'number' && (status === 429 || status >= 500);

/**
 * The list pages each wanted row needs, by `category|page`: the page with the row's selection,
 * and, for a `visible` row, the pages on either side once the list's size is known. Both
 * neighbours, not only the one the selection is heading to: a TV row moves its selection ahead of
 * the one it reports. The other rows go without: loading them would hold up the rows focus is
 * heading to, for titles most of them never show.
 */
export function wantedListPages(state: RootState): Map<string, ListPageArgs> {
  const selected = new Map<string, ListPageArgs>();
  const neighbours = new Map<string, ListPageArgs>();
  for (const [category, intent] of Object.entries(state.homeFeed.wanted)) {
    const selection = state.homeNavigation.selectedByCategory[category] ?? 0;
    const page = Math.floor(Math.max(0, selection) / ROW_PAGE_SIZE);
    selected.set(pageKey(category, page), listPageArgs(category, page, intent));
    if (intent !== 'visible') continue;
    const total = selectListPage(state, category, page).data?.total;
    if (total === undefined) continue;
    for (const candidate of [page - 1, page + 1]) {
      if (candidate < 0 || candidate * ROW_PAGE_SIZE >= total) continue;
      neighbours.set(pageKey(category, candidate), listPageArgs(category, candidate, intent));
    }
  }
  // A row with nothing to show goes before the next page of one that has its titles
  return new Map([...selected, ...neighbours]);
}

/**
 * Loads Home's list pages outside React. Home says which rows it wants (homeFeedActions.rowsWanted)
 * and each row's selection is in homeNavigation; this keeps one cache subscription per page they
 * need and drops the rest once they have gone unwanted for RELEASE_AFTER_MS, so rows only read
 * pages (useListPage) and never fetch them. Requests go out within the backend's limit, in the
 * order Home names its rows, and a page that failed is asked for again while it's wanted.
 */
export const homeFeedMiddleware: Middleware = store => {
  const subscriptions = new Map<string, Subscription>();
  // Unwanted pages' pending releases
  const releases = new Map<string, ReturnType<typeof setTimeout>>();
  // Pages that failed: how many times in a row, and when to ask again
  const failures = new Map<string, { count: number; retryAt: number; refused: boolean }>();
  // The running request of each page: a reset may not cancel one that started right after another
  // reset, and its answer says nothing about the page's request since
  const running = new Map<string, string>();
  /** When the requests of the last second started. */
  let started: number[] = [];
  let nextTurn: ReturnType<typeof setTimeout> | undefined;
  const dispatch = store.dispatch as ThunkDispatch<RootState, unknown, UnknownAction>;

  const request = (key: string, args: ListPageArgs) => {
    started.push(Date.now());
    const failure = failures.get(key);
    if (failure) failure.retryAt = Infinity;
    // A page asked for before keeps its subscription
    if (subscriptions.has(key))
      void dispatch(
        listsApi.endpoints.getList.initiate(args, { subscribe: false, forceRefetch: true })
      );
    else subscriptions.set(key, dispatch(listsApi.endpoints.getList.initiate(args)));
  };

  const reconcile = () => {
    clearTimeout(nextTurn);
    const wanted = wantedListPages(store.getState() as RootState);
    for (const [key, subscription] of subscriptions) {
      if (wanted.has(key) || releases.has(key)) continue;
      releases.set(
        key,
        setTimeout(() => {
          releases.delete(key);
          failures.delete(key);
          subscription.unsubscribe();
          subscriptions.delete(key);
        }, RELEASE_AFTER_MS)
      );
    }
    const missing: Array<[string, ListPageArgs]> = [];
    const now = Date.now();
    let nextAt = Infinity;
    for (const [key, args] of wanted) {
      const release = releases.get(key);
      if (release !== undefined) {
        clearTimeout(release);
        releases.delete(key);
      }
      const retryAt = failures.get(key)?.retryAt ?? (subscriptions.has(key) ? Infinity : 0);
      if (retryAt <= now) missing.push([key, args]);
      else nextAt = Math.min(nextAt, retryAt);
    }
    started = started.filter(at => now - at < SECOND);
    const turns = Math.max(0, REQUESTS_PER_SECOND - started.length);
    if (missing.length > turns) nextAt = Math.min(nextAt, (started[0] ?? now) + SECOND);
    if (nextAt !== Infinity) nextTurn = setTimeout(reconcile, Math.max(0, nextAt - now));
    for (const [key, args] of missing.slice(0, turns)) request(key, args);
  };

  const failed = (key: string, status: unknown) => {
    if (!canRetry(status)) return;
    const count = (failures.get(key)?.count ?? 0) + 1;
    const wait = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (count - 1));
    failures.set(key, { count, retryAt: Date.now() + wait, refused: status === 429 });
  };
  // The server or the network works again: no need to wait as long as while it didn't
  const answers = () => {
    for (const failure of failures.values())
      if (failure.retryAt !== Infinity && !failure.refused)
        failure.retryAt = Math.min(failure.retryAt, Date.now() + RETRY_MS);
  };

  /**
   * The cache was emptied (another profile signed in): the subscriptions went with it, so the
   * pages wanted now load again: just after, as the reset still cancels every running request.
   * The last second's requests still count towards the limit.
   */
  const reset = () => {
    for (const release of releases.values()) clearTimeout(release);
    releases.clear();
    subscriptions.clear();
    failures.clear();
    running.clear();
    clearTimeout(nextTurn);
    nextTurn = setTimeout(reconcile, 0);
  };

  return next => action => {
    const before = store.getState() as RootState;
    const result = next(action);
    const after = store.getState() as RootState;
    if (listsApi.util.resetApiState.match(action)) {
      reset();
      return result;
    }
    const { matchPending, matchFulfilled, matchRejected } = listsApi.endpoints.getList;
    if (matchPending(action)) {
      const { category, page } = action.meta.arg.originalArgs;
      running.set(pageKey(category, page), action.meta.requestId);
    }
    const answered = matchFulfilled(action);
    const refused = matchRejected(action);
    if (answered || refused) {
      const { category, page } = action.meta.arg.originalArgs;
      const key = pageKey(category, page);
      if (running.get(key) !== action.meta.requestId) return result;
      running.delete(key);
      if (answered) {
        failures.delete(key);
        answers();
      } else failed(key, (action.payload as { status?: unknown } | undefined)?.status);
    }
    if (
      after.homeFeed !== before.homeFeed ||
      after.homeNavigation.selectedByCategory !== before.homeNavigation.selectedByCategory ||
      answered ||
      refused
    )
      reconcile();
    return result;
  };
};
