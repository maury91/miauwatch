import type { MediaDto } from '@miauwatch/backend';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHomeSignals, useHomeValue } from './home-signals';

const first = { id: 1 } as MediaDto;
const second = { id: 2 } as MediaDto;

describe('native Home signals', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('only wakes the subscribed row and changes subscriptions when a slot is reused', () => {
    const home = createHomeSignals(3);
    const render = vi.fn();
    const { result, rerender } = renderHook(
      (index: number) => {
        render();
        return useHomeValue(home.rows[index]);
      },
      { initialProps: 0 }
    );
    act(() => home.publish(2, [second]));
    expect(render).toHaveBeenCalledTimes(1);
    rerender(2);
    expect(result.current.items).toEqual([second]);
    act(() => home.publish(0, [first]));
    expect(render).toHaveBeenCalledTimes(2);
    act(() => home.publish(2, [first]));
    expect(result.current.items).toEqual([first]);
  });

  it('remembers columns, ignores boundary keys, and follows only settled focus', () => {
    const home = createHomeSignals(2);
    home.publish(0, [first, second]);
    home.move('right');
    home.move('right');
    vi.advanceTimersByTime(200);
    home.move('down');
    home.move('down');
    home.move('right');
    expect(home.rows[0].peek().focused).toBe(false);
    expect(home.rows[1].peek()).toMatchObject({ focused: true, first: 0 });
    vi.advanceTimersByTime(299);
    expect(home.hero.peek()).toBe(first);
    vi.advanceTimersByTime(1);
    expect(home.hero.peek()).toBeUndefined();
    home.publish(1, [first]);
    expect(home.hero.peek()).toBe(first);
    home.move('up');
    vi.advanceTimersByTime(300);
    expect(home.hero.peek()).toBe(second);
  });

  it('says when a key stops at an edge, so the page can move focus past it', () => {
    const home = createHomeSignals(2);
    home.publish(0, [{} as MediaDto, {} as MediaDto]);
    expect(home.move('left')).toBe(false);
    expect(home.move('up')).toBe(false);
    expect(home.move('right')).toBe(true);
    expect(home.move('left')).toBe(true);
    expect(home.move('down')).toBe(true);
    home.dispose();
  });

  it('cancels the pending hero update on teardown and isolates subsequent sessions', () => {
    const home = createHomeSignals(1);
    home.publish(0, [first, second]);
    home.move('right');
    home.dispose();
    vi.runAllTimers();
    expect(home.hero.peek()).toBe(first);
    expect(createHomeSignals(1).hero.peek()).toBeUndefined();
    expect(() => createHomeSignals(0).move('down')).not.toThrow();
  });
});
