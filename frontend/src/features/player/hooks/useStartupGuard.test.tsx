import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STARTUP_LIMIT_SECONDS, useStartupGuard } from './useStartupGuard';

const setupTest = ({ opensByNow = true } = {}) => {
  const video = document.createElement('video');
  const state = { readyState: 0, networkState: 2, paused: true };
  for (const key of Object.keys(state) as Array<keyof typeof state>)
    Object.defineProperty(video, key, { get: () => state[key] });
  const onStuck = vi.fn();
  // A new callback on every render, as the player passes it
  const { rerender } = renderHook(() =>
    useStartupGuard('playback', video, true, opensByNow, () => onStuck())
  );
  const wait = (seconds: number, receiving: boolean) => {
    for (let second = 0; second < seconds; second++) {
      if (receiving) video.dispatchEvent(new Event('progress'));
      vi.advanceTimersByTime(1000);
    }
  };
  return { video, state, onStuck, wait, rerender };
};

describe('useStartupGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up once on a file that never opens though its data arrives', () => {
    const { onStuck, wait } = setupTest();
    wait(STARTUP_LIMIT_SECONDS - 1, true);
    expect(onStuck).not.toHaveBeenCalled();
    wait(STARTUP_LIMIT_SECONDS, true);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('keeps its deadline when the player renders again', () => {
    const { onStuck, wait, rerender } = setupTest();
    for (let second = 0; second < STARTUP_LIMIT_SECONDS; second++) {
      rerender();
      wait(1, true);
    }
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('waits for a slow transfer that keeps arriving, its header maybe still to come', () => {
    const { state, onStuck, wait } = setupTest({ opensByNow: false });
    state.paused = false;
    wait(STARTUP_LIMIT_SECONDS * 4, true);
    expect(onStuck).not.toHaveBeenCalled();
    // The browser stopped asking for data without opening the file: that is conclusive
    state.networkState = 1;
    wait(STARTUP_LIMIT_SECONDS, false);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('waits for a slow download', () => {
    const { onStuck, wait } = setupTest();
    wait(STARTUP_LIMIT_SECONDS * 4, false);
    expect(onStuck).not.toHaveBeenCalled();
  });

  it('counts a browser that stopped loading only once playback was asked for', () => {
    const { state, onStuck, wait } = setupTest();
    state.networkState = 1;
    wait(STARTUP_LIMIT_SECONDS * 2, false);
    expect(onStuck).not.toHaveBeenCalled();
    state.paused = false;
    wait(STARTUP_LIMIT_SECONDS, false);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('counts an idle browser on autoplay, still paused, once it has loaded something', () => {
    const { video, state, onStuck, wait } = setupTest({ opensByNow: false });
    video.autoplay = true;
    state.networkState = 1;
    // Nothing loaded: autoplay is blocked, and the browser waits for Play
    wait(STARTUP_LIMIT_SECONDS * 2, false);
    expect(onStuck).not.toHaveBeenCalled();
    wait(1, true);
    wait(STARTUP_LIMIT_SECONDS, false);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('stops watching once the file opens', () => {
    const { state, onStuck, wait } = setupTest();
    wait(STARTUP_LIMIT_SECONDS - 1, true);
    state.readyState = 1;
    wait(1, true);
    state.readyState = 0;
    wait(STARTUP_LIMIT_SECONDS, true);
    expect(onStuck).not.toHaveBeenCalled();
  });
});
