import { describe, expect, it } from 'vitest';

import { chosenTrackIndex } from './chosen-track';

const track = (index: number, language: string, syncedFrom?: number) => ({
  index,
  language,
  ...(syncedFrom === undefined ? {} : { synced: true, syncedFrom }),
});

describe('chosenTrackIndex', () => {
  it('follows the audio, not its place in the list', () => {
    expect(chosenTrackIndex([track(0, 'eng'), track(1, 'ita')] as never, { index: 1 }, 'it')).toBe(
      1
    );
    expect(chosenTrackIndex([track(0, 'ita'), track(1, 'eng')] as never, { index: 1 }, 'it')).toBe(
      0
    );
  });

  it('tells a synced track from the file’s own, and from another source’s', () => {
    const tracks = [track(0, 'eng'), track(1, 'ita', 4), track(2, 'ita', 9)] as never;
    expect(chosenTrackIndex(tracks, { index: 1, syncedFrom: 9 }, 'it')).toBe(2);
    expect(chosenTrackIndex(tracks, { index: 1 }, 'it')).toBeNull();
  });

  it('plays a file’s only track, untagged, but does not guess between several', () => {
    expect(chosenTrackIndex([track(0, 'und')] as never, { index: 0 }, 'en')).toBe(0);
    const synced = [track(0, 'und'), track(1, 'ita', 4)] as never;
    expect(chosenTrackIndex(synced, { index: 0 }, 'en')).toBe(0);
    expect(chosenTrackIndex([track(0, 'und')] as never, { index: 0, syncedFrom: 4 }, 'en')).toBe(
      null
    );
    expect(
      chosenTrackIndex([track(0, 'und'), track(1, 'und')] as never, { index: 0 }, 'en')
    ).toBeNull();
  });

  it('has no answer when the audio is gone', () => {
    expect(chosenTrackIndex([track(0, 'eng')] as never, { index: 0 }, 'it')).toBeNull();
  });
});
