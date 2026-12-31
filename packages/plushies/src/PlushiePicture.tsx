import { memo, useEffect, useRef } from 'react';

import type { PlushieLook } from './look';
import { plushiePicture } from './picture';

export interface PlushiePictureProps {
  look: PlushieLook;
  /** The picture shows; until then (or if it cannot be drawn) the canvas is empty. */
  onReady?: () => void;
  /** The look could not be drawn. */
  onError?: () => void;
}

/** A still 2D Plushie filling its container. */
export const PlushiePicture = memo(function PlushiePicture({
  look,
  onReady,
  onError,
}: PlushiePictureProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ onReady, onError });
  useEffect(() => {
    latest.current = { onReady, onError };
  });

  useEffect(() => {
    let current = true;
    // Not the previous look while this one is drawn, or if it cannot be
    if (canvasRef.current) canvasRef.current.width = 0;
    plushiePicture(look)
      .then(picture => {
        const canvas = canvasRef.current;
        if (!current || !canvas) return;
        // Only the pixels shown: a list of profiles would otherwise hold a full picture each
        const shown = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
        canvas.width = canvas.height = Math.min(picture.width, shown || picture.width);
        const context = canvas.getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        context.drawImage(picture, 0, 0, canvas.width, canvas.height);
        latest.current.onReady?.();
      })
      .catch((error: unknown) => {
        console.warn('The Plushie picture could not be drawn', error);
        if (current) latest.current.onError?.();
      });
    return () => {
      current = false;
    };
  }, [look]);

  return (
    <canvas
      ref={canvasRef}
      style={{ display: 'block', width: '100%', height: '100%' }}
      aria-hidden="true"
      data-plushie=""
    />
  );
});
