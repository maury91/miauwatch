import { describe, expect, it } from 'vitest';

import { offerCovers, reversedTimeline, switchedPosition } from './switch-timeline';

describe('switchedPosition', () => {
  const timeline = [
    { aStart: 10, aEnd: 110, bStart: 0, rate: 1 },
    { aStart: 140, aEnd: 340, bStart: 105, rate: 0.5 },
  ];

  it('finds the same moment in the new source', () => {
    expect(switchedPosition(timeline, 50)).toBe(60);
    expect(switchedPosition(timeline, 115)).toBe(160);
    expect(switchedPosition(undefined, 50)).toBe(50);
  });

  it('opens past a moment the new source lacks', () => {
    expect(switchedPosition(timeline, 102)).toBe(140);
    expect(switchedPosition(timeline, 9_000)).toBe(340);
  });

  it('finds the way back to the old source', () => {
    const back = reversedTimeline(timeline);
    expect(switchedPosition(back, 60)).toBe(50);
    expect(switchedPosition(back, 160)).toBe(115);
    // A scene the old source lacks: what follows it
    expect(switchedPosition(back, 120)).toBe(105);
  });
});

describe('offerCovers', () => {
  const offer = {
    sourceId: 9,
    filePath: 'film.mkv',
    audioTrackIndex: 0,
    video: { quality: '4K', language: 'en' },
    audio: { quality: '4K', language: 'en' },
    window: { startSeconds: 1000, endSeconds: 1150 },
  };

  it('holds only where the viewer was checked', () => {
    expect(offerCovers(offer, 1010)).toBe(true);
    // 120 s left, then 119
    expect(offerCovers(offer, 1030)).toBe(true);
    expect(offerCovers(offer, 1031)).toBe(false);
    expect(offerCovers(offer, 600)).toBe(false);
    expect(offerCovers({ ...offer, window: undefined }, 600)).toBe(true);
  });

  it('asks less of a standby, but still where the viewer is', () => {
    const standby = { ...offer, standby: true, window: { startSeconds: 1000, endSeconds: 1045 } };
    expect(offerCovers(standby, 1005)).toBe(true);
    expect(offerCovers(standby, 1020)).toBe(false);
    expect(offerCovers(standby, 600)).toBe(false);
  });
});
