import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type PlushieLook, randomLook, seededRandom } from './look';

const mocks = vi.hoisted(() => ({ draw: vi.fn(), kept: vi.fn(), keep: vi.fn() }));
vi.mock('./drawPlushie', () => ({ drawPlushie: mocks.draw }));
vi.mock('./keptDrawings', () => ({ keptDrawing: mocks.kept, keepDrawing: mocks.keep }));

const look = (name: string): PlushieLook => ({
  ...randomLook(seededRandom('test')),
  color: name,
});

/** The pictures are kept per app run: load the module afresh for each case. */
const setupTest = async () => {
  vi.resetModules();
  return (await import('./picture')).plushiePicture;
};

describe('plushiePicture', () => {
  beforeEach(() => {
    mocks.draw.mockReset().mockResolvedValue(undefined);
    mocks.kept.mockReset().mockResolvedValue(null);
    mocks.keep.mockReset();
  });

  it('draws a look once, however its options are ordered', async () => {
    const plushiePicture = await setupTest();
    const reversed = Object.fromEntries(Object.entries(look('a')).reverse()) as never;
    const [first, second] = await Promise.all([
      plushiePicture(look('a')),
      plushiePicture(reversed),
    ]);
    expect(second).toBe(first);
    expect(mocks.draw).toHaveBeenCalledTimes(1);
  });

  it('shows the one kept from an earlier run instead of drawing it', async () => {
    const plushiePicture = await setupTest();
    const kept = document.createElement('canvas');
    mocks.kept.mockResolvedValueOnce(kept);
    await expect(plushiePicture(look('a'))).resolves.toBe(kept);
    expect(mocks.draw).not.toHaveBeenCalled();
    const drawn = await plushiePicture(look('b'));
    expect(mocks.keep.mock.calls.map(([, canvas]) => canvas)).toEqual([drawn]);
  });

  it('draws one at a time', async () => {
    const plushiePicture = await setupTest();
    let finish: () => void = () => undefined;
    mocks.draw.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
    const first = plushiePicture(look('a'));
    const second = plushiePicture(look('b'));
    await vi.waitFor(() => expect(mocks.draw).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(mocks.draw).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([first, second]);
    expect(mocks.draw).toHaveBeenCalledTimes(2);
  });

  it('tries a failed picture again, and still draws the others', async () => {
    const plushiePicture = await setupTest();
    mocks.draw.mockRejectedValueOnce(new Error('offline'));
    const failed = plushiePicture(look('a'));
    const other = plushiePicture(look('b'));
    await expect(failed).rejects.toThrow('offline');
    await expect(other).resolves.toBeInstanceOf(HTMLCanvasElement);
    await expect(plushiePicture(look('a'))).resolves.toBeInstanceOf(HTMLCanvasElement);
  });

  it('keeps only the latest pictures', async () => {
    const plushiePicture = await setupTest();
    for (let i = 0; i < 25; i++) await plushiePicture(look(`c${i}`));
    await plushiePicture(look('c24'));
    expect(mocks.draw).toHaveBeenCalledTimes(25);
    await plushiePicture(look('c0'));
    expect(mocks.draw).toHaveBeenCalledTimes(26);
  });
});
