import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { lookFor } from './look';
import { PlushiePicture } from './PlushiePicture';

const mocks = vi.hoisted(() => ({ plushiePicture: vi.fn() }));
vi.mock('./picture', () => ({ plushiePicture: mocks.plushiePicture }));

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

/** Shows one look, then asks for another, whose drawing the test settles. */
const setupTest = async () => {
  const onReady = vi.fn(),
    onError = vi.fn();
  const show = (id: string) => (
    <PlushiePicture look={lookFor(null, id)} onReady={onReady} onError={onError} />
  );
  mocks.plushiePicture.mockResolvedValueOnce(document.createElement('canvas'));
  const { container, rerender } = render(show('user-1'));
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const canvas = container.querySelector('canvas')!;
  expect(canvas.width).toBeGreaterThan(0);

  let finish!: (canvas: HTMLCanvasElement) => void, fail!: (error: Error) => void;
  mocks.plushiePicture.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    })
  );
  rerender(show('user-2'));
  return { canvas, onReady, onError, finish, fail };
};

it('is empty while the next look is drawn', async () => {
  const { canvas, onReady, finish } = await setupTest();
  expect(canvas.width).toBe(0);
  await act(async () => finish(document.createElement('canvas')));
  expect(canvas.width).toBeGreaterThan(0);
  expect(onReady).toHaveBeenCalledTimes(2);
});

it('stays empty when the next look cannot be drawn', async () => {
  const { canvas, onError, fail } = await setupTest();
  expect(onError).not.toHaveBeenCalled();
  await act(async () => fail(new Error('no')));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(canvas.width).toBe(0);
});
