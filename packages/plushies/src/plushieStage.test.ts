import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlushieLayer, PlushieMove } from './drawPlushie';
import { ACT_MS } from './motion';
import { type PlushieStage, plushieStage } from './plushieStage';

const animate = vi.fn((_frames: Keyframe[], _timing: object) => ({
  cancel: vi.fn(),
  play: vi.fn(),
}));
beforeEach(() => {
  animate.mockClear();
  HTMLElement.prototype.animate = animate as never;
});

const body: PlushieMove = {
  channel: 'act',
  key: 'body',
  pose: ({ squash }) => ({ matrix: [1, 0, 0, 1 - squash, 0, 0] }),
};
const breath: PlushieMove = {
  channel: 'breath',
  key: 'breath',
  pose: motion => ({ matrix: [1, 0, 0, 1 - motion.breath, 0, 0] }),
};
const layer = (picture: string, ...moves: PlushieMove[]): PlushieLayer => ({
  picture,
  moves,
  canvas: async () => Object.assign(document.createElement('canvas'), { title: picture }),
  x: 0,
  y: 0,
  width: 400,
  height: 200,
});
const show = async (stage: PlushieStage, layers: PlushieLayer[]) => {
  await stage.prepare(layers);
  stage.show(layers);
};
const setupTest = () => {
  const host = document.createElement('div');
  const stage = plushieStage(host);
  const shown = () => [...host.querySelectorAll('canvas')];
  return { stage, shown, titles: () => shown().map(({ title }) => title) };
};

describe('plushieStage', () => {
  const eyes: PlushieMove = { ...breath, key: 'eyes' };
  const motions = () => animate.mock.results.map(({ value }) => value);

  it('keeps the layers and motions two looks share', async () => {
    const { stage, shown, titles } = setupTest();
    await show(stage, [layer('coat', breath), layer('round eyes', breath, eyes), layer('hat')]);
    stage.idle(true);
    const [coat, , hat] = shown();
    // One for the box the coat and eyes share, one for the eyes
    expect(animate).toHaveBeenCalledTimes(2);

    await show(stage, [layer('coat', breath), layer('oval eyes', breath, eyes), layer('hat')]);
    expect(titles()).toEqual(['coat', 'oval eyes', 'hat']);
    expect(shown()[0]).toBe(coat);
    expect(shown()[2]).toBe(hat);
    // The eyes changed, not how they move
    expect(animate).toHaveBeenCalledTimes(2);
    stage.dispose();
  });

  it('stacks layers in order as they come and go', async () => {
    const { stage, titles } = setupTest();
    await show(stage, [layer('coat', body), layer('hat', body, eyes)]);
    await show(stage, [
      layer('shadow'),
      layer('coat', body),
      layer('glasses', body),
      layer('cap', body, eyes),
    ]);
    expect(titles()).toEqual(['shadow', 'coat', 'glasses', 'cap']);
    await show(stage, [layer('coat', body)]);
    expect(titles()).toEqual(['coat']);
  });

  it('starts no motion for a move that stays put', async () => {
    const { stage } = setupTest();
    const still = { ...breath, pose: () => ({ matrix: [1, 0, 0, 1, 0, 0] as const }) };
    await show(stage, [layer('shadow', still as unknown as PlushieMove)]);
    stage.idle(true);
    expect(animate).not.toHaveBeenCalled();
    stage.dispose();
  });

  it('ends each motion where it began, so nothing jumps', async () => {
    const { stage } = setupTest();
    await show(stage, [layer('coat', body, breath)]);
    stage.idle(true);
    stage.hop();
    expect(animate).toHaveBeenCalledTimes(2);
    for (const [frames] of animate.mock.calls) {
      const last = frames[frames.length - 1];
      expect([frames[0].offset, last.offset]).toEqual([0, 1]);
      expect(last.transform).toBe(frames[0].transform);
    }
    stage.dispose();
  });

  it('idles at its own pace, but hops as fast as any other', async () => {
    const stage = plushieStage(document.createElement('div'), { pace: 0.8 });
    await show(stage, [layer('coat', body, breath)]);
    stage.idle(true);
    stage.hop();
    const [idling, hopping] = motions();
    expect(idling.playbackRate).toBe(0.8);
    expect(hopping.playbackRate).toBeUndefined();
    stage.dispose();
  });

  describe('while hopping', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const hopping = async () => {
      const { stage } = setupTest();
      await show(stage, [layer('coat', body, breath)]);
      stage.idle(true);
      stage.hop();
      const [idle, hop] = motions();
      return { stage, idle, hop };
    };

    it('goes on idling', async () => {
      const { stage, idle } = await hopping();
      vi.advanceTimersByTime(ACT_MS.Hop + 100);
      expect(idle.cancel).not.toHaveBeenCalled();
      expect(idle.play).toHaveBeenCalledTimes(1);
      stage.dispose();
    });

    it('does not start over in mid-air', async () => {
      const { stage, hop } = await hopping();
      vi.advanceTimersByTime(ACT_MS.Hop * 0.2);
      stage.hop();
      vi.advanceTimersByTime(ACT_MS.Hop * 2);
      expect(hop.play).toHaveBeenCalledTimes(1);
      stage.dispose();
    });

    it('hops again, with the same motion, once landed', async () => {
      const { stage, hop } = await hopping();
      vi.advanceTimersByTime(ACT_MS.Hop * 0.8);
      stage.hop();
      expect(hop.play).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(ACT_MS.Hop * 0.5);
      expect(hop.play).toHaveBeenCalledTimes(2);
      expect(animate).toHaveBeenCalledTimes(2);
      stage.dispose();
    });

    it('waits a while before moving about on its own', async () => {
      const { stage } = await hopping();
      const acts = () =>
        animate.mock.calls.filter(([, timing]) => !('iterations' in timing)).length +
        motions().reduce((sum, { play }) => sum + play.mock.calls.length, 0);
      const before = acts();
      vi.advanceTimersByTime(ACT_MS.Hop + 5500);
      expect(acts()).toBe(before);
      vi.advanceTimersByTime(7000);
      expect(acts()).toBeGreaterThan(before);
      stage.dispose();
    });
  });

  it('draws small Plushies with only the pixels shown, and more once they grow', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as never);
    let resize = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const host = document.createElement('div');
    let width = 128;
    Object.defineProperty(host, 'clientWidth', { get: () => width });
    const stage = plushieStage(host);
    const full = Object.assign(document.createElement('canvas'), { width: 400, height: 200 });
    await show(stage, [{ ...layer('coat'), canvas: async () => full }]);
    const small = host.querySelector('canvas')!;
    expect(small.width).toBe(110);
    // It covers the same part of the Plushie
    expect(small.style.width).toBe('400px');

    width = 512;
    resize();
    await vi.waitFor(() => expect([...host.querySelectorAll('canvas')]).toEqual([full]));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A layer shown small in a host that grows, whose later drawings the test finishes. */
  const setupGrowing = async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as never);
    let resize = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const host = document.createElement('div');
    let width = 64;
    Object.defineProperty(host, 'clientWidth', { get: () => width });
    const stage = plushieStage(host);
    const picture = () =>
      Object.assign(document.createElement('canvas'), { width: 400, height: 200 });
    const drawn: ((canvas: HTMLCanvasElement) => void)[] = [];
    const canvas = vi
      .fn(() => new Promise<HTMLCanvasElement>(resolve => drawn.push(resolve)))
      .mockResolvedValueOnce(picture());
    const layers = [{ ...layer('coat'), canvas }];
    await show(stage, layers);
    const grow = (to: number) => {
      width = to;
      resize();
    };
    return { stage, layers, drawn, picture, grow, shown: () => host.querySelector('canvas') };
  };

  it('keeps the finest drawing when a coarser one is done later', async () => {
    const { drawn, picture, grow, shown } = await setupGrowing();
    grow(128);
    grow(512);
    const full = picture();
    drawn[1](full);
    await vi.waitFor(() => expect(shown()).toBe(full));
    drawn[0](picture());
    await new Promise(resolve => setTimeout(resolve));
    expect(shown()).toBe(full);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps a finer drawing finished after its layer was shown again', async () => {
    const { stage, layers, drawn, picture, grow, shown } = await setupGrowing();
    grow(512);
    // Asks for another while the first is still being drawn
    stage.show(layers);
    const full = picture();
    drawn[0](full);
    await vi.waitFor(() => expect(shown()).toBe(full));
    stage.show(layers);
    expect(shown()).toBe(full);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
