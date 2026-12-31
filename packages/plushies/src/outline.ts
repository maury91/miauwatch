/*
 * The silhouettes come from https://github.com/prathje/plushies, Copyright (c) 2026 Patrick Rathje,
 * under the MIT License: see LICENSE-plushies.
 */
import type { PlushieKind } from './look';

type Point = [number, number];

/** Points along every outline. */
const POINTS = 150;

/** Yields the same numbers for the same seed. */
function numbers(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 1831565813) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The angle of step `i` of `n` around a circle. */
const turn = (i: number, n: number) => (i / n) * Math.PI * 2;
const polar = (n: number, radius: (angle: number) => number) =>
  Array.from({ length: n }, (_, i): Point => {
    const angle = turn(i, n);
    return [Math.cos(angle) * radius(angle), Math.sin(angle) * radius(angle)];
  });
const regular = (n: number, radius: (i: number) => number) =>
  Array.from({ length: n }, (_, i): Point => {
    const angle = Math.PI / 2 + turn(i, n);
    return [Math.cos(angle) * radius(i), Math.sin(angle) * radius(i)];
  });

/** Replaces corners with arcs. */
function rounded(corners: Point[], radius: number, steps = 14) {
  const out: Point[] = [];
  const n = corners.length;
  corners.forEach(([x, y], i) => {
    const before = corners[(i + n - 1) % n],
      next = corners[(i + 1) % n];
    const toBefore = Math.hypot(before[0] - x, before[1] - y),
      toNext = Math.hypot(next[0] - x, next[1] - y);
    const a = [(before[0] - x) / toBefore, (before[1] - y) / toBefore],
      b = [(next[0] - x) / toNext, (next[1] - y) / toNext];
    const angle = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    // Where the arc leaves the sides, at most about halfway along
    const cut = Math.min(radius / Math.tan(angle / 2), toBefore * 0.48, toNext * 0.48);
    const r = cut * Math.tan(angle / 2);
    const middle = [a[0] + b[0], a[1] + b[1]];
    const distance = r / Math.sin(angle / 2) / (Math.hypot(middle[0], middle[1]) || 1);
    const cx = x + middle[0] * distance,
      cy = y + middle[1] * distance;
    const start = Math.atan2(y + a[1] * cut - cy, x + a[0] * cut - cx);
    let sweep = Math.atan2(y + b[1] * cut - cy, x + b[0] * cut - cx) - start;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    for (let k = 0; k <= steps; k++) {
      const at = start + (sweep * k) / steps;
      out.push([cx + Math.cos(at) * r, cy + Math.sin(at) * r]);
    }
  });
  return out;
}

/** Relaxes each point towards its neighbours, again and again. */
function smooth(outline: Point[], times: number) {
  let points = outline;
  const n = points.length;
  for (let time = 0; time < times; time++)
    points = points.map(([x, y], i): Point => {
      const a = points[(i + n - 1) % n],
        b = points[(i + 1) % n];
      return [x * 0.5 + (a[0] + b[0]) * 0.25, y * 0.5 + (a[1] + b[1]) * 0.25];
    });
  return points;
}

/** The same outline with its points evenly apart. */
function evenly(outline: Point[], count: number) {
  const lengths = [0];
  outline.forEach(([x, y], i) => {
    const next = outline[(i + 1) % outline.length];
    lengths.push(lengths[i] + Math.hypot(next[0] - x, next[1] - y));
  });
  let side = 0;
  return Array.from({ length: count }, (_, k): Point => {
    const target = (k / count) * lengths[outline.length];
    while (lengths[side + 1] < target) side++;
    const [x, y] = outline[side],
      next = outline[(side + 1) % outline.length];
    const share = (target - lengths[side]) / Math.max(1e-9, lengths[side + 1] - lengths[side]);
    return [x + (next[0] - x) * share, y + (next[1] - y) * share];
  });
}

function shape(kind: PlushieKind, roundness: number): Point[] {
  switch (kind) {
    case 'square':
      return rounded(
        [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ],
        0.12 + 0.62 * roundness
      );
    case 'triangle':
    case 'polygon': {
      const sides = kind === 'triangle' ? 3 : 6;
      return rounded(
        regular(sides, () => 1),
        Math.cos(Math.PI / sides) * (0.12 + 0.72 * roundness)
      );
    }
    case 'star':
      return rounded(
        regular(10, i => (i % 2 ? 0.55 : 1)),
        0.06 + 0.3 * roundness
      );
    case 'heart': {
      const heart = Array.from({ length: 240 }, (_, i): Point => {
        const t = turn(i, 240);
        return [
          16 * Math.sin(t) ** 3,
          13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t),
        ];
      });
      return smooth(heart, Math.round(20 + 180 * roundness));
    }
    case 'pill':
      return rounded(
        [
          [-0.62, -1],
          [0.62, -1],
          [0.62, 1],
          [-0.62, 1],
        ],
        0.61
      );
    case 'cloud': {
      const puffs = [
        [-0.62, -0.2, 0.42],
        [-0.25, 0.18, 0.5],
        [0.3, 0.22, 0.47],
        [0.68, -0.12, 0.4],
        [0.05, -0.28, 0.46],
      ];
      const cloud = polar(360, angle =>
        puffs.reduce((reach, [x, y, r]) => {
          const along = Math.cos(angle) * x + Math.sin(angle) * y;
          const square = along * along - (x * x + y * y) + r * r;
          return square >= 0 ? Math.max(reach, along + Math.sqrt(square)) : reach;
        }, 0)
      );
      return smooth(cloud, Math.round(10 + 60 * roundness));
    }
    case 'blob': {
      const next = numbers(9973 + 17);
      const waves = [2, 3, 4, 5].map(count => ({
        count,
        height: (0.2 / count) * (0.5 + next()),
        phase: next() * Math.PI * 2,
      }));
      return polar(240, angle =>
        waves.reduce(
          (radius, { count, height, phase }) => radius + height * Math.cos(count * angle + phase),
          1
        )
      );
    }
    case 'egg':
      return polar(240, () => 1).map(([x, y]) => [x * 0.8 * (1 - 0.14 * y), y]);
    case 'drop': {
      const drop = Array.from({ length: 240 }, (_, i): Point => {
        const t = turn(i, 240);
        return [Math.sin(t) * Math.sin(t / 2) ** 1.3, Math.cos(t)];
      });
      return smooth(drop, Math.round(4 + 60 * roundness));
    }
    case 'ghost': {
      const ghost: Point[] = [];
      for (let i = 0; i <= 60; i++) {
        const angle = (i / 60) * Math.PI;
        ghost.push([Math.cos(angle), 0.15 + Math.sin(angle)]);
      }
      for (let i = 1; i <= 20; i++) ghost.push([-1, 0.15 - (i / 20) * 1.05]);
      for (let i = 0; i <= 90; i++) {
        const x = -1 + (i / 90) * 2;
        ghost.push([x, -0.9 - 0.14 * Math.abs(Math.sin(((x + 1) / 2) * Math.PI * 3))]);
      }
      for (let i = 0; i < 20; i++) ghost.push([1, -0.9 + (i / 20) * 1.05]);
      return smooth(ghost, Math.round(8 + 30 * roundness));
    }
    case 'bean':
      return polar(240, () => 1).map(([x, y]) => [x, 0.62 * y - 0.26 * Math.max(0, y) ** 6]);
    case 'flower':
      return smooth(
        polar(360, angle => 0.6 + 0.4 * Math.abs(Math.cos(3 * (angle - Math.PI / 2)))),
        Math.round(6 + 50 * roundness)
      );
    case 'diamond':
      return rounded(
        [
          [0, 1],
          [-0.78, 0],
          [0, -1],
          [0.78, 0],
        ],
        0.08 + 0.3 * roundness
      );
    case 'squircle': {
      const power = 2.2 + (1 - roundness) * 5;
      return polar(
        240,
        angle =>
          (Math.abs(Math.cos(angle)) ** power + Math.abs(Math.sin(angle)) ** power) ** (-1 / power)
      );
    }
    case 'arch': {
      const arch: Point[] = [
        [-0.8, -1],
        [0.8, -1],
      ];
      for (let i = 0; i <= 40; i++) {
        const angle = (i / 40) * Math.PI;
        arch.push([Math.cos(angle) * 0.8, 0.2 + Math.sin(angle) * 0.8]);
      }
      return rounded(arch, 0.1 + 0.3 * roundness, 10);
    }
    case 'circle':
      return polar(240, () => 1);
  }
}

/**
 * A body's silhouette: a closed counter-clockwise line of points, fitted into -1 to 1 and centred,
 * y up. `roundness`, 0 to 1, is how soft its corners are.
 */
export function plushieOutline(kind: PlushieKind, roundness = 0.6): Point[] {
  let points = shape(kind, Math.max(0, Math.min(1, roundness)));
  const area = points.reduce((sum, [x, y], i) => {
    const next = points[(i + 1) % points.length];
    return sum + x * next[1] - next[0] * y;
  }, 0);
  if (area < 0) points.reverse();
  points = evenly(points, POINTS);
  const xs = points.map(([x]) => x),
    ys = points.map(([, y]) => y);
  const left = Math.min(...xs),
    right = Math.max(...xs),
    low = Math.min(...ys),
    high = Math.max(...ys);
  const scale = 2 / Math.max(right - left, high - low);
  return points.map(([x, y]) => [(x - (left + right) / 2) * scale, (y - (low + high) / 2) * scale]);
}
