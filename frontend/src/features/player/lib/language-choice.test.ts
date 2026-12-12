import type { ProgressEntry } from '@miauwatch/backend';
import { describe, expect, it } from 'vitest';

import { storedLanguageChoice } from './language-choice';

const episode = (showMediaId: number, episodeNumber: number) => ({
  kind: 'episode' as const,
  showMediaId,
  seasonNumber: 1,
  episodeNumber,
});
const entry = (
  playable: ProgressEntry['playable'],
  updatedAt: string,
  languages: Partial<ProgressEntry> = {}
): ProgressEntry => ({
  playable,
  positionSeconds: 10,
  durationSeconds: 100,
  state: 'completed',
  updatedAt,
  ...languages,
});

describe('storedLanguageChoice', () => {
  it("takes each language from the show's latest episode that chose it", () => {
    const entries = [
      entry(episode(1, 1), '2026-12-01T10:00:00Z', { audioLanguage: 'ja', subtitleLanguage: 'it' }),
      entry(episode(1, 2), '2026-12-02T10:00:00Z', { audioLanguage: 'en' }),
      entry(episode(1, 3), '2026-12-03T10:00:00Z'),
      // Another show's choice is its own
      entry(episode(2, 1), '2026-12-04T10:00:00Z', { audioLanguage: 'de', subtitleLanguage: null }),
    ];
    expect(storedLanguageChoice(entries, episode(1, 4))).toEqual({
      audioLanguage: 'en',
      subtitleLanguage: 'it',
    });
    expect(storedLanguageChoice(entries, episode(2, 2))).toEqual({
      audioLanguage: 'de',
      subtitleLanguage: null,
    });
    expect(storedLanguageChoice(entries, episode(3, 1))).toEqual({});
  });

  it("keeps a movie's own choice", () => {
    const movie = { kind: 'movie' as const, mediaId: 5 };
    expect(
      storedLanguageChoice(
        [entry(movie, '2026-12-01T10:00:00Z', { subtitleLanguage: 'fr' })],
        movie
      )
    ).toEqual({ subtitleLanguage: 'fr' });
  });
});
