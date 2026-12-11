import type { ProgressEntry } from '@miauwatch/backend';
import { describe, expect, it } from 'vitest';

import { unfinishedProgress } from './continue-watching';

const next: ProgressEntry = {
  playable: { kind: 'episode', showMediaId: 42, seasonNumber: 1, episodeNumber: 3 },
  state: 'paused',
  nextEpisode: true,
  positionSeconds: 0,
  durationSeconds: 2400,
  updatedAt: '2026-10-04T11:00:00Z',
};

describe('Continue watching from Trakt', () => {
  it('includes the next unwatched episode even with zero playback progress', () => {
    expect(unfinishedProgress([next])).toEqual([next]);
    expect(unfinishedProgress([{ ...next, nextEpisode: undefined }])).toEqual([]);
  });
  it('prefers an actual paused episode over a next-episode suggestion for the same show', () => {
    const paused: ProgressEntry = {
      ...next,
      nextEpisode: undefined,
      positionSeconds: 100,
      updatedAt: '2026-10-04T10:00:00Z',
    };
    expect(unfinishedProgress([next, paused])).toEqual([paused]);
    expect(unfinishedProgress([paused, next])).toEqual([paused]);
  });
  it('excludes finished episodes and barely started movies', () => {
    expect(
      unfinishedProgress([
        { ...next, state: 'completed' },
        {
          ...next,
          nextEpisode: undefined,
          playable: { kind: 'movie', mediaId: 123 },
          positionSeconds: 3,
        },
      ])
    ).toEqual([]);
  });

  it('sorts entries by chronology across timestamp formats', () => {
    const later = {
      ...next,
      playable: { kind: 'movie' as const, mediaId: 100 },
      updatedAt: '2026-10-04T09:00:00Z',
      positionSeconds: 100,
    };
    const earlierLexically = {
      ...next,
      playable: { kind: 'movie' as const, mediaId: 101 },
      updatedAt: '2026-10-04T10:00:00+02:00',
      positionSeconds: 100,
    };

    expect(unfinishedProgress([earlierLexically, later])).toEqual([later, earlierLexically]);
  });
});

describe('Continue watching after moving on to a later episode', () => {
  const episode = (
    episodeNumber: number,
    state: ProgressEntry['state'],
    positionSeconds: number,
    updatedAt: string
  ): ProgressEntry => ({
    playable: { kind: 'episode', showMediaId: 7, seasonNumber: 1, episodeNumber },
    state,
    positionSeconds,
    durationSeconds: 1420,
    updatedAt,
  });
  // Left in the credits (never completed), then E5–E7 finished and E8 just opened.
  const history = [
    episode(8, 'paused', 0.6, '2026-12-09T19:57:03Z'),
    episode(7, 'completed', 1335, '2026-12-09T18:03:09Z'),
    episode(6, 'completed', 1335, '2026-12-09T17:01:53Z'),
    episode(5, 'completed', 1335, '2026-12-08T19:11:08Z'),
    episode(4, 'paused', 1336, '2026-12-08T18:23:36Z'),
    episode(3, 'completed', 1335, '2026-12-08T18:01:58Z'),
  ];

  it('offers the episode the user moved on to instead of an older unfinished one', () => {
    expect(unfinishedProgress(history)).toEqual([{ ...history[0], nextEpisode: true }]);
  });

  it('drops the show when the user finished the episodes after the unfinished one', () => {
    expect(unfinishedProgress(history.slice(1))).toEqual([]);
  });

  it('keeps an earlier episode the user went back to', () => {
    const rewatch = episode(2, 'paused', 300, '2026-12-10T10:00:00Z');
    expect(unfinishedProgress([...history, rewatch])).toEqual([rewatch]);
  });
});
