import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useBetterVideoSwitch } from './useBetterVideoSwitch';

const offer = {
  sourceId: 9,
  filePath: 'film.4k.mkv',
  audioTrackIndex: 2,
  video: { quality: '4K', language: 'en' },
  audio: { quality: '720p', language: 'it' },
};

type Props = {
  playbackId: string | null;
  ready: boolean;
  found: typeof offer | null;
  blocked: boolean;
  fits?: boolean;
};

const setup = (initial: Props) => {
  const play = vi.fn();
  const hook = renderHook(
    ({ playbackId, ready, found, blocked, fits = true }: Props) =>
      useBetterVideoSwitch(playbackId, ready, found, blocked, () => fits, play),
    { initialProps: initial }
  );
  return { ...hook, play };
};

describe('useBetterVideoSwitch', () => {
  it('switches once an offer arrives, and says so until the new playback is ready', () => {
    const { result, rerender, play } = setup({
      playbackId: 'p1',
      ready: true,
      found: null,
      blocked: false,
    });
    expect(result.current).toBe(false);
    rerender({ playbackId: 'p1', ready: true, found: offer, blocked: false });
    expect(play).toHaveBeenCalledWith(offer);
    expect(result.current).toBe(true);
    rerender({ playbackId: null, ready: false, found: null, blocked: false });
    expect(result.current).toBe(true);
    rerender({ playbackId: 'p2', ready: false, found: null, blocked: false });
    expect(result.current).toBe(true);
    rerender({ playbackId: 'p2', ready: true, found: null, blocked: false });
    expect(result.current).toBe(false);
    // A later wait on the new playback is not the switch
    rerender({ playbackId: 'p2', ready: false, found: null, blocked: false });
    expect(result.current).toBe(false);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('declines offers during an end-of-title countdown', () => {
    const { rerender, play } = setup({
      playbackId: 'p1',
      ready: true,
      found: offer,
      blocked: true,
    });
    expect(play).not.toHaveBeenCalled();
    rerender({ playbackId: 'p1', ready: true, found: offer, blocked: false });
    expect(play).not.toHaveBeenCalled();
  });

  it('lets go of an offer the viewer moved away from, and takes a later one that fits', () => {
    const { result, rerender, play } = setup({
      playbackId: 'p1',
      ready: true,
      found: offer,
      blocked: false,
      fits: false,
    });
    expect(result.current).toBe(false);
    rerender({ playbackId: 'p1', ready: false, found: offer, blocked: false });
    rerender({ playbackId: 'p1', ready: true, found: offer, blocked: false });
    expect(play).not.toHaveBeenCalled();
    const next = { ...offer };
    rerender({ playbackId: 'p1', ready: true, found: next, blocked: false });
    expect(play).toHaveBeenCalledExactlyOnceWith(next);
  });

  it('switches once per playback', () => {
    const { rerender, play } = setup({
      playbackId: 'p1',
      ready: true,
      found: offer,
      blocked: false,
    });
    rerender({ playbackId: 'p1', ready: true, found: { ...offer }, blocked: false });
    expect(play).toHaveBeenCalledTimes(1);
  });
});
