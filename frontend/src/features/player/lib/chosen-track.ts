import type { PlaybackDelivery } from '@miauwatch/backend';
import { mediaLanguage } from '@shared/i18n';

/** The audio track a source is chosen for. */
export interface ChosenTrack {
  /** Its place when it was offered: the file's list may have changed since. */
  index: number;
  /** The source its audio comes from, for a synced track; unset for the file's own. */
  syncedFrom?: number;
}

/**
 * Where the chosen track is in a delivery's list: the same place when it still holds that audio,
 * else the first track that does. Null when none does: another language must not play instead.
 */
export function chosenTrackIndex(
  tracks: PlaybackDelivery['audioTracks'],
  chosen: ChosenTrack,
  language: string
): number | null {
  const wanted = mediaLanguage(language);
  const matching = (tracks ?? []).filter(
    track =>
      mediaLanguage(track.language) === wanted &&
      (chosen.syncedFrom === undefined ? !track.synced : track.syncedFrom === chosen.syncedFrom)
  );
  return (matching.find(track => track.index === chosen.index) ?? matching[0])?.index ?? null;
}
