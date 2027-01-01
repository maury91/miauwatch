import type { PlayerMedia } from '@features/player/lib/avplay-media';
import { useEffect, useRef } from 'react';

const CHECK_MS = 1000;
/** Seconds of evidence (see `useStartupGuard`) before the file counts as one the browser can't play. */
export const STARTUP_LIMIT_SECONDS = 30;

/**
 * Some browsers (Safari with Matroska) load a file they can't open without ever reporting an
 * error. This calls `onStuck`, once per playback, when a directly played file still has no
 * metadata after `STARTUP_LIMIT_SECONDS` in which the browser stopped asking for data though
 * playback was requested, or in which data arrived and `opensByNow` was true. Arriving data alone
 * proves nothing: the header may be at the end of a slow download. Nor does a browser that loads
 * nothing until the viewer presses Play.
 *
 * Measured on iOS 27.3 with a large Matroska file: Safari never goes idle, it keeps loading
 * (`networkState` 2, steady `progress`) with no metadata and no error until the file ends. An
 * element on autoplay stays `paused` until it can play, so `paused` doesn't tell whether playback
 * was requested.
 *
 * `opensByNow`: the server couldn't tell the file's format, and has the parts a browser needs to
 * open it (its whole start and end).
 */
export function useStartupGuard(
  playbackId: string | undefined,
  media: PlayerMedia | null,
  enabled: boolean,
  opensByNow: boolean,
  onStuck: () => void
): void {
  const stuck = useRef(onStuck);
  stuck.current = onStuck;
  const conclusive = useRef(opensByNow);
  conclusive.current = opensByNow;
  useEffect(() => {
    if (!enabled || !playbackId || !(media instanceof HTMLVideoElement)) return;
    let seconds = 0;
    let arrived = false;
    let received = false;
    const onProgress = () => {
      arrived = true;
      received = true;
    };
    const timer = setInterval(() => {
      if (media.readyState >= HTMLMediaElement.HAVE_METADATA || media.error) {
        stop();
        return;
      }
      const requested = !media.paused || (media.autoplay && received);
      const gaveUp = requested && media.networkState === HTMLMediaElement.NETWORK_IDLE;
      if ((arrived && conclusive.current) || gaveUp) seconds += 1;
      arrived = false;
      if (seconds < STARTUP_LIMIT_SECONDS) return;
      stop();
      stuck.current();
    }, CHECK_MS);
    const stop = () => {
      clearInterval(timer);
      media.removeEventListener('progress', onProgress);
    };
    media.addEventListener('progress', onProgress);
    return stop;
  }, [enabled, media, playbackId]);
}
