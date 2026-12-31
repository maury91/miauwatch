import { describe, expect, it } from 'vitest';

import { KINDS } from './look';
import { plushieOutline } from './outline';

describe('plushieOutline', () => {
  it.each(KINDS)('fits the %s into the picture, counter-clockwise', kind => {
    for (const roundness of [0, 0.6, 1]) {
      const points = plushieOutline(kind, roundness);
      const [xs, ys] = [0, 1].map(axis => points.map(point => point[axis]));
      const [width, height] = [xs, ys].map(all => Math.max(...all) - Math.min(...all));
      expect(Math.max(width, height)).toBeCloseTo(2);
      expect(Math.max(...xs)).toBeCloseTo(width / 2);
      expect(Math.max(...ys)).toBeCloseTo(height / 2);
      const area = points.reduce((sum, [x, y], i) => {
        const [nextX, nextY] = points[(i + 1) % points.length];
        return sum + x * nextY - nextX * y;
      }, 0);
      expect(area).toBeGreaterThan(0);
    }
  });

  it('softens corners with roundness', () => {
    const corner = (roundness: number) =>
      Math.max(...plushieOutline('square', roundness).map(([x, y]) => Math.hypot(x, y)));
    expect(corner(1)).toBeLessThan(corner(0));
  });
});
