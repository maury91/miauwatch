import type { ProgressEntry } from '@miauwatch/backend';

/**
 * Whether Continue watching offers `entry`: not completed, and past the first five seconds and
 * short of the last one (next-episode suggestions bypass the position limits).
 */
export const isUnfinished = (entry: ProgressEntry) =>
  entry.state !== 'completed' &&
  (Boolean(entry.nextEpisode) ||
    (entry.positionSeconds > 5 && entry.positionSeconds < entry.durationSeconds - 1));

const episodeOrder = (entry: ProgressEntry) =>
  entry.playable.kind === 'episode'
    ? entry.playable.seasonNumber * 1_000_000 + entry.playable.episodeNumber
    : 0;

/**
 * A show's playback as of where the user is now: an episode is dropped once a later episode of
 * the same show has newer playback (the user moved on, e.g. left an earlier one in its credits),
 * so it cannot pull the show back. A barely started later episode the user moved on to is kept
 * as a next-episode suggestion, so the show continues there. Movies pass through unchanged.
 */
export function currentProgress(entries: readonly ProgressEntry[]): ProgressEntry[] {
  const byShow = new Map<number, ProgressEntry[]>();
  for (const entry of entries) {
    if (entry.playable.kind !== 'episode') continue;
    const show = byShow.get(entry.playable.showMediaId) ?? [];
    show.push(entry);
    byShow.set(entry.playable.showMediaId, show);
  }
  const dropped = new Set<ProgressEntry>();
  const movedOnTo = new Set<ProgressEntry>();
  for (const show of byShow.values()) {
    // Group by episode: playback and a suggestion for the same episode never supersede each other.
    const episodes = new Map<number, ProgressEntry[]>();
    for (const entry of show) {
      const order = episodeOrder(entry);
      episodes.set(order, [...(episodes.get(order) ?? []), entry]);
    }
    const ordered = [...episodes.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, group]) => group);
    let newestLater = -Infinity;
    for (const group of [...ordered].reverse()) {
      const times = group.map(entry => Date.parse(entry.updatedAt));
      group.forEach((entry, index) => newestLater > times[index] && dropped.add(entry));
      newestLater = Math.max(newestLater, ...times);
    }
    let oldestEarlier = Infinity;
    for (const group of ordered) {
      const times = group.map(entry => Date.parse(entry.updatedAt));
      group.forEach((entry, index) => oldestEarlier < times[index] && movedOnTo.add(entry));
      oldestEarlier = Math.min(oldestEarlier, ...times);
    }
  }
  return entries.flatMap(entry => {
    if (dropped.has(entry)) return [];
    if (movedOnTo.has(entry) && !entry.nextEpisode && entry.positionSeconds <= 5)
      return [{ ...entry, nextEpisode: true as const }];
    return [entry];
  });
}

/**
 * Orders a title's entries the way Continue watching picks one: unfinished first, then actual
 * playback over next-episode suggestions, then recency. Cards and details follow it too.
 */
export const preferredProgress = (left: ProgressEntry, right: ProgressEntry) =>
  Number(!isUnfinished(left)) - Number(!isUnfinished(right)) ||
  Number(Boolean(left.nextEpisode)) - Number(Boolean(right.nextEpisode)) ||
  Date.parse(right.updatedAt) - Date.parse(left.updatedAt);

/**
 * Return one unfinished entry per movie or show, newest first.
 * Exclude completed entries and playback at or before five seconds or within one second of
 * the end. Next-episode suggestions bypass position limits, but actual playback takes
 * priority over suggestions for the same title; otherwise the newest timestamp wins. Episodes the
 * user has moved past are left out (see currentProgress).
 */
export function unfinishedProgress(entries: ProgressEntry[]): ProgressEntry[] {
  const latest = new Map<string, ProgressEntry>();
  for (const entry of currentProgress(entries)) {
    if (!isUnfinished(entry)) continue;
    const key =
      entry.playable.kind === 'movie'
        ? `movie:${entry.playable.mediaId}`
        : `show:${entry.playable.showMediaId}`;
    const previous = latest.get(key);
    if (
      !previous ||
      (previous.nextEpisode && !entry.nextEpisode) ||
      (Boolean(previous.nextEpisode) === Boolean(entry.nextEpisode) &&
        Date.parse(previous.updatedAt) < Date.parse(entry.updatedAt))
    )
      latest.set(key, entry);
  }
  return [...latest.values()].sort(
    (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
  );
}
