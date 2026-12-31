import { memo, useCallback, useEffect, useRef } from 'react';

import type { PlushieLook } from './look';
import type { PlushieStage } from './plushieStage';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface PlushieLiveProps {
  look: PlushieLook;
  /** Blink, breathe and, now and then, hop or glance around on its own. */
  animated?: boolean;
  /** Each change makes the Plushie hop (e.g. when its card is focused). */
  hopSignal?: number;
  /** Keep the drawing on the device, to show it at once in the next run. */
  keep?: boolean;
  className?: string;
  /** The Plushie has drawn its first frame. */
  onReady?: () => void;
  /** The look could not be drawn: nothing shows until another one is. */
  onError?: () => void;
}

/** A moving Plushie, filling its container. */
export const PlushieLive = memo(function PlushieLive({
  look,
  animated = false,
  hopSignal = 0,
  keep = false,
  className,
  onReady,
  onError,
}: PlushieLiveProps) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<PlushieStage | null>(null);
  const drawing = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const hopDue = useRef(false);
  const latest = useRef({ animated, keep, onReady, onError });
  useEffect(() => {
    latest.current = { animated, keep, onReady, onError };
  });

  const move = useCallback(() => {
    const current = stage.current;
    if (!current) return;
    const still = prefersReducedMotion();
    current.idle(latest.current.animated && !still);
    // A hop asked for along with a new look waits for it
    if (!hopDue.current || pending.current) return;
    hopDue.current = false;
    if (!still) current.hop();
  }, []);

  useEffect(
    () => () => {
      stage.current?.dispose();
      stage.current = null;
    },
    []
  );

  useEffect(() => {
    let current = true;
    pending.current++;
    // One at a time, skipping looks replaced before their turn: a slow device would otherwise
    // still be drawing every step of a quick series of changes.
    drawing.current = drawing.current
      .then(async () => {
        if (!current) return;
        const [{ plushieLayers }, { plushieStage }] = await Promise.all([
          import('./drawPlushie'),
          import('./plushieStage'),
        ]);
        const layers = plushieLayers(look);
        if (!host.current) return;
        stage.current ??= plushieStage(host.current, { keep: latest.current.keep });
        await stage.current.prepare(layers);
        // Replaced, or gone, while it was drawn
        if (!current || !stage.current) return;
        stage.current.show(layers);
        host.current.style.visibility = '';
        latest.current.onReady?.();
      })
      .catch((error: unknown) => {
        if (!current) return;
        console.warn('The Plushie could not be drawn', error);
        // Not the previous look in its place
        if (host.current) host.current.style.visibility = 'hidden';
        latest.current.onError?.();
      })
      .finally(() => {
        pending.current--;
        move();
      });
    return () => {
      current = false;
    };
  }, [look, move]);

  useEffect(() => {
    hopDue.current = hopSignal > 0;
    move();
  }, [hopSignal, move]);

  useEffect(move, [animated, move]);

  return (
    <div
      ref={host}
      className={className}
      style={{ position: 'relative', width: '100%', height: '100%' }}
      aria-hidden="true"
      data-plushie=""
    />
  );
});
