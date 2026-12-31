/**
 * Finished drawings, kept on the device between runs: working a Plushie out takes a TV seconds,
 * loading it does not. Everything here may fail or be missing: the Plushie is then drawn afresh.
 */

/** Changes with anything that changes how Plushies are drawn (../vite.mjs). */
const DRAWING: string = import.meta.env['VITE_PLUSHIE_DRAWING'] ?? '';
const STORE = 'drawings';
/** A profile takes about eight, most of them small. */
const MAX_DRAWINGS = 160;
/** Longer than this and drawing may well be quicker. */
const PATIENCE_MS = 1500;
/** Kept once the page has settled, one at a time. */
const SETTLE_MS = 3000;

interface Kept {
  key: string;
  at: number;
  picture: Blob;
}

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

let database: Promise<IDBDatabase | null> | undefined;
function open(): Promise<IDBDatabase | null> {
  database ??= (async () => {
    // While developing, drawings change without the app being built
    if (import.meta.env.DEV || !DRAWING || typeof indexedDB === 'undefined') return null;
    const request = indexedDB.open('miauwatch-plushies', 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('at', 'at');
    return result(request);
  })().catch(() => null);
  return database;
}

const fullKey = (key: string) => `${DRAWING} ${key}`;

async function load(key: string): Promise<HTMLCanvasElement | null> {
  const db = await open();
  if (!db) return null;
  const kept: Kept | undefined = await result(
    db.transaction(STORE).objectStore(STORE).get(fullKey(key))
  );
  if (!kept) return null;
  const bitmap = await createImageBitmap(kept.picture);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

/** The drawing kept under `key`, or null to draw it. */
export function keptDrawing(key: string): Promise<HTMLCanvasElement | null> {
  return Promise.race([
    load(key).catch(() => null),
    new Promise<null>(resolve => setTimeout(() => resolve(null), PATIENCE_MS)),
  ]);
}

async function save(key: string, canvas: HTMLCanvasElement) {
  const db = await open();
  if (!db) return;
  // Throws where pictures from the app's local files may not be read back
  const picture = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
  if (!picture) return;
  const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
  const kept: Kept = { key: fullKey(key), at: Date.now(), picture };
  store.put(kept);
  // The oldest go first, those of earlier versions among them
  let extra = (await result(store.count())) - MAX_DRAWINGS;
  if (extra <= 0) return;
  const oldest = store.index('at').openCursor();
  oldest.onsuccess = () => {
    if (!oldest.result || extra-- <= 0) return;
    oldest.result.delete();
    oldest.result.continue();
  };
}

let saving: Promise<unknown> = Promise.resolve();
/** Keeps a finished drawing, in a while. */
export function keepDrawing(key: string, canvas: HTMLCanvasElement) {
  const settled = new Promise(resolve => setTimeout(resolve, SETTLE_MS));
  saving = Promise.all([saving, settled])
    .then(() => save(key, canvas))
    .catch(() => undefined);
}
