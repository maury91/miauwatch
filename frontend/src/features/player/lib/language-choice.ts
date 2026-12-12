import type { PlayableRef, ProgressEntry } from '@miauwatch/backend';

/**
 * The languages the viewer chose while watching: reported with progress, so the show's next
 * episode (prefetched by the server and played here) follows them, on any device.
 */
export interface LanguageChoice {
  /** The audio language chosen (ISO 639-1); absent while none was chosen. */
  audioLanguage?: string;
  /** The subtitle language chosen, null for subtitles turned off; absent while none was chosen. */
  subtitleLanguage?: string | null;
}

/**
 * The languages last chosen for a playable: for an episode, its show's latest episode with a
 * choice (each language on its own); for a movie, its own.
 */
export function storedLanguageChoice(
  entries: readonly ProgressEntry[],
  playable: PlayableRef
): LanguageChoice {
  const related = entries
    .filter(entry =>
      playable.kind === 'episode'
        ? entry.playable.kind === 'episode' && entry.playable.showMediaId === playable.showMediaId
        : entry.playable.kind === 'movie' && entry.playable.mediaId === playable.mediaId
    )
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  const audio = related.find(entry => entry.audioLanguage !== undefined)?.audioLanguage;
  const subtitles = related.find(entry => entry.subtitleLanguage !== undefined);
  return {
    ...(audio !== undefined ? { audioLanguage: audio } : {}),
    ...(subtitles ? { subtitleLanguage: subtitles.subtitleLanguage ?? null } : {}),
  };
}
