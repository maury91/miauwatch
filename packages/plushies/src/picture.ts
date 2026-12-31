import { keepDrawing, keptDrawing } from './keptDrawings';
import type { PlushieLook } from './look';

const PICTURE_SIZE = 512;
/** Each picture kept is about 1 MB of pixels. */
const MAX_PICTURES = 24;

const pictures = new Map<string, Promise<HTMLCanvasElement>>();
let queue: Promise<unknown> = Promise.resolve();

async function draw(look: PlushieLook, key: string): Promise<HTMLCanvasElement> {
  const kept = await keptDrawing(key);
  if (kept) return kept;
  // Loaded on first use: the fabrics are a large part of it
  const { drawPlushie } = await import('./drawPlushie');
  // Drawing one takes a few frames on a slow device: let the page work in between
  await new Promise(resolve => setTimeout(resolve));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PICTURE_SIZE;
  await drawPlushie(canvas, look);
  keepDrawing(key, canvas);
  return canvas;
}

/**
 * The still 2D picture of a look, drawn on this device without WebGL. Drawn one at a time, and
 * the latest are kept. Rejects when it cannot be drawn; asking again then tries again.
 */
export function plushiePicture(look: PlushieLook): Promise<HTMLCanvasElement> {
  const key = JSON.stringify(Object.entries(look).sort(([a], [b]) => (a < b ? -1 : 1)));
  const known = pictures.get(key);
  if (known) {
    pictures.delete(key);
    pictures.set(key, known);
    return known;
  }
  const picture = queue.then(() => draw(look, key));
  queue = picture.catch(() => undefined);
  pictures.set(key, picture);
  picture.catch(() => {
    if (pictures.get(key) === picture) pictures.delete(key);
  });
  if (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value!);
  return picture;
}
