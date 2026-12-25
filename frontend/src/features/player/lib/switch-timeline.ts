import type { BetterVideoOffer } from '@miauwatch/backend';

/** Playback that must be left past the viewer for a switch; the server checks for more. */
const MIN_LEFT_SECONDS = 120;
/** The same for a standby, which has less stored: the source it stands in for is running out. */
const MIN_STANDBY_LEFT_SECONDS = 30;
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

/** The timeline back from the new source to the old one. */
export function reversedTimeline(
  timeline: NonNullable<BetterVideoOffer['timeline']>
): NonNullable<BetterVideoOffer['timeline']> {
  return timeline.map(({ aStart, aEnd, bStart, rate }) => ({
    aStart: bStart,
    aEnd: bStart + (aEnd - aStart) * rate,
    bStart: aStart,
    rate: 1 / rate,
  }));
}

/** Whether the offer was checked for where the viewer is now. */
export function offerCovers({ window, standby }: BetterVideoOffer, seconds: number): boolean {
  return (
    !window ||
    (seconds >= window.startSeconds - START_SLACK_SECONDS &&
      seconds <= window.endSeconds - (standby ? MIN_STANDBY_LEFT_SECONDS : MIN_LEFT_SECONDS))
  );
}
