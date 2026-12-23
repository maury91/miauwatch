import type { BetterVideoOffer } from '@miauwatch/backend';
import { useEffect, useRef, useState } from 'react';

/**
 * Switches to a better picture the backend found for this playback (realtime `better-video`):
 * another source with this audio on it, its own or synced. Once per playback, and not while
 * `blocked` (an end-of-title countdown is running). An offer that no longer `fits` (the viewer
 * moved elsewhere, paused, or changed the audio) is let go; the backend may make another. True from the switch until the new playback is ready.
 */
export function useBetterVideoSwitch(
  playbackId: string | null,
  ready: boolean,
  offer: BetterVideoOffer | null,
  blocked: boolean,
  fits: (offer: BetterVideoOffer) => boolean,
  play: (offer: BetterVideoOffer) => void
): boolean {
  /** The playback switched away from, until its replacement is ready. */
  const [switchedFrom, setSwitchedFrom] = useState<string | null>(null);
  const handled = useRef<string | null>(null);
  const playRef = useRef(play);
  playRef.current = play;
  const fitsRef = useRef(fits);
  fitsRef.current = fits;
  const declined = useRef<BetterVideoOffer | null>(null);

  useEffect(() => {
    if (!offer || !playbackId || handled.current === playbackId) return;
    if (declined.current === offer) return;
    if (blocked) {
      handled.current = playbackId;
      return;
    }
    if (!ready) return;
    if (!fitsRef.current(offer)) {
      declined.current = offer;
      return;
    }
    handled.current = playbackId;
    setSwitchedFrom(playbackId);
    playRef.current(offer);
  }, [offer, playbackId, blocked, ready]);

  const settled = switchedFrom !== null && !!playbackId && playbackId !== switchedFrom && ready;
  useEffect(() => {
    if (settled) setSwitchedFrom(null);
  }, [settled]);

  return switchedFrom !== null && !settled;
}
