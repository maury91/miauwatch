import { API_CREDENTIALS } from '@shared/config/constants';
import { t } from '@shared/i18n';

import { mediaSourceClass, usesAppleMedia, wantsNoMedia } from './media-source';

interface AudioPlaybackOptions {
  video: HTMLVideoElement;
  url: string;
  mimeType: string;
  durationSeconds: number;
  startSeconds: number;
  autoplay: boolean;
  audioTrackIndex?: number;
  copyAudio?: boolean;
  transcodeVideo?: boolean;
  onReady: () => void;
  /** `unsupported`: this browser can't play the stream's format, so asking again won't help. */
  onError: (message: string, unsupported: boolean) => void;
  /** Each time the stall watchdog moves the playhead, for diagnostics. */
  onRecovery?: (event: StallRecoveryEvent) => void;
}

/** A playhead move by the stall watchdog: `from` where it was, `to` where it went. */
export interface StallRecoveryEvent {
  /** Over a small gap before it was reached, in place after a stall, or after a frozen picture. */
  kind: 'gap-jump' | 'stall-seek' | 'frozen-seek';
  from: number;
  to: number;
  /** The buffered ranges at the time, as [start, end] pairs. */
  buffered: Array<[number, number]>;
  /** The element's decoded-frame count, when it reports one (frozen-picture detection uses it). */
  decodedFrames?: number;
}

/** The browser can't play the stream's format: the same stream would fail again. */
class UnsupportedFormatError extends Error {}

function aborted() {
  return new DOMException('Playback cancelled', 'AbortError');
}

function updateBuffer(buffer: SourceBuffer, signal: AbortSignal, operation: () => void) {
  return new Promise<void>((resolve, reject) => {
    const clean = () => {
      buffer.removeEventListener('updateend', complete);
      buffer.removeEventListener('error', failed);
      signal.removeEventListener('abort', cancel);
    };
    const complete = () => {
      clean();
      resolve();
    };
    const failed = () => {
      clean();
      reject(new UnsupportedFormatError('Converted audio could not be decoded.'));
    };
    const cancel = () => {
      clean();
      reject(aborted());
    };
    if (signal.aborted) {
      reject(aborted());
      return;
    }
    buffer.addEventListener('updateend', complete, { once: true });
    buffer.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      operation();
    } catch (error) {
      clean();
      reject(error);
    }
  });
}

function waitForConsumption(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 250);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

/** Seconds kept buffered behind the playhead; older media is evicted to make room. */
const KEEP_BEHIND_SECONDS = 30;
/** Seconds read ahead of the playhead before the network read pauses. */
export const MAX_AHEAD_SECONDS = 60;
/** The ahead limit never shrinks below this, even on high-bitrate files. */
export const MIN_AHEAD_SECONDS = 10;

/**
 * Where the browser downloads a response whether or not it is read (Safari): seconds ahead at
 * which the request is ended. A new one continues from there once half of it has played.
 */
export const REQUEST_AHEAD_SECONDS = 40;
/** The same, while Safari asks for no more media. */
const REQUEST_AHEAD_UNWANTED_SECONDS = 20;
/** How far before the end of the buffer a new request starts, so no gap is left between them. */
const REQUEST_OVERLAP_SECONDS = 0.5;
/** Requests that may fail in a row, or find the buffer full with no playback, before giving up. */
const MAX_REQUEST_FAILURES = 5;

function isQuotaExceeded(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'QuotaExceededError';
}

function secondsAhead(buffer: SourceBuffer, video: HTMLVideoElement): number {
  return buffer.buffered.length
    ? buffer.buffered.end(buffer.buffered.length - 1) - video.currentTime
    : 0;
}

/** Waits in a row (about 10 s), with neither the playhead nor the buffer start moving, before giving up. */
export const MAX_STALLED_RETRIES = 40;

function bufferStart(buffer: SourceBuffer): number {
  return buffer.buffered.length ? buffer.buffered.start(0) : 0;
}

/** How often the stall watchdog checks the playhead. */
export const STALL_CHECK_MS = 250;
/** Checks in a row without progress before the watchdog intervenes (about 1 s). */
export const STALL_CHECKS = 4;
/**
 * Checks in a row with the playhead moving but no new decoded frame before the picture counts as
 * frozen (5 s). Tizen 5.5 updates `totalVideoFrames` in batches of about 48 frames (2 s at 24 fps),
 * so a shorter wait seeks a picture that is playing fine.
 */
export const FROZEN_CHECKS = 20;
/** Media needed past the playhead before a nudge is worth it; less is ordinary buffering. */
const NUDGE_MIN_AHEAD_SECONDS = 0.5;
/** How far a nudge moves the playhead. */
const NUDGE_SECONDS = 0.1;
/** Gaps up to this long are jumped before the playhead reaches them. */
export const MAX_GAP_SECONDS = 1;
/** How close to a gap the playhead must be before the jump is scheduled. */
const GAP_LOOKAHEAD_SECONDS = 0.5;
/** The jump happens this long before the gap, so no frame is shown from its edge. */
const GAP_LEAD_SECONDS = 0.05;

/**
 * Where to move a stalled playhead, or undefined when it is waiting for media that has not
 * arrived. In a gap: jump to the next buffered range. Inside a range with media ahead: nudge
 * forward. At the end of the buffer: nothing to do.
 */
export function stallRecoveryTime(buffered: TimeRanges, currentTime: number): number | undefined {
  for (let range = 0; range < buffered.length; range++) {
    const start = buffered.start(range);
    const end = buffered.end(range);
    if (currentTime < start) return start + 0.01;
    // Stuck just before a gap: the next range (if any) is the target.
    if (currentTime < end && end - currentTime > NUDGE_MIN_AHEAD_SECONDS) {
      return currentTime + NUDGE_SECONDS;
    }
  }
  return undefined;
}

/** A small gap just ahead of the playhead: where it starts and where to jump to. */
export function upcomingGap(
  buffered: TimeRanges,
  currentTime: number
): { at: number; to: number } | undefined {
  for (let range = 0; range < buffered.length - 1; range++) {
    const end = buffered.end(range);
    if (currentTime < buffered.start(range) || currentTime >= end) continue;
    const next = buffered.start(range + 1);
    if (end - currentTime > GAP_LOOKAHEAD_SECONDS || next - end > MAX_GAP_SECONDS) return undefined;
    return { at: end, to: next + 0.01 };
  }
  return undefined;
}

/**
 * Keeps playback going over small gaps in the buffered video. Open-GOP encodes (x265's default)
 * have 2-3 leading frames per keyframe that are shown before it but decoded after it; Chrome
 * starts the keyframe's buffered range at the keyframe, so those frames often appear as a gap
 * just before it. Chrome's video freezes there while audio plays on, then the whole element
 * stalls a few seconds later; only a seek recovers it. So the
 * watchdog jumps a small gap just before the playhead reaches it, and as a fallback re-seeks
 * when the playhead stops with media buffered ahead (see stallRecoveryTime) or when it moves
 * but no video frame has been decoded for about 5 s.
 */
export function watchForStalls(
  video: HTMLVideoElement,
  signal: AbortSignal,
  onRecovery?: (event: StallRecoveryEvent) => void
): void {
  const frames = () => video.getVideoPlaybackQuality?.().totalVideoFrames;
  let lastTime = video.currentTime;
  let lastFrames = frames();
  let stalled = 0;
  let frozen = 0;
  let jump: ReturnType<typeof setTimeout> | undefined;
  const seek = (time: number, kind: StallRecoveryEvent['kind']) => {
    stalled = 0;
    frozen = 0;
    const from = video.currentTime;
    video.currentTime = time;
    if (!onRecovery) return;
    const buffered: StallRecoveryEvent['buffered'] = [];
    for (let range = 0; range < video.buffered.length; range++)
      buffered.push([video.buffered.start(range), video.buffered.end(range)]);
    onRecovery({ kind, from, to: time, buffered, decodedFrames: frames() });
  };
  const timer = setInterval(() => {
    const time = video.currentTime;
    const decoded = frames();
    const idle = video.paused || video.seeking || video.ended;
    const moved = time !== lastTime;
    const decodedMore = decoded === undefined || decoded !== lastFrames;
    lastTime = time;
    lastFrames = decoded;
    if (idle) {
      stalled = 0;
      frozen = 0;
      return;
    }

    const gap = jump === undefined ? upcomingGap(video.buffered, time) : undefined;
    if (gap) {
      const delay = Math.max(0, (gap.at - time - GAP_LEAD_SECONDS) / (video.playbackRate || 1));
      jump = setTimeout(() => {
        jump = undefined;
        // Skip only if nothing (a seek, a pause, new media filling the gap) changed the plan.
        const still = upcomingGap(video.buffered, video.currentTime);
        if (!video.paused && !video.seeking && still?.to === gap.to) seek(gap.to, 'gap-jump');
      }, delay * 1000);
    }

    stalled = moved ? 0 : stalled + 1;
    // A hidden tab may stop decoding video while audio plays on; that is not a frozen picture.
    const hidden = typeof document !== 'undefined' && document.hidden;
    frozen = moved && !decodedMore && !hidden ? frozen + 1 : 0;
    if (stalled >= STALL_CHECKS) {
      stalled = 0;
      const target = stallRecoveryTime(video.buffered, time);
      if (target !== undefined) seek(target, 'stall-seek');
    } else if (frozen >= FROZEN_CHECKS) {
      // Audio is playing but the picture is not: seeking in place restarts the video decoder.
      seek(time, 'frozen-seek');
    }
  }, STALL_CHECK_MS);
  signal.addEventListener(
    'abort',
    () => {
      clearInterval(timer);
      clearTimeout(jump);
    },
    { once: true }
  );
}

/** Shared between appends: the ahead limit shrinks when the browser's byte quota is hit. */
export interface BufferBudget {
  maxAheadSeconds: number;
}

/**
 * Append a chunk, making room when the browser's media buffer is full. The buffer limit is in
 * bytes (about 150 MB of video in Chrome) while reading ahead is limited in seconds, so on a
 * high-bitrate file even MAX_AHEAD_SECONDS can overflow it. On QuotaExceededError: lower the
 * ahead limit to what fit, wait for playback to consume, and retry; the browser evicts what is
 * behind the playhead on each append. Nothing is removed here: SourceBuffer.remove() extends the
 * removal to the next keyframe, so removing up to just behind the playhead also deletes the frames
 * being played and stalls playback for good. Before playback starts there is nothing to consume,
 * so the error stands. While paused it waits for playback to resume; if playback runs but neither
 * the playhead nor the buffer start moves for MAX_STALLED_RETRIES waits in a row, the buffer will
 * never drain and the error is reported.
 */
export async function appendWithinQuota(
  buffer: SourceBuffer,
  video: HTMLVideoElement,
  bytes: ArrayBuffer,
  signal: AbortSignal,
  budget: BufferBudget,
  playing: boolean
): Promise<void> {
  let stalled = 0;
  let lastTime = video.currentTime;
  let lastStart = bufferStart(buffer);
  for (;;) {
    try {
      await updateBuffer(buffer, signal, () => buffer.appendBuffer(bytes));
      return;
    } catch (error) {
      if (!playing || !isQuotaExceeded(error)) throw error;
    }
    budget.maxAheadSeconds = Math.max(
      MIN_AHEAD_SECONDS,
      Math.min(budget.maxAheadSeconds, secondsAhead(buffer, video)) * 0.75
    );
    // Always let playback move on once, so a retry has something new to evict.
    do {
      await waitForConsumption(signal);
      if (video.paused) continue;
      // A seek also counts as progress: it moves the playhead and frees what is behind it.
      const progressed = video.currentTime !== lastTime || bufferStart(buffer) !== lastStart;
      stalled = progressed ? 0 : stalled + 1;
      if (stalled >= MAX_STALLED_RETRIES) {
        throw new Error('The media buffer is full and playback is not advancing. Retry playback.');
      }
      lastTime = video.currentTime;
      lastStart = bufferStart(buffer);
    } while (video.paused || secondsAhead(buffer, video) > budget.maxAheadSeconds);
  }
}

/**
 * Elements whose remote playback (AirPlay) is off for a managed source: what it was before, and
 * the playback that needs it off now.
 */
const remotePlaybackOff = new WeakMap<HTMLVideoElement, { before: boolean; owner: object }>();

function turnRemotePlaybackOff(video: HTMLVideoElement, owner: object) {
  const before = remotePlaybackOff.get(video)?.before ?? video.disableRemotePlayback;
  remotePlaybackOff.set(video, { before, owner });
  video.disableRemotePlayback = true;
}

/** Puts it back once the owner's source is off the element, unless another playback took over. */
function restoreRemotePlayback(video: HTMLVideoElement, owner: object) {
  const off = remotePlaybackOff.get(video);
  if (off?.owner !== owner) return;
  remotePlaybackOff.delete(video);
  video.disableRemotePlayback = off.before;
}

/**
 * Stops converted audio. With `keepPicture` the element is paused on its last frame instead of
 * emptied, so it can stay on screen while another player takes over.
 */
export type StopAudioPlayback = (options?: { keepPicture?: boolean }) => void;

/** Native MSE keeps a sparse, full-movie timeline while FFmpeg restarts on each seek. */
export function startAudioPlayback(options: AudioPlaybackOptions): StopAudioPlayback {
  const { video, mimeType, durationSeconds, startSeconds, autoplay, onReady, onError } = options;
  const controller = new AbortController();
  const { signal } = controller;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let objectUrl: string | undefined;

  let positioned = false;
  const run = async () => {
    const MediaSourceClass = mediaSourceClass();
    if (!MediaSourceClass?.isTypeSupported(mimeType))
      throw new UnsupportedFormatError(t('player.failure.unsupportedFormat'));
    video.pause();
    // Apple's managed source never opens while the element could be sent to another device
    if (typeof MediaSource === 'undefined') turnRemotePlaybackOff(video, controller);
    const media = new MediaSourceClass();
    objectUrl = URL.createObjectURL(media);
    const opened = new Promise<void>((resolve, reject) => {
      const clean = () => {
        media.removeEventListener('sourceopen', open);
        signal.removeEventListener('abort', cancel);
      };
      const open = () => {
        clean();
        resolve();
      };
      const cancel = () => {
        clean();
        reject(aborted());
      };
      media.addEventListener('sourceopen', open, { once: true });
      signal.addEventListener('abort', cancel, { once: true });
    });
    video.src = objectUrl;
    await opened;
    if (signal.aborted) throw aborted();
    media.duration = durationSeconds;
    const buffer = media.addSourceBuffer(mimeType);
    // Safari downloads all of a response it isn't asked to read, a whole film into memory, and
    // stops responding: there, each request is ended once enough is buffered.
    const endsRequests = usesAppleMedia(video);
    const budget: BufferBudget = {
      maxAheadSeconds: endsRequests ? REQUEST_AHEAD_SECONDS : MAX_AHEAD_SECONDS,
    };
    const aheadLimit = () =>
      wantsNoMedia(media)
        ? Math.min(REQUEST_AHEAD_UNWANTED_SECONDS, budget.maxAheadSeconds)
        : budget.maxAheadSeconds;

    /** Buffer the stream from a time: true at the film's end, false once the request was ended. */
    const readFrom = async (from: number): Promise<boolean> => {
      const request = new AbortController();
      const cancelRequest = () => request.abort();
      signal.addEventListener('abort', cancelRequest, { once: true });
      try {
        const url = new URL(options.url, window.location.href);
        url.searchParams.set('start', String(from));
        if (options.audioTrackIndex !== undefined)
          url.searchParams.set('audioTrack', String(options.audioTrackIndex));
        url.searchParams.set('audioCopy', String(options.copyAudio === true));
        if (options.transcodeVideo) url.searchParams.set('transcodeVideo', 'true');
        const response = await fetch(url, {
          signal: request.signal,
          credentials: API_CREDENTIALS,
        });
        if (!response.ok || !response.body) {
          const failure = (await response.json().catch(() => null)) as { error?: unknown } | null;
          throw new Error(
            typeof failure?.error === 'string' ? failure.error : t('player.audioConversionFailed')
          );
        }
        const offsetHeader = response.headers.get('X-Playback-Timestamp-Offset');
        const offset = offsetHeader === null ? NaN : Number(offsetHeader);
        if (!Number.isFinite(offset))
          throw new Error('Converted audio has no usable playback timeline.');
        // The request before may have ended in the middle of a segment
        if (positioned) buffer.abort();
        buffer.timestampOffset = offset;
        reader = response.body.getReader();
        while (!signal.aborted) {
          if (endsRequests && positioned && secondsAhead(buffer, video) > aheadLimit())
            return false;
          // Limit media-buffer memory and stop pulling the network when paused with a full buffer.
          while (
            !endsRequests &&
            positioned &&
            secondsAhead(buffer, video) > budget.maxAheadSeconds
          ) {
            await waitForConsumption(signal);
          }
          const next = await reader.read();
          if (next.done) return true;
          if (
            positioned &&
            video.currentTime > KEEP_BEHIND_SECONDS &&
            buffer.buffered.length &&
            buffer.buffered.start(0) < video.currentTime - KEEP_BEHIND_SECONDS
          ) {
            await updateBuffer(buffer, signal, () =>
              buffer.remove(0, video.currentTime - KEEP_BEHIND_SECONDS)
            );
          }
          const bytes = new Uint8Array(next.value).buffer;
          if (endsRequests) {
            try {
              await updateBuffer(buffer, signal, () => buffer.appendBuffer(bytes));
            } catch (error) {
              if (!positioned || !isQuotaExceeded(error)) throw error;
              budget.maxAheadSeconds = Math.max(
                MIN_AHEAD_SECONDS,
                Math.min(budget.maxAheadSeconds, secondsAhead(buffer, video)) * 0.75
              );
              return false;
            }
          } else await appendWithinQuota(buffer, video, bytes, signal, budget, positioned);
          if (!positioned) {
            for (let range = 0; range < buffer.buffered.length; range++) {
              const beginning = buffer.buffered.start(range);
              const end = buffer.buffered.end(range);
              // Initial codec delay can put the first frame a few milliseconds after zero.
              const position = Math.max(startSeconds, beginning);
              if (beginning <= startSeconds + 0.15 && end > position) {
                video.currentTime = position;
                positioned = true;
                watchForStalls(video, signal, options.onRecovery);
                onReady();
                if (autoplay) void video.play().catch(() => undefined);
                break;
              }
            }
          }
        }
        throw aborted();
      } finally {
        signal.removeEventListener('abort', cancelRequest);
        // Also drops what was downloaded and not read
        request.abort();
      }
    };

    let from = startSeconds;
    let failures = 0;
    let requestedUpTo = 0;
    for (;;) {
      try {
        if (await readFrom(from)) break;
      } catch (error) {
        // What is buffered plays on while the next request is tried again
        if (
          signal.aborted ||
          !endsRequests ||
          !positioned ||
          error instanceof UnsupportedFormatError ||
          failures >= MAX_REQUEST_FAILURES
        )
          throw error;
        for (let wait = 0; wait < 4; wait++) await waitForConsumption(signal);
      }
      const resumeAt = aheadLimit() / 2;
      do await waitForConsumption(signal);
      while (video.paused || secondsAhead(buffer, video) > resumeAt);
      const end = video.currentTime + Math.max(0, secondsAhead(buffer, video));
      // A request that added nothing: it failed, or the buffer is full and isn't being played
      failures = end > requestedUpTo + 0.1 ? 0 : failures + 1;
      if (failures > MAX_REQUEST_FAILURES)
        throw new Error('The media buffer is full and playback is not advancing. Retry playback.');
      requestedUpTo = end;
      from = Math.min(
        Math.max(video.currentTime, end - REQUEST_OVERLAP_SECONDS),
        Math.max(0, durationSeconds - 1)
      );
    }
    if (signal.aborted) throw aborted();
    if (!positioned)
      throw new Error('The selected source could not provide the requested playback position.');
    if (media.readyState === 'open') {
      media.endOfStream();
    }
  };
  void run().catch(error => {
    if (!signal.aborted)
      onError(
        error instanceof Error ? error.message : t('player.audioFailed'),
        // A stream that already played is one the browser can play
        !positioned && error instanceof UnsupportedFormatError
      );
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  });
  return ({ keepPicture = false } = {}) => {
    controller.abort();
    void reader?.cancel().catch(() => undefined);
    if (keepPicture) video.pause();
    if (objectUrl) {
      if (!keepPicture && video.getAttribute('src') === objectUrl) {
        video.removeAttribute('src');
        video.load();
      }
      URL.revokeObjectURL(objectUrl);
    }
    // A held picture keeps the managed source attached until another file is loaded
    if (keepPicture)
      video.addEventListener('emptied', () => restoreRemotePlayback(video, controller), {
        once: true,
      });
    else restoreRemotePlayback(video, controller);
  };
}
