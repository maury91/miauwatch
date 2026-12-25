import { supplyOutlook, viewerReader } from './starvation';

const reader = { fraction: 0.5, bufferedBytes: 300 * 700, toEnd: false, fetching: true };

describe('supplyOutlook', () => {
  const at = (downloadSpeed: number, change: Partial<typeof reader> = {}) =>
    supplyOutlook({ reader: { ...reader, ...change }, downloadSpeed, requiredBytesPerSecond: 700 });

  it('tells when the stored video runs out at the current speed', () => {
    expect(at(0)).toEqual({ bufferedSeconds: 300, starvesInSeconds: 300 });
    expect(at(30).starvesInSeconds).toBeCloseTo(313.4, 1);
    expect(at(350).starvesInSeconds).toBe(600);
    expect(at(700).starvesInSeconds).toBe(Infinity);
  });

  it('never does when nothing is missing or being fetched', () => {
    expect(at(0, { toEnd: true }).starvesInSeconds).toBe(Infinity);
    expect(at(0, { fetching: false }).starvesInSeconds).toBe(Infinity);
  });

  it('judges the stream nearest the viewer', () => {
    const other = { ...reader, fraction: 0.9 };
    expect(viewerReader([other, reader], 0.48)).toBe(reader);
    expect(viewerReader([], 0.48)).toBeNull();
  });
});
