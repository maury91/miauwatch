import type { PlaybackReader } from '@miauwatch/service-contracts';

/** What a viewer has left to watch if their source goes on as it does now. */
export interface SupplyOutlook {
  /** Seconds of video stored past the viewer without a hole. */
  bufferedSeconds: number;
  /** Seconds until they run out; Infinity when the source keeps up or nothing is missing. */
  starvesInSeconds: number;
}

/** The stream the viewer watches: a player may read one file through several. */
export function viewerReader(
  readers: readonly PlaybackReader[],
  fraction: number
): PlaybackReader | null {
  let nearest: PlaybackReader | null = null;
  for (const reader of readers)
    if (!nearest || Math.abs(reader.fraction - fraction) < Math.abs(nearest.fraction - fraction))
      nearest = reader;
  return nearest;
}

/**
 * How long the stored video lasts at the current download speed: it shrinks by what playback uses
 * and the download doesn't replace. A speed counts only while something is being fetched.
 */
export function supplyOutlook({
  reader,
  downloadSpeed,
  requiredBytesPerSecond,
  convertedSeconds = 0,
}: {
  reader: PlaybackReader;
  downloadSpeed: number;
  requiredBytesPerSecond: number;
  /** Already converted for the viewer, past what they watch: the converter reads ahead of them. */
  convertedSeconds?: number;
}): SupplyOutlook {
  const bufferedSeconds =
    reader.bufferedBytes / requiredBytesPerSecond + Math.max(0, convertedSeconds);
  const keepsUp = downloadSpeed >= requiredBytesPerSecond;
  return {
    bufferedSeconds,
    starvesInSeconds:
      reader.toEnd || !reader.fetching || keepsUp
        ? Infinity
        : bufferedSeconds / (1 - downloadSpeed / requiredBytesPerSecond),
  };
}
