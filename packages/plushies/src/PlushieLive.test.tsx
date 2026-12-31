import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlushieLayer } from './drawPlushie';
import { lookFor } from './look';
import { PlushieLive } from './PlushieLive';

const mocks = vi.hoisted(() => ({
  plushieLayers: vi.fn(),
}));
vi.mock('./drawPlushie', () => ({ plushieLayers: mocks.plushieLayers }));

const classic = { ...lookFor(null, 'user-1'), style: 'classic', back: 'none' } as const;
const layer = (
  name = 'coat',
  drawn = Promise.resolve(document.createElement('canvas'))
): PlushieLayer => ({
  picture: name,
  moves: [
    { channel: 'act', key: 'hop', pose: ({ hop }) => ({ matrix: [1, 0, 0, 1, 0, -hop * 99] }) },
    {
      channel: 'breath',
      key: 'breath',
      pose: ({ breath }) => ({ matrix: [1, 0, 0, 1 - breath, 0, 0] }),
    },
  ],
  canvas: () => drawn,
  x: 0,
  y: 0,
  width: 512,
  height: 512,
});
/** The motions played, by how often each repeats: idling forever, a hop once. */
const played: number[] = [];
const animate = (_frames: unknown, { iterations = 1 }: { iterations?: number }) => ({
  cancel: vi.fn(),
  play: () => played.push(iterations),
});
const plays = () => played;

const inColor = (color: string) => ({ ...classic, color });

beforeEach(() => {
  played.length = 0;
  HTMLElement.prototype.animate = animate as never;
  mocks.plushieLayers.mockReset().mockReturnValue([]);
});

describe('PlushieLive', () => {
  it('shows the drawing', async () => {
    mocks.plushieLayers.mockReturnValue([layer()]);
    const { container } = render(<PlushieLive look={classic} />);
    await waitFor(() => expect(container.querySelector('canvas')).not.toBeNull());
  });

  it('draws one look at a time and skips those already replaced', async () => {
    let finish!: (canvas: HTMLCanvasElement) => void;
    const drawn = new Promise<HTMLCanvasElement>(resolve => (finish = resolve));
    mocks.plushieLayers.mockReturnValueOnce([layer('first', drawn)]);
    const { rerender } = render(<PlushieLive look={inColor('#111111')} />);
    await waitFor(() => expect(mocks.plushieLayers).toHaveBeenCalledTimes(1));
    rerender(<PlushieLive look={inColor('#222222')} />);
    rerender(<PlushieLive look={inColor('#333333')} />);
    expect(mocks.plushieLayers).toHaveBeenCalledTimes(1);
    await act(async () => finish(document.createElement('canvas')));
    await waitFor(() => expect(mocks.plushieLayers).toHaveBeenCalledTimes(2));
    expect(mocks.plushieLayers.mock.calls.map(([look]) => look.color)).toEqual([
      '#111111',
      '#333333',
    ]);
  });

  it('hops once the look it came with shows, while still idling', async () => {
    mocks.plushieLayers.mockReturnValueOnce([layer('first')]);
    const { rerender } = render(<PlushieLive look={inColor('#111111')} animated />);
    await waitFor(() => expect(plays()).toEqual([Infinity]));

    let finish!: (canvas: HTMLCanvasElement) => void;
    const drawn = new Promise<HTMLCanvasElement>(resolve => (finish = resolve));
    mocks.plushieLayers.mockReturnValueOnce([layer('second', drawn)]);
    rerender(<PlushieLive look={inColor('#222222')} animated hopSignal={1} />);
    await act(async () => undefined);
    // The look on screen goes on idling meanwhile
    expect(plays()).toEqual([Infinity]);
    await act(async () => finish(document.createElement('canvas')));
    await waitFor(() => expect(plays()).toEqual([Infinity, 1]));
  });

  it('does not show a look replaced while it was drawn', async () => {
    let finish!: (canvas: HTMLCanvasElement) => void;
    const drawn = new Promise<HTMLCanvasElement>(resolve => (finish = resolve));
    const onReady = vi.fn();
    mocks.plushieLayers.mockReturnValueOnce([layer('first', drawn)]);
    mocks.plushieLayers.mockReturnValueOnce([layer('second', new Promise(() => undefined))]);
    const { container, rerender } = render(
      <PlushieLive look={inColor('#111111')} onReady={onReady} />
    );
    await waitFor(() => expect(mocks.plushieLayers).toHaveBeenCalledTimes(1));
    rerender(<PlushieLive look={inColor('#222222')} onReady={onReady} />);
    await act(async () => finish(document.createElement('canvas')));
    await waitFor(() => expect(mocks.plushieLayers).toHaveBeenCalledTimes(2));
    expect(container.querySelector('canvas')).toBeNull();
    expect(onReady).not.toHaveBeenCalled();
  });

  it('hides the previous look when the next one cannot be drawn', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onError = vi.fn();
    mocks.plushieLayers.mockReturnValueOnce([layer('first')]);
    const { container, rerender } = render(<PlushieLive look={inColor('#111111')} />);
    await waitFor(() => expect(container.querySelector('canvas')).not.toBeNull());
    const host = container.querySelector<HTMLElement>('[data-plushie]')!;
    mocks.plushieLayers.mockReturnValueOnce([
      { ...layer('second'), canvas: () => Promise.reject(new Error('no')) },
    ]);
    rerender(<PlushieLive look={inColor('#222222')} onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(host.style.visibility).toBe('hidden');
    mocks.plushieLayers.mockReturnValueOnce([layer('third')]);
    rerender(<PlushieLive look={inColor('#333333')} />);
    await waitFor(() => expect(host.style.visibility).toBe(''));
    vi.restoreAllMocks();
  });

  it('keeps still when not animated', async () => {
    mocks.plushieLayers.mockReturnValueOnce([layer()]);
    const { container } = render(<PlushieLive look={classic} />);
    await waitFor(() => expect(container.querySelector('canvas')).not.toBeNull());
    expect(plays()).toEqual([]);
  });
});
