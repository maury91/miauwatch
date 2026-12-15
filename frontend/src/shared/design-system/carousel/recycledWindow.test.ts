import { describe, expect, it } from 'vitest';

import { recycledWindow } from './recycledWindow';

describe('recycledWindow', () => {
  it('only replaces the departing row in either direction', () => {
    expect(recycledWindow(0, 6, 12)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(recycledWindow(1, 6, 12)).toEqual([6, 1, 2, 3, 4, 5]);
    expect(recycledWindow(2, 6, 12)).toEqual([6, 7, 2, 3, 4, 5]);
  });

  it.each([5, 8, 10])('preserves indices across jumps and edges with %i slots', capacity => {
    for (const count of [0, 2, 10, 21]) {
      for (const start of [-2, -1, 0, 1, 3, 7, 15, 19, 7, -1]) {
        const slots = recycledWindow(start, capacity, count);
        const indices = Array.from({ length: count }, (_, i) => i).filter(
          i => i >= start && i < start + capacity
        );
        expect(slots.flat().sort((a, b) => a - b)).toEqual(indices);
        for (const i of indices) expect(slots[i % capacity]).toBe(i);
      }
    }
  });
});
