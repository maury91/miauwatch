import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getRouteParent,
  getRouteSnapshot,
  navigate,
  navigateBack,
  parseRoute,
  routePath,
  subscribeRoute,
} from './router';

describe('application routes', () => {
  afterEach(() => {
    navigate({ type: 'home' }, { replace: true });
    vi.restoreAllMocks();
  });

  it.each([
    [{ type: 'home' }, '/'],
    [{ type: 'search' }, '/search'],
    [{ type: 'movieDetails', mediaId: 123 }, '/movies/123'],
    [{ type: 'showDetails', mediaId: 456 }, '/shows/456'],
    [{ type: 'moviePlayer', mediaId: 123 }, '/movies/123/watch'],
    [
      { type: 'episodePlayer', showMediaId: 456, seasonNumber: 0, episodeNumber: 2 },
      '/shows/456/seasons/0/episodes/2/watch',
    ],
    [{ type: 'configuration' }, '/settings/configuration'],
    [{ type: 'storage' }, '/settings/storage'],
    [{ type: 'diagnostics' }, '/settings/diagnostics'],
    [{ type: 'sources' }, '/settings/sources'],
    [{ type: 'manageProfiles' }, '/settings/profiles'],
    [{ type: 'myProfile' }, '/profile'],
    [{ type: 'myStorage' }, '/profile/storage'],
    [{ type: 'qrApproval', approvalToken: 'approval token' }, '/auth/qr/approval%20token'],
    [{ type: 'invitation', token: null }, '/invite'],
    [{ type: 'passwordReset', token: null }, '/reset-password'],
    [{ type: 'profiles' }, '/profiles'],
    [{ type: 'newProfile' }, '/profiles/new'],
    [{ type: 'signInProfile' }, '/profiles/sign-in'],
    [
      { type: 'editProfile', userId: '7f1c1a8e-6f3b-4c55-9a41-2b7c6c3f9d10' },
      '/profiles/7f1c1a8e-6f3b-4c55-9a41-2b7c6c3f9d10/edit',
    ],
  ] as const)('builds and parses %s', (route, path) => {
    expect(routePath(route)).toBe(path);
    expect(parseRoute(path)).toEqual(route);
  });

  it.each([
    '/movies/0',
    '/movies/1.2',
    '/shows/2/seasons/-1/episodes/1/watch',
    '/unknown',
    '/profiles/not-a-user/edit',
  ])('rejects malformed or unknown path %s', path => {
    expect(parseRoute(path).type).toBe('notFound');
  });

  it('sends the old settings page to Home, where Settings is a panel on the rail', () => {
    expect(parseRoute('/settings')).toEqual({ type: 'home' });
  });

  it('keeps the address My profile had as Preferences', () => {
    expect(parseRoute('/profile/preferences')).toEqual({ type: 'myProfile' });
  });

  it('remembers that details were opened from search', () => {
    navigate({ type: 'search' });
    navigate({ type: 'movieDetails', mediaId: 7 }, { parent: { type: 'search' } });
    expect(getRouteParent()).toEqual({ type: 'search' });
  });

  it('uses browser history for player Back and falls back to details on direct entry', async () => {
    const unsubscribe = subscribeRoute(vi.fn());
    navigate({ type: 'movieDetails', mediaId: 123 }, { replace: true });
    navigate(
      { type: 'moviePlayer', mediaId: 123 },
      { parent: { type: 'movieDetails', mediaId: 123 } }
    );
    navigateBack({ type: 'movieDetails', mediaId: 123 });
    await vi.waitFor(() =>
      expect(getRouteSnapshot()).toEqual({ type: 'movieDetails', mediaId: 123 })
    );

    navigate({ type: 'moviePlayer', mediaId: 123 }, { replace: true });
    window.history.replaceState(null, '', '/movies/123/watch');
    navigateBack({ type: 'movieDetails', mediaId: 123 });
    expect(getRouteSnapshot()).toEqual({ type: 'movieDetails', mediaId: 123 });
    unsubscribe();
  });

  it("takes a link's token out of the address, and keeps it for a reload", async () => {
    window.history.replaceState(null, '', '/invite#first-token');
    vi.resetModules();
    const opened = await import('./router');
    expect(opened.getRouteSnapshot()).toEqual({ type: 'invitation', token: 'first-token' });
    expect(window.location.href).toMatch(/\/invite$/);

    vi.resetModules();
    const reloaded = await import('./router');
    expect(reloaded.getRouteSnapshot()).toEqual({ type: 'invitation', token: 'first-token' });

    // Another link pasted over it
    const unsubscribe = reloaded.subscribeRoute(vi.fn());
    window.history.replaceState(null, '', '/invite#second-token');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(reloaded.getRouteSnapshot()).toEqual({ type: 'invitation', token: 'second-token' });
    expect(window.location.hash).toBe('');
    unsubscribe();
  });
});
