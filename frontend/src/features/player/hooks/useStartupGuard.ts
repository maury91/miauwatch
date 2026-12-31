import type { PlayerMedia } from '@features/player/lib/avplay-media';
import { useEffect, useRef } from 'react';

const CHECK_MS = 1000;
/** Seconds of arriving data that don't open the file before it counts as one the browser can't play. */
export const STARTUP_LIMIT_SECONDS = 30;

/**
 * Some browsers (Safari with Matroska) load a file they can't open without ever reporting an
 * error. This calls `onStuck`, once per playback, when a directly played file still has no
 * metadata after `STARTUP_LIMIT_SECONDS` in which data arrived, or in which the browser stopped
 * asking for it though playback was requested. Waiting for a slow download doesn't count, nor
 * does a browser that loads nothing until the viewer presses Play.
 */
export function useStartupGuard(
  playbackId: string | undefined,
  media: PlayerMedia | null,
  enabled: boolean,
  onStuck: () => void
): void {
  const stuck = useRef(onStuck);
  stuck.current = onStuck;
  useEffect(() => {
    if (!enabled || !playbackId || !(media instanceof HTMLVideoElement)) return;
    let seconds = 0;
    let arrived = false;
    const onProgress = () => {
      arrived = true;
    };
    const timer = setInterval(() => {
      if (media.readyState >= HTMLMediaElement.HAVE_METADATA || media.error) {
        stop();
        return;
      }
      const gaveUp = !media.paused && media.networkState === HTMLMediaElement.NETWORK_IDLE;
      if (arrived || gaveUp) seconds += 1;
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
