import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  appendWithinQuota,
  type BufferBudget,
  FROZEN_CHECKS,
  MAX_AHEAD_SECONDS,
  MAX_STALLED_RETRIES,
  MIN_AHEAD_SECONDS,
  REQUEST_AHEAD_SECONDS,
  STALL_CHECK_MS,
  STALL_CHECKS,
  stallRecoveryTime,
  startAudioPlayback,
  upcomingGap,
  watchForStalls,
} from './audio-playback';

/** A SourceBuffer over one buffered range, whose appends can fail with a quota error. */
class FakeSourceBuffer extends EventTarget {
  range: [number, number] | null = [0, 0];
  quotaFailures = 0;
  appends = 0;
  removed: Array<[number, number]> = [];

  get buffered() {
    const range = this.range;
    return {
      length: range ? 1 : 0,
      start: () => range![0],
      end: () => range![1],
    } as unknown as TimeRanges;
  }

  appendBuffer() {
    if (this.quotaFailures > 0) {
      this.quotaFailures--;
      throw new DOMException('The SourceBuffer is full', 'QuotaExceededError');
    }
    this.appends++;
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }

  remove(start: number, end: number) {
    this.removed.push([start, end]);
    if (this.range) this.range = [Math.max(this.range[0], end), this.range[1]];
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }
}

const setupTest = ({ buffered = [0, 120] as [number, number], currentTime = 50 } = {}) => {
  const buffer = new FakeSourceBuffer();
  buffer.range = buffered;
  const video = { currentTime } as HTMLVideoElement;
  const budget: BufferBudget = { maxAheadSeconds: MAX_AHEAD_SECONDS };
  const controller = new AbortController();
  const append = (playing = true) =>
    appendWithinQuota(
      buffer as unknown as SourceBuffer,
      video,
      new ArrayBuffer(8),
      controller.signal,
      budget,
      playing
    );
  return { buffer, video, budget, controller, append };
};

describe('appendWithinQuota', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('appends directly when the buffer has room', async () => {
    const { buffer, budget, append } = setupTest();
    await append();
    expect(buffer.appends).toBe(1);
    expect(budget.maxAheadSeconds).toBe(MAX_AHEAD_SECONDS);
  });

  it('on a full buffer lowers the ahead limit and retries without removing media', async () => {
    // 70 s buffered ahead of the playhead when Chrome's byte quota is hit.
    const { buffer, video, budget, append } = setupTest({ buffered: [0, 120], currentTime: 50 });
    buffer.quotaFailures = 1;

    const done = append();
    await vi.advanceTimersByTimeAsync(0);
    // remove() extends to the next keyframe, so evicting near the playhead would delete the
    // frames being played; the browser evicts what is behind the playhead on its own.
    expect(buffer.removed).toEqual([]);
    // min(60, 70) * 0.75: read no further ahead than what fit, with some margin.
    expect(budget.maxAheadSeconds).toBe(45);
    expect(buffer.appends).toBe(0);

    // Playback catches up to within the new limit, then the same chunk is appended.
    video.currentTime = 80;
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(buffer.appends).toBe(1);
  });

  it('never lowers the ahead limit below the minimum', async () => {
    const { buffer, budget, append } = setupTest({ buffered: [49, 52], currentTime: 50 });
    buffer.quotaFailures = 1;

    const done = append();
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(budget.maxAheadSeconds).toBe(MIN_AHEAD_SECONDS);
    expect(buffer.appends).toBe(1);
  });

  it('keeps waiting instead of spinning while nothing can be freed', async () => {
    const { buffer, append } = setupTest({ buffered: [49, 52], currentTime: 50 });
    buffer.quotaFailures = 3;

    const done = append();
    await vi.advanceTimersByTimeAsync(100);
    // One failed attempt, then it waits for playback instead of retrying in a tight loop.
    expect(buffer.quotaFailures).toBe(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(buffer.quotaFailures).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(buffer.appends).toBe(1);
  });

  it('reports the error when retries free nothing and the playhead does not move', async () => {
    const { buffer, append } = setupTest({ buffered: [49, 52], currentTime: 50 });
    buffer.quotaFailures = Infinity;

    const done = append();
    const failure = expect(done).rejects.toThrow('playback is not advancing');
    await vi.advanceTimersByTimeAsync(250 * (MAX_STALLED_RETRIES + 1));
    await failure;
    expect(buffer.appends).toBe(0);
  });

  it('reports the error when the playhead stalls while the buffer is over the ahead limit', async () => {
    // 70 s ahead, above the lowered 45 s limit, and the playhead never moves.
    const { buffer, append } = setupTest({ buffered: [0, 120], currentTime: 50 });
    buffer.quotaFailures = 1;

    const done = append();
    const failure = expect(done).rejects.toThrow('playback is not advancing');
    await vi.advanceTimersByTimeAsync(250 * (MAX_STALLED_RETRIES + 1));
    await failure;
    expect(buffer.appends).toBe(0);
  });

  it('keeps retrying while the playhead advances', async () => {
    const { buffer, video, append } = setupTest({ buffered: [49, 52], currentTime: 50 });
    buffer.quotaFailures = MAX_STALLED_RETRIES * 2;

    const done = append();
    for (let step = 0; step <= MAX_STALLED_RETRIES * 2; step++) {
      video.currentTime += 0.25;
      await vi.advanceTimersByTimeAsync(250);
    }
    await done;
    expect(buffer.appends).toBe(1);
  });

  it('waits without giving up while playback is paused', async () => {
    const { buffer, video, append } = setupTest({ buffered: [49, 52], currentTime: 50 });
    buffer.quotaFailures = 1;
    (video as { paused: boolean }).paused = true;

    const done = append();
    await vi.advanceTimersByTimeAsync(250 * MAX_STALLED_RETRIES * 2);
    expect(buffer.appends).toBe(0);

    (video as { paused: boolean }).paused = false;
    await vi.advanceTimersByTimeAsync(250);
    await done;
    expect(buffer.appends).toBe(1);
  });

  it('fails a full buffer before playback starts, since nothing will consume it', async () => {
    const { buffer, append } = setupTest();
    buffer.quotaFailures = 1;
    await expect(append(false)).rejects.toThrow('The SourceBuffer is full');
  });

  it('stops waiting when playback is cancelled', async () => {
    const { buffer, controller, append } = setupTest({ buffered: [0, 120], currentTime: 50 });
    buffer.quotaFailures = 1;

    const done = append();
    const failure = expect(done).rejects.toThrow('Playback cancelled');
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await failure;
  });
});

const ranges = (...list: Array<[number, number]>) =>
  ({
    length: list.length,
    start: (index: number) => list[index][0],
    end: (index: number) => list[index][1],
  }) as unknown as TimeRanges;

describe('stallRecoveryTime', () => {
  it('nudges forward when stuck inside a range with media ahead', () => {
    expect(stallRecoveryTime(ranges([177.26, 208.48]), 180.05)).toBeCloseTo(180.15);
  });

  it('jumps a gap to the next range', () => {
    expect(stallRecoveryTime(ranges([166.83, 177.18], [177.26, 208.48]), 177.18)).toBeCloseTo(
      177.27
    );
  });

  it('jumps to the next range when stuck just before a gap', () => {
    expect(stallRecoveryTime(ranges([166.83, 177.18], [177.26, 208.48]), 177.1)).toBeCloseTo(
      177.27
    );
  });

  it('leaves ordinary buffering at the end of the buffer alone', () => {
    expect(stallRecoveryTime(ranges([166.83, 177.18]), 177.18)).toBeUndefined();
    expect(stallRecoveryTime(ranges([166.83, 177.18]), 177)).toBeUndefined();
    expect(stallRecoveryTime(ranges(), 10)).toBeUndefined();
  });
});

describe('upcomingGap', () => {
  const gapped = ranges([166.83, 177.18], [177.26, 208.48]);

  it('finds a small gap just ahead of the playhead', () => {
    const gap = upcomingGap(gapped, 177);
    expect(gap?.at).toBe(177.18);
    expect(gap?.to).toBeCloseTo(177.27);
  });

  it('ignores a gap that is still far ahead', () => {
    expect(upcomingGap(gapped, 170)).toBeUndefined();
  });

  it('ignores a gap too long to skip and the end of the buffer', () => {
    expect(upcomingGap(ranges([166.83, 177.18], [180, 208.48]), 177)).toBeUndefined();
    expect(upcomingGap(gapped, 208.2)).toBeUndefined();
  });
});

describe('watchForStalls', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const setupVideo = (currentTime: number, buffered = ranges([177.26, 208.48])) => {
    const quality = { totalVideoFrames: 0 };
    const video = {
      currentTime,
      paused: false,
      seeking: false,
      ended: false,
      playbackRate: 1,
      buffered,
      getVideoPlaybackQuality: () => quality,
    } as unknown as HTMLVideoElement;
    const controller = new AbortController();
    const onRecovery = vi.fn();
    watchForStalls(video, controller.signal, onRecovery);
    return { video, controller, quality, onRecovery };
  };

  it('nudges a playhead that stops with media buffered ahead', () => {
    const { video } = setupVideo(180.05);
    vi.advanceTimersByTime(STALL_CHECK_MS * STALL_CHECKS);
    expect(video.currentTime).toBeCloseTo(180.15);
  });

  it('reports each move with where it went and what was buffered', () => {
    const { onRecovery } = setupVideo(180.05);
    vi.advanceTimersByTime(STALL_CHECK_MS * STALL_CHECKS);
    expect(onRecovery).toHaveBeenCalledTimes(1);
    const [event] = onRecovery.mock.calls[0];
    expect(event).toMatchObject({
      kind: 'stall-seek',
      from: 180.05,
      buffered: [[177.26, 208.48]],
      decodedFrames: 0,
    });
    expect(event.to).toBeCloseTo(180.15);
  });

  it('reports a gap jump as such', () => {
    const { video, quality, onRecovery } = setupVideo(
      177,
      ranges([166.83, 177.18], [177.26, 208.48])
    );
    vi.advanceTimersByTime(STALL_CHECK_MS);
    video.currentTime = 177.13;
    quality.totalVideoFrames += 3;
    vi.advanceTimersByTime(130);
    expect(onRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'gap-jump', from: 177.13 })
    );
  });

  it('leaves a moving playhead alone', () => {
    const { video, quality } = setupVideo(180);
    for (let check = 0; check < STALL_CHECKS * 3; check++) {
      video.currentTime += 0.5;
      quality.totalVideoFrames += 6;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    expect(video.currentTime).toBe(180 + 0.5 * STALL_CHECKS * 3);
  });

  it('leaves paused playback alone', () => {
    const { video } = setupVideo(180);
    (video as { paused: boolean }).paused = true;
    vi.advanceTimersByTime(STALL_CHECK_MS * STALL_CHECKS * 3);
    expect(video.currentTime).toBe(180);
  });

  it('stops watching when playback is cancelled', () => {
    const { video, controller } = setupVideo(180);
    controller.abort();
    vi.advanceTimersByTime(STALL_CHECK_MS * STALL_CHECKS * 3);
    expect(video.currentTime).toBe(180);
  });

  it('jumps a small gap just before the playhead reaches it', () => {
    const { video, quality } = setupVideo(177, ranges([166.83, 177.18], [177.26, 208.48]));
    vi.advanceTimersByTime(STALL_CHECK_MS);
    // Scheduled for 0.05 s before the gap: 177.13 - 177 = 130 ms after the check.
    video.currentTime = 177.13;
    quality.totalVideoFrames += 3;
    vi.advanceTimersByTime(130);
    expect(video.currentTime).toBeCloseTo(177.27);
  });

  it('does not jump when a seek moved the playhead elsewhere', () => {
    const { video } = setupVideo(177, ranges([166.83, 177.18], [177.26, 208.48]));
    vi.advanceTimersByTime(STALL_CHECK_MS);
    video.currentTime = 170;
    vi.advanceTimersByTime(130);
    expect(video.currentTime).toBe(170);
  });

  it('re-seeks in place when the playhead moves but no frame is decoded', () => {
    const { video, onRecovery } = setupVideo(178);
    const seeks: number[] = [];
    let time = 178;
    Object.defineProperty(video, 'currentTime', {
      get: () => time,
      set: (value: number) => {
        seeks.push(value);
        time = value;
      },
    });
    for (let check = 0; check <= FROZEN_CHECKS; check++) {
      time += 0.25;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    const at = 178 + 0.25 * FROZEN_CHECKS;
    expect(seeks).toEqual([at]);
    expect(onRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'frozen-seek', from: at, to: at })
    );
  });

  it('leaves a picture alone whose decoded-frame count moves in 2-second batches', () => {
    // Tizen 5.5 counts decoded frames 48 at a time, every 2 s at 24 fps.
    const { video, quality, onRecovery } = setupVideo(178);
    for (let check = 1; check <= FROZEN_CHECKS * 3; check++) {
      video.currentTime += 0.25;
      if (check % 8 === 0) quality.totalVideoFrames += 48;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    expect(onRecovery).not.toHaveBeenCalled();
  });

  it('does not re-seek while the tab is hidden and video decoding is paused', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const { video } = setupVideo(178);
      for (let check = 0; check <= FROZEN_CHECKS * 2; check++) {
        video.currentTime += 0.25;
        vi.advanceTimersByTime(STALL_CHECK_MS);
      }
      expect(video.currentTime).toBe(178 + 0.25 * (FROZEN_CHECKS * 2 + 1));
    } finally {
      hidden.mockRestore();
    }
  });
});

describe('startAudioPlayback', () => {
  const start = (video: HTMLVideoElement, onError = vi.fn(), onReady = vi.fn()) => ({
    onError,
    onReady,
    stop: startAudioPlayback({
      video,
      url: '/api/stream/key/audio',
      mimeType: 'video/mp4; codecs="avc1.640028, mp4a.40.2"',
      durationSeconds: 100,
      startSeconds: 0,
      autoplay: false,
      onReady,
      onError,
    }),
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports an unsupported format when the browser has no way to play converted video', async () => {
    vi.stubGlobal('MediaSource', undefined);
    const { onError } = start(document.createElement('video'));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.any(String), true));
  });

  /** An iPhone: every chunk read adds 10 s of media, and responses never end by themselves. */
  const setupIphone = (respond?: (request: number) => Partial<Response> | undefined) => {
    const buffer = Object.assign(new FakeSourceBuffer(), { abort: vi.fn(), timestampOffset: 0 });
    buffer.range = null;
    const append = buffer.appendBuffer.bind(buffer);
    buffer.appendBuffer = () => {
      append();
      buffer.range = [0, (buffer.range?.[1] ?? 0) + 10];
    };
    class FakeManagedMediaSource extends EventTarget {
      static isTypeSupported = () => true;
      streaming = true;
      readyState = 'open';
      duration = 0;
      addSourceBuffer = () => buffer;
      endOfStream = vi.fn();
      constructor() {
        super();
        setTimeout(() => this.dispatchEvent(new Event('sourceopen')));
      }
    }
    vi.stubGlobal('MediaSource', undefined);
    vi.stubGlobal('ManagedMediaSource', FakeManagedMediaSource);
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, {
        createObjectURL: () => 'blob:managed',
        revokeObjectURL: vi.fn(),
      })
    );
    const signals: AbortSignal[] = [];
    const starts: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: URL, init: RequestInit) => {
        starts.push(Number(url.searchParams.get('start')));
        signals.push(init.signal!);
        return Promise.resolve(
          respond?.(starts.length) ?? {
            ok: true,
            headers: new Headers({ 'X-Playback-Timestamp-Offset': '0' }),
            body: {
              getReader: () => ({
                read: () => Promise.resolve({ done: false, value: new Uint8Array([1]) }),
                cancel: () => Promise.resolve(),
              }),
            },
          }
        );
      })
    );
    const video = document.createElement('video');
    const state = { currentTime: 0, paused: false };
    for (const key of Object.keys(state) as Array<keyof typeof state>)
      Object.defineProperty(video, key, {
        get: () => state[key],
        set: value => Object.assign(state, { [key]: value }),
      });
    vi.spyOn(video, 'pause').mockImplementation(() => undefined);
    vi.spyOn(video, 'load').mockImplementation(() => undefined);
    return { buffer, video, state, signals, starts };
  };

  it('plays through ManagedMediaSource, ending a request once enough is buffered', async () => {
    const { buffer, video, state, signals, starts } = setupIphone();
    const { onError, onReady, stop } = start(video);
    // Safari downloads what isn't read too: the request must end, not wait
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    expect(onReady).toHaveBeenCalledTimes(1);
    // Safari never opens a managed source otherwise
    expect(video.disableRemotePlayback).toBe(true);
    const end = buffer.range![1];
    expect(end).toBe(REQUEST_AHEAD_SECONDS + 10);

    // Paused, nothing more is asked for; played past half, the next request continues there
    state.paused = true;
    state.currentTime = 35;
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(starts).toEqual([0]);
    state.paused = false;
    await vi.waitFor(() => expect(starts).toEqual([0, end - 0.5]));
    // The request before may have ended in the middle of a segment
    expect(buffer.abort).toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it('gives remote playback back once the managed source is off the element', async () => {
    const { video } = setupIphone();
    video.disableRemotePlayback = false;
    const first = start(video);
    await vi.waitFor(() => expect(first.onReady).toHaveBeenCalled());
    expect(video.disableRemotePlayback).toBe(true);

    // Its picture held, it is still attached; the next conversion then takes the element over
    first.stop({ keepPicture: true });
    expect(video.disableRemotePlayback).toBe(true);
    const second = start(video);
    video.dispatchEvent(new Event('emptied'));
    expect(video.disableRemotePlayback).toBe(true);
    await vi.waitFor(() => expect(second.onReady).toHaveBeenCalled());

    // A file played as it is replaces the held picture
    second.stop({ keepPicture: true });
    video.dispatchEvent(new Event('emptied'));
    expect(video.disableRemotePlayback).toBe(false);

    const third = start(video);
    await vi.waitFor(() => expect(third.onReady).toHaveBeenCalled());
    third.stop();
    expect(video.disableRemotePlayback).toBe(false);
  });

  it('reports nothing once stopped, though a read fails after', async () => {
    let failRead: (error: Error) => void = () => undefined;
    const read = vi.fn(() => new Promise<never>((_, reject) => (failRead = reject)));
    const { video } = setupIphone(() => ({
      ok: true,
      headers: new Headers({ 'X-Playback-Timestamp-Offset': '0' }),
      body: {
        getReader: () => ({ read, cancel: () => Promise.resolve() }),
      } as unknown as ReadableStream<Uint8Array<ArrayBuffer>>,
    }));
    const { onError, stop } = start(video);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    // Failed, then stopped before the failure is heard: the closest the two can come
    failRead(new Error('late'));
    stop();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(onError).not.toHaveBeenCalled();
  });

  it('tries a failed continuation again while the buffer plays on', async () => {
    const { video, state, starts } = setupIphone(request =>
      request === 2 ? { ok: false, json: () => Promise.resolve({ error: 'busy' }) } : undefined
    );
    const { onError, stop } = start(video);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    state.currentTime = 35;
    await vi.waitFor(() => expect(starts).toHaveLength(3), { timeout: 4000 });
    expect(starts[2]).toBe(starts[1]);
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it('gives up when the continuation keeps failing', async () => {
    const { video, state, starts } = setupIphone(request =>
      request > 1 ? { ok: false, json: () => Promise.resolve({ error: 'busy' }) } : undefined
    );
    const { onError, stop } = start(video);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    state.currentTime = 35;
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('busy', false), {
      timeout: 12_000,
    });
    expect(starts.length).toBeLessThan(10);
    stop();
  }, 15_000);
});
