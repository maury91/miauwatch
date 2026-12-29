import { builtForTizen } from '@shared/config/constants';
import { useSyncExternalStore } from 'react';

export type AppRoute =
  | { type: 'home' }
  | { type: 'search' }
  | { type: 'movieDetails'; mediaId: number }
  | { type: 'showDetails'; mediaId: number }
  | { type: 'moviePlayer'; mediaId: number }
  | { type: 'episodePlayer'; showMediaId: number; seasonNumber: number; episodeNumber: number }
  | { type: 'configuration' }
  | { type: 'storage' }
  | { type: 'diagnostics' }
  | { type: 'sources' }
  | { type: 'manageProfiles' }
  | { type: 'profiles' }
  | { type: 'newProfile' }
  | { type: 'signInProfile' }
  | { type: 'editProfile'; userId: string }
  | { type: 'myProfile' }
  | { type: 'myStorage' }
  | { type: 'qrApproval'; approvalToken: string }
  /** Opened with a link from an administrator; the token is null when the link lost it. */
  | { type: 'invitation'; token: string | null }
  | { type: 'passwordReset'; token: string | null }
  | { type: 'notFound'; pathname: string };

const HOME: AppRoute = Object.freeze({ type: 'home' });
const HISTORY_KEY = '__miauwatchRoute';

function positiveId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function parseRoute(pathname: string): AppRoute {
  const path = pathname.split('?')[0]?.replace(/\/+$/, '') || '/';
  if (path === '/') return HOME;
  if (path === '/search') return { type: 'search' };
  // The settings page became a panel on Home's rail
  if (path === '/settings') return HOME;
  if (path === '/settings/configuration') return { type: 'configuration' };
  if (path === '/settings/storage') return { type: 'storage' };
  if (path === '/settings/diagnostics') return { type: 'diagnostics' };
  if (path === '/settings/sources') return { type: 'sources' };
  if (path === '/settings/profiles') return { type: 'manageProfiles' };
  if (path === '/invite') return { type: 'invitation', token: null };
  if (path === '/reset-password') return { type: 'passwordReset', token: null };
  if (path === '/profiles') return { type: 'profiles' };
  if (path === '/profiles/new') return { type: 'newProfile' };
  if (path === '/profiles/sign-in') return { type: 'signInProfile' };
  // Its address before it grew into My profile still opens it
  if (path === '/profile' || path === '/profile/preferences') return { type: 'myProfile' };
  if (path === '/profile/storage') return { type: 'myStorage' };
  const editProfile = path.match(/^\/profiles\/([0-9a-f-]{36})\/edit$/i);
  if (editProfile?.[1]) return { type: 'editProfile', userId: editProfile[1].toLowerCase() };
  const qr = path.match(/^\/auth\/qr\/([^/]+)$/);
  if (qr?.[1]) {
    try {
      const approvalToken = decodeURIComponent(qr[1]);
      if (approvalToken && !approvalToken.includes('/'))
        return { type: 'qrApproval', approvalToken };
    } catch {
      // Treat malformed escaped paths as unknown.
    }
  }
  const moviePlayer = path.match(/^\/movies\/([^/]+)\/watch$/);
  if (moviePlayer) {
    const mediaId = positiveId(moviePlayer[1]);
    if (mediaId) return { type: 'moviePlayer', mediaId };
  }
  const episode = path.match(/^\/shows\/([^/]+)\/seasons\/(\d+)\/episodes\/(\d+)\/watch$/);
  if (episode) {
    const showMediaId = positiveId(episode[1]);
    const seasonNumber = Number(episode[2]);
    const episodeNumber = positiveId(episode[3]);
    if (showMediaId && Number.isSafeInteger(seasonNumber) && episodeNumber) {
      return { type: 'episodePlayer', showMediaId, seasonNumber, episodeNumber };
    }
  }
  const detail = path.match(/^\/(movies|shows)\/([^/]+)$/);
  if (detail) {
    const mediaId = positiveId(detail[2]);
    if (mediaId)
      return detail[1] === 'movies'
        ? { type: 'movieDetails', mediaId }
        : { type: 'showDetails', mediaId };
  }
  return { type: 'notFound', pathname: path };
}

export function routePath(route: AppRoute): string {
  switch (route.type) {
    case 'home':
      return '/';
    case 'search':
      return '/search';
    case 'movieDetails':
      return `/movies/${route.mediaId}`;
    case 'showDetails':
      return `/shows/${route.mediaId}`;
    case 'moviePlayer':
      return `/movies/${route.mediaId}/watch`;
    case 'episodePlayer':
      return `/shows/${route.showMediaId}/seasons/${route.seasonNumber}/episodes/${route.episodeNumber}/watch`;
    case 'configuration':
      return '/settings/configuration';
    case 'storage':
      return '/settings/storage';
    case 'diagnostics':
      return '/settings/diagnostics';
    case 'sources':
      return '/settings/sources';
    case 'manageProfiles':
      return '/settings/profiles';
    case 'profiles':
      return '/profiles';
    case 'newProfile':
      return '/profiles/new';
    case 'signInProfile':
      return '/profiles/sign-in';
    case 'editProfile':
      return `/profiles/${route.userId}/edit`;
    case 'myProfile':
      return '/profile';
    case 'myStorage':
      return '/profile/storage';
    case 'qrApproval':
      return `/auth/qr/${encodeURIComponent(route.approvalToken)}`;
    case 'invitation':
      return '/invite';
    case 'passwordReset':
      return '/reset-password';
    case 'notFound':
      return route.pathname;
  }
}

function routeKey(route: AppRoute): string {
  return routePath(route);
}

function browserPath(): string {
  if (typeof window === 'undefined') return '/';
  return builtForTizen
    ? window.location.hash.replace(/^#/, '') || '/'
    : `${window.location.pathname}${window.location.search}`;
}

/** What a link's address carries after its `#`, on the pages that take one. */
function addressToken(): string | null {
  if (builtForTizen) return null;
  const { type } = parseRoute(browserPath());
  if (type !== 'invitation' && type !== 'passwordReset') return null;
  return window.location.hash.slice(1) || null;
}

/**
 * The route the address shows. A link's token follows the `#`, which browsers don't send to any
 * server; it is taken out of the address bar here, and kept with the history entry so that
 * reloading the page still works.
 */
function browserRoute(): AppRoute {
  const route = parseRoute(browserPath());
  if (route.type !== 'invitation' && route.type !== 'passwordReset') return route;
  const token = addressToken();
  if (token) {
    window.history.replaceState({ [HISTORY_KEY]: { linkToken: token } }, '', routePath(route));
    return { ...route, token };
  }
  const kept = (window.history.state?.[HISTORY_KEY] as { linkToken?: unknown } | undefined)
    ?.linkToken;
  return { ...route, token: typeof kept === 'string' ? kept : null };
}

let snapshot: AppRoute = typeof window === 'undefined' ? HOME : browserRoute();
const subscribers = new Set<() => void>();
let listening = false;
let lastBrowserPath = browserPath();

function refreshFromBrowser(): void {
  const samePath = browserPath() === lastBrowserPath;
  // The page of a link stays at one path, whichever link opened it
  if (samePath && !('token' in snapshot)) return;
  const route = browserRoute();
  if (samePath && 'token' in route && 'token' in snapshot && route.token === snapshot.token) return;
  snapshot = route;
  lastBrowserPath = browserPath();
  subscribers.forEach(listener => listener());
}

function startListening(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('popstate', refreshFromBrowser);
  if (builtForTizen) window.addEventListener('hashchange', refreshFromBrowser);
}

export function subscribeRoute(listener: () => void): () => void {
  subscribers.add(listener);
  startListening();
  refreshFromBrowser();
  return () => subscribers.delete(listener);
}

export function getRouteSnapshot(): AppRoute {
  return snapshot;
}

export function getServerRouteSnapshot(): AppRoute {
  return HOME;
}

export function useRoute(): AppRoute {
  return useSyncExternalStore(subscribeRoute, getRouteSnapshot, getServerRouteSnapshot);
}

/**
 * Go to a route, recording the one it was opened from: `parent`, or the current route by default.
 * `null` records none, when nothing in the app comes before it.
 */
export function navigate(
  route: AppRoute,
  options: { replace?: boolean; parent?: AppRoute | null } = {}
): void {
  if (typeof window === 'undefined') return;
  const path = routePath(route);
  const previous = snapshot;
  const url = builtForTizen ? `#${path}` : path;
  const parent = options.parent === undefined ? previous : options.parent;
  const state = { [HISTORY_KEY]: { parent: parent ? routeKey(parent) : undefined } };
  if (options.replace) window.history.replaceState(state, '', url);
  else window.history.pushState(state, '', url);
  const browserLocation = browserPath();
  if (browserLocation !== lastBrowserPath || routeKey(snapshot) !== routeKey(route)) {
    lastBrowserPath = browserLocation;
    snapshot = route;
    subscribers.forEach(listener => listener());
  }
}

/** The route this history entry was opened from, when the app recorded one. */
export function getRouteParent(): AppRoute | null {
  if (typeof window === 'undefined') return null;
  const parent = (window.history.state?.[HISTORY_KEY] as { parent?: unknown } | undefined)?.parent;
  return typeof parent === 'string' ? parseRoute(parent) : null;
}

export function navigateBack(expectedParent: AppRoute, fallbackParent = expectedParent): void {
  if (typeof window === 'undefined') return;
  const historyRoute = window.history.state?.[HISTORY_KEY] as { parent?: string } | undefined;
  if (window.history.length > 1 && historyRoute?.parent === routeKey(expectedParent)) {
    window.history.back();
    return;
  }
  navigate(fallbackParent, { replace: true });
}
