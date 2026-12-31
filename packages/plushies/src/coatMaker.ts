import { type CoatJob, type CoatTools, makeCoat, type Pace, SIZE } from './coat';
import type { CoatReply } from './coat.worker';
// Both inlined: the TV app runs from local files, which may not start a worker from another file
// nor let a canvas read the pixels of a picture.
import CoatWorker from './coat.worker?worker&inline';
import fabrics from './fabrics.webp?inline';

/** How long the work may hold the page before letting it handle keys and paint. */
const SLICE_MS = 12;
function pacer(): Pace {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return;
    return new Promise(resolve =>
      setTimeout(() => {
        since = performance.now();
        resolve();
      })
    );
  };
}

interface Waiting {
  resolve: (rgba: Uint8ClampedArray<ArrayBuffer>) => void;
  reject: (error: unknown) => void;
}
const waiting = new Map<number, Waiting>();
let jobs = 0;
/** Undefined until first used, null where workers do not run. */
let worker: Worker | null | undefined;

function giveUpWorker(error: unknown) {
  worker?.terminate();
  worker = null;
  for (const { reject } of waiting.values()) reject(error);
  waiting.clear();
}

function startWorker() {
  try {
    worker = new CoatWorker();
    worker.onmessage = ({ data: { id, rgba, error } }: MessageEvent<CoatReply>) => {
      if (rgba) waiting.get(id)?.resolve(rgba);
      // It would fail every time: no canvas in workers, for one
      else giveUpWorker(error);
      waiting.delete(id);
    };
    worker.onerror = giveUpWorker;
    worker.postMessage({ atlas: fabrics });
  } catch (error) {
    giveUpWorker(error);
  }
}

let context: CanvasRenderingContext2D | undefined;
let atlas: Promise<HTMLImageElement> | undefined;
const pageTools: CoatTools = {
  context: () => {
    if (!context) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIZE;
      context = canvas.getContext('2d', { willReadFrequently: true })!;
    }
    return context;
  },
  atlas: () => {
    if (!atlas) {
      const image = new Image();
      image.src = fabrics;
      atlas = image.decode().then(() => image);
    }
    return atlas;
  },
};

/**
 * Draws a body covered in its fabric and returns its pixels: in a worker, so the page stays
 * free, or in short steps on the page where workers cannot.
 */
export async function coatFor(job: CoatJob): Promise<Uint8ClampedArray<ArrayBuffer>> {
  if (worker === undefined) startWorker();
  if (worker) {
    const id = jobs++;
    try {
      return await new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker!.postMessage({ id, job });
      });
    } catch (error) {
      console.warn('Drawing Plushies without a worker', error);
    }
  }
  return makeCoat(job, pageTools, pacer());
}
