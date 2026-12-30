import type { NotificationItem } from '@features/notifications/api/notifications.api';
import { describe, expect, it } from 'vitest';

import { isStorageNotification, notificationCopy, notificationPlayable } from './notification-copy';

const item = (overrides: Partial<NotificationItem>): NotificationItem => ({
  id: 1,
  type: 'source_available',
  mediaType: 'movie',
  mediaId: 42,
  title: 'Example Film',
  message: 'stored message',
  seasonNumber: null,
  episodeNumber: null,
  quality: null,
  sourceType: null,
  previousSourceType: null,
  poster: null,
  createdAt: '2026-10-29T00:00:00.000Z',
  readAt: null,
  ...overrides,
});

describe('notificationCopy', () => {
  it('announces a new episode with its quality', () => {
    expect(
      notificationCopy(
        item({
          type: 'tv_episode_available',
          mediaType: 'tv',
          seasonNumber: 1,
          episodeNumber: 6,
          quality: 'FHD',
          sourceType: 'WEB',
        })
      )
    ).toEqual({
      heading: 'New episode available',
      title: 'Example Film',
      text: 'S1 E6 is now available to watch in',
      qualityLabel: '1080p',
      release: 'WEB',
    });
  });

  it('announces a just-added movie without a known quality', () => {
    expect(notificationCopy(item({}))).toEqual({
      heading: 'Just added',
      title: 'Example Film',
      text: 'Now available.',
      qualityLabel: null,
      release: null,
    });
  });

  it('describes a quality upgrade with the previous release type', () => {
    expect(
      notificationCopy(
        item({
          type: 'movie_quality_upgrade',
          quality: '4K',
          sourceType: 'BLURAY',
          previousSourceType: 'CAM',
        })
      )
    ).toMatchObject({ text: 'Now available in', qualityLabel: '4K', release: 'Blu-ray (was CAM)' });
  });

  it('keeps the stored message for upgrades recorded without quality', () => {
    expect(notificationCopy(item({ type: 'movie_quality_upgrade' })).text).toBe('stored message');
  });

  it('says which saved titles are ready', () => {
    const ready = (changes: Partial<NotificationItem>) =>
      notificationCopy(item({ type: 'library_ready', ...changes })).text;
    expect(ready({})).toBe('Ready to watch.');
    expect(ready({ mediaType: 'tv', seasonNumber: 1, episodeNumber: 3 })).toBe(
      'S1 E3 is ready to watch.'
    );
    const titles = [{ title: 'Example Film', seasonNumber: 1, episodes: 8 }];
    expect(ready({ mediaType: 'tv', seasonNumber: 1, titles })).toBe(
      '8 episodes of season 1 are ready to watch.'
    );
  });

  it('names what was removed after watching, up to a few', () => {
    const cleaned = (titles: NotificationItem['titles']) =>
      notificationCopy(item({ type: 'library_cleaned', mediaType: null, mediaId: null, titles }))
        .text;
    const movie = { title: 'Keeper', seasonNumber: null, episodes: null };
    expect(cleaned([movie, { title: 'By Any Means', seasonNumber: 2, episodes: 6 }])).toBe(
      'No longer in your storage: Keeper, By Any Means S2 (6 episodes).'
    );
    expect(cleaned(Array.from({ length: 7 }, () => movie))).toMatch(/Keeper and 2 more\.$/);
  });

  it('says what happened to the storage, naming the title only when there is one', () => {
    expect(
      notificationCopy(item({ type: 'storage_almost_full', mediaType: null, mediaId: null }))
    ).toMatchObject({ heading: 'Storage almost full', title: null });
    expect(
      notificationCopy(
        item({ type: 'storage_request', mediaType: null, mediaId: null, title: 'Alex' })
      )
    ).toMatchObject({ title: null, text: 'Alex asks for more storage.' });
    expect(
      notificationCopy(
        item({ type: 'library_removed', mediaType: 'tv', seasonNumber: 1, episodeNumber: 6 })
      )
    ).toMatchObject({ heading: 'Removed from your storage', title: 'Example Film S1 E6' });
    const trakt = item({ type: 'trakt_reconnect', mediaType: null, mediaId: null });
    expect(notificationCopy(trakt)).toMatchObject({
      heading: 'Trakt is disconnected',
      title: null,
    });
    expect(isStorageNotification(trakt)).toBe(false);
  });
});

describe('notificationPlayable', () => {
  it('plays the movie or the named episode', () => {
    expect(notificationPlayable(item({}))).toEqual({ kind: 'movie', mediaId: 42 });
    expect(
      notificationPlayable(item({ mediaType: 'tv', seasonNumber: 2, episodeNumber: 3 }))
    ).toEqual({ kind: 'episode', showMediaId: 42, seasonNumber: 2, episodeNumber: 3 });
    expect(notificationPlayable(item({ mediaType: 'tv' }))).toBeNull();
    expect(notificationPlayable(item({ type: 'library_removed' }))).toBeNull();
  });
});
