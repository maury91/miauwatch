import { type CoatJob, type CoatTools, makeCoat, SIZE } from './coat';

/** The atlas comes first, once; then the jobs. */
export type CoatRequest = { atlas: string } | { id: number; job: CoatJob };
export interface CoatReply {
  id: number;
  rgba?: Uint8ClampedArray<ArrayBuffer>;
  error?: string;
}

const scope = self as unknown as {
  onmessage: (event: MessageEvent<CoatRequest>) => void;
  postMessage: (message: CoatReply, transfer?: Transferable[]) => void;
};

async function decode(dataUrl: string) {
  const [head, body] = dataUrl.split(',');
  const bytes = Uint8Array.from(atob(body), letter => letter.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: head.slice(5, head.indexOf(';')) }));
}

let atlas: ReturnType<typeof decode>;
let context: OffscreenCanvasRenderingContext2D | undefined;
const tools: CoatTools = {
  context: () =>
    (context ??= new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true })!),
  atlas: () => atlas,
};

/** One at a time: they share the canvas. */
let queue = Promise.resolve();

scope.onmessage = ({ data }) => {
  if ('atlas' in data) {
    atlas = decode(data.atlas);
    atlas.catch(() => undefined);
    return;
  }
  const { id, job } = data;
  queue = queue.then(async () => {
    try {
      const rgba = await makeCoat(job, tools, () => undefined);
      scope.postMessage({ id, rgba }, [rgba.buffer]);
    } catch (error) {
      scope.postMessage({ id, error: String(error) });
    }
  });
};
