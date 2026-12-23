import type { BetterVideoOffer } from '@miauwatch/backend';

/** Playback that must be left past the viewer for a switch; the server checks for more. */
const MIN_LEFT_SECONDS = 120;
/** A viewer a moment before the checked position still starts on downloaded data. */
const START_SLACK_SECONDS = 5;

/** Where the new source shows what the old one plays at `seconds`; past a cut, what follows it. */
export function switchedPosition(timeline: BetterVideoOffer['timeline'], seconds: number): number {
  if (!timeline?.length) return seconds;
  let next: number | null = null;
  for (const { aStart, aEnd, bStart, rate } of timeline) {
    const at = aStart + (seconds - bStart) / rate;
    if (at >= aStart && at < aEnd) return at;
    if (bStart > seconds && (next === null || aStart < next)) next = aStart;
  }
  return next ?? timeline[timeline.length - 1].aEnd;
}

/** Whether the offer was checked for where the viewer is now. */
export function offerCovers({ window }: BetterVideoOffer, seconds: number): boolean {
  return (
    !window ||
    (seconds >= window.startSeconds - START_SLACK_SECONDS &&
      seconds <= window.endSeconds - MIN_LEFT_SECONDS)
  );
}
