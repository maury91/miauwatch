import { memo, useEffect, useRef } from 'react';

import type { PlushieLook } from './look';
import { plushiePicture } from './picture';

export interface PlushiePictureProps {
  look: PlushieLook;
  /** The picture shows; until then (or if it cannot be drawn) the canvas is empty. */
  onReady?: () => void;
}

/** A still 2D Plushie filling its container. */
export const PlushiePicture = memo(function PlushiePicture({ look, onReady }: PlushiePictureProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current = onReady;
  });

  useEffect(() => {
    let current = true;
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
        onReadyRef.current?.();
      })
      .catch((error: unknown) => {
        console.warn('The Plushie picture could not be drawn', error);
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
