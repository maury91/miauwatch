import { describe, expect, it } from 'vitest';

import {
  homeMountedRows,
  homeRowLoadState,
  mediaBoxSizes,
  mobileRows,
  phonePlaceAt,
  phonePlaceScroll,
  selectMediaBoxSizes,
} from './home-layout';

describe('mediaBoxSizes', () => {
  it.each([
    // width, height → cards per row
    [1920, 1080, 4],
    [1280, 720, 4],
    [3840, 2160, 4],
    [2560, 1080, 5],
    [1024, 768, 3],
  ])('%ix%i fits %i cards', (width, height, cards) => {
    expect(mediaBoxSizes({ width, height }).mediaPerPage).toBe(cards);
  });

  it('sizes cards from the window height and centres them', () => {
    const sizes = mediaBoxSizes({ width: 1920, height: 1080 });
    expect(sizes.mediaWidth).toBeCloseTo(380.16);
    expect(sizes.gap).toBeCloseTo(21.6);
    expect(sizes.width).toBeCloseTo(4 * 380.16 + 3 * 21.6);
    expect(sizes.margin * 2 + sizes.width).toBeCloseTo(1920);
  });

  it('lets at most half a card peek in, and never a negative peek', () => {
    const wide = mediaBoxSizes({ width: 1920, height: 1080 });
    expect(wide.peekWidth).toBeCloseTo(Math.min(wide.mediaWidth / 2, wide.margin));
    const narrow = mediaBoxSizes({ width: 200, height: 1080 });
    expect(narrow.peekWidth).toBeGreaterThanOrEqual(0);
  });

  it('fits at least one card, also in a tiny or unmeasured window', () => {
    expect(mediaBoxSizes({ width: 200, height: 1080 }).mediaPerPage).toBe(1);
    expect(mediaBoxSizes({ width: 0, height: 0 }).mediaPerPage).toBe(1);
  });

  it('reads the measured window, defaulting when the store has no measurements', () => {
    expect(
      selectMediaBoxSizes({ measurements: { window: { width: 1280, height: 720 } } }).windowWidth
    ).toBe(1280);
    expect(selectMediaBoxSizes({}).windowWidth).toBe(1920);
  });
});

describe('homeRowLoadState', () => {
  it.each([
    // focused row, rows → visible, prefetch
    [0, 10, [0, 1], [2, 3, 4, 5]],
    [3, 10, [3, 4], [5, 2, 6, 1]],
    [9, 10, [9], [8, 7, 6, 5]],
    [0, 1, [0], []],
    [0, 3, [0, 1], [2]],
    [0, 0, [], []],
  ])('row %i of %i', (active, count, visible, prefetch) => {
    const state = homeRowLoadState(active, count);
    expect([...state.visible]).toEqual(visible);
    expect([...state.prefetch]).toEqual(prefetch);
  });
});

describe('homeRowLoadState warm rows', () => {
  it('readies the rows below the visible ones up to the warmed row, at most ten', () => {
    expect([...homeRowLoadState(5, 100).warm]).toEqual([]);
    expect([...homeRowLoadState(5, 100, 9).warm]).toEqual([7, 8, 9]);
    expect([...homeRowLoadState(5, 100, 40).warm]).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect([...homeRowLoadState(5, 9, 40).warm]).toEqual([7, 8]);
  });

  it('keeps the warmed rows, and no more, after moving down', () => {
    expect([...homeRowLoadState(7, 100, 9).warm]).toEqual([9]);
    expect([...homeRowLoadState(8, 100, 9).warm]).toEqual([]);
  });
});

describe('homeMountedRows', () => {
  // Home stays behind the intro until every row it loads has mounted and reported
  it.each([2, 3, 4, 6])('covers every loaded row with %i rows on screen', rowsInView => {
    for (const [active, shown] of [
      [0, 0],
      [3, 20],
      [20, 3],
    ] as const) {
      const mounted = homeMountedRows(active, shown, 40, -1, rowsInView);
      const { visible, prefetch } = homeRowLoadState(active, 40, -1, shown, rowsInView);
      expect(visible.size).toBeGreaterThanOrEqual(rowsInView);
      for (const row of [...visible, ...prefetch]) expect(mounted).toContain(row);
    }
  });

  it('mounts the warmed rows too', () => {
    expect(homeMountedRows(5, 5, 100, 16)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
    expect(homeMountedRows(5, 5, 100, 30)).toEqual(homeMountedRows(5, 5, 100, 16));
  });

  it('mounts the rows around the focused row, covering every row that loads', () => {
    const rows = homeMountedRows(5, 5, 100);
    expect(rows).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const { visible, prefetch } = homeRowLoadState(5, 100);
    [...visible, ...prefetch].forEach(row => expect(rows).toContain(row));
  });

  it('also mounts the rows scrolled into view, without the rows in between', () => {
    expect(homeMountedRows(0, 20, 100)).toEqual([
      0, 1, 2, 3, 4, 5, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    ]);
  });

  it('loads the rows scrolled into view, away from the focused row', () => {
    const { visible, prefetch, warm } = homeRowLoadState(0, 100, -1, 20);
    expect([...visible].sort((a, b) => a - b)).toEqual([0, 1, 20, 21]);
    expect([...prefetch].sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 18, 19, 22, 23]);
    expect([...warm]).toEqual([]);
    // Every row that loads is mounted
    const rows = homeMountedRows(0, 20, 100);
    [...visible, ...prefetch].forEach(row => expect(rows).toContain(row));
  });

  it('loads as before while the focused row is the one in view', () => {
    expect(homeRowLoadState(5, 100, 9, 5)).toEqual(homeRowLoadState(5, 100, 9));
  });

  it('mounts every row that the final category prefetches', () => {
    const rows = homeMountedRows(9, 9, 10);
    const { visible, prefetch } = homeRowLoadState(9, 10);

    expect(rows).toEqual([5, 6, 7, 8, 9]);
    [...visible, ...prefetch].forEach(row => expect(rows).toContain(row));
  });

  it('stays within the loaded rows', () => {
    expect(homeMountedRows(0, 0, 3)).toEqual([0, 1, 2]);
    expect(homeMountedRows(0, 0, 0)).toEqual([]);
  });
});

it.each([
  [320, 568],
  [390, 844],
  [430, 932],
  [844, 390],
])('keeps mobile rows inside %i × %i', (width, height) => {
  const layout = mobileRows(width);
  for (const landscape of [true, false]) {
    const row = landscape ? layout.resume : layout.posters;
    expect(row.itemWidth).toBeGreaterThan(75);
    expect(layout.rowHeight).toBeLessThan(height);
    expect(row.perPage).toBeGreaterThanOrEqual(landscape ? 2 : 3);
    // Never only whole cards: part of the next one shows at the edge
    const next = row.peek + row.perPage * (row.itemWidth + row.gap);
    expect((width - next) / row.itemWidth).toBeCloseTo(0.35);
    expect(row.itemWidth * (landscape ? 9 / 16 : 1.5) + 56).toBeLessThanOrEqual(layout.rowHeight);
  }
  // Closed up, the resume row still holds its tiles
  expect((layout.resume.itemWidth * 9) / 16 + 56).toBeLessThanOrEqual(
    layout.rowHeight - layout.resumeSlack
  );
});

describe('a phone turned round', () => {
  const portrait = { start: 500, rowHeight: 240, slack: 80 };
  const landscape = { start: 300, rowHeight: 300, slack: 100 };

  it.each([
    // scroll upright → scroll sideways
    ['part way into the first row', 500 + 80, 300 + 100],
    ['the end of the first row', 500 + 158, 300 + 197.5],
    ['the top of a later row', 500 + 3 * 240 - 80, 300 + 3 * 300 - 100],
    ['half way into a later row', 500 + 3 * 240 - 80 + 120, 300 + 3 * 300 - 100 + 150],
    ['the hero', 200, 200],
    ['the end of the hero, now shorter', 450, 300],
  ])('keeps %s in view', (_place, upright, sideways) => {
    const place = phonePlaceAt(upright, portrait);
    expect(phonePlaceScroll(place, portrait)).toBeCloseTo(upright);
    expect(phonePlaceScroll(place, landscape)).toBeCloseTo(sideways);
  });
});
