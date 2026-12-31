/*
 * How a Plushie moves. The choreography follows the viewer of https://github.com/prathje/plushies
 * (MIT, see LICENSE-plushies): a hop crouches, stretches, falls and lands, and idling takes turns
 * between a blink, a breath and a glance.
 */

/** Hop is a fraction of the picture's height, breath 0 to 1, squash above 0 flatter, below taller. */
export const rest = { breath: 0, squash: 0, hop: 0, blink: 0, lookX: 0, lookY: 0 };
export type Motion = typeof rest;
export const gestures = ['Blink', 'Glance', 'Squish', 'Hop'] as const;
export type Gesture = (typeof gestures)[number];

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeIn = (t: number) => t * t;

/** A value goes `to` somewhere from wherever it is, starting `at` a moment, `ms` long. */
interface Step {
  at: number;
  ms: number;
  to: number;
  ease: (t: number) => number;
}
type Track = readonly Step[];
/** The parts that move, each on its own track, starting and ending at rest. */
type Moves = Partial<Record<keyof Motion, Track>>;

function valueAt(track: Track, ms: number) {
  let value = 0;
  for (const { at, ms: length, to, ease } of track) {
    if (ms <= at) break;
    value += (to - value) * ease(Math.min(1, (ms - at) / length));
  }
  return value;
}
function poseAt(moves: Moves, ms: number): Motion {
  const pose = { ...rest };
  for (const key of Object.keys(moves) as (keyof Motion)[]) pose[key] = valueAt(moves[key]!, ms);
  return pose;
}

const blink = (at: number): Track => [
  { at, ms: 100, to: 1, ease: easeIn },
  { at: at + 100, ms: 120, to: 0, ease: easeOut },
];

const HOP_HEIGHT = 0.105;
const gestureMoves: Record<Gesture, Moves> = {
  Blink: { blink: blink(0) },
  Glance: {
    lookX: [
      { at: 0, ms: 400, to: 0.8, ease: easeInOut },
      { at: 900, ms: 400, to: -0.7, ease: easeInOut },
      { at: 1800, ms: 400, to: 0, ease: easeInOut },
    ],
    lookY: [
      { at: 0, ms: 400, to: -0.3, ease: easeInOut },
      { at: 900, ms: 400, to: 0.2, ease: easeInOut },
      { at: 1800, ms: 400, to: 0, ease: easeInOut },
    ],
  },
  Squish: {
    squash: [
      { at: 0, ms: 350, to: 0.3, ease: easeOut },
      { at: 350, ms: 250, to: -0.09, ease: easeInOut },
      { at: 600, ms: 400, to: 0, ease: easeOut },
    ],
  },
  Hop: {
    squash: [
      { at: 0, ms: 180, to: 0.45, ease: easeOut },
      { at: 180, ms: 135, to: -0.35, ease: easeOut },
      { at: 450, ms: 180, to: 0, ease: easeInOut },
      { at: 675, ms: 75, to: 0.4, ease: easeOut },
      { at: 750, ms: 200, to: 0, ease: easeOut },
    ],
    hop: [
      { at: 180, ms: 270, to: HOP_HEIGHT, ease: easeOut },
      { at: 450, ms: 225, to: 0, ease: easeIn },
    ],
  },
};

const glances = [
  [-0.8, 0],
  [0.7, -0.3],
  [0, 0.2],
  [0.4, 0.5],
  [0, 0],
];
/** Idling: a blink, a breath, a glance held until the next, and a pause, five times over. */
const idleMoves = { breath: [], blink: [], lookX: [], lookY: [] } as Record<
  'blink' | 'breath' | 'lookX' | 'lookY',
  Step[]
>;
let end = 0;
glances.forEach(([x, y], i) => {
  idleMoves.blink.push(...blink(end));
  idleMoves.breath.push(
    { at: end + 220, ms: 1100, to: 1, ease: easeInOut },
    { at: end + 1320, ms: 1100, to: 0, ease: easeInOut }
  );
  idleMoves.lookX.push({ at: end + 2420, ms: 400, to: x, ease: easeInOut });
  idleMoves.lookY.push({ at: end + 2420, ms: 400, to: y, ease: easeInOut });
  end += 2820 + 600 + ((i * 7) % 5) * 250;
});
/** Idling repeats after this long. */
export const IDLE_MS = end;

const endOf = (moves: Moves) =>
  Math.max(...Object.values(moves).flatMap(track => track.map(({ at, ms }) => at + ms)));

export const motion = (gesture: Gesture, ms: number) => poseAt(gestureMoves[gesture], ms);
export const idle = (ms: number) => poseAt(idleMoves, ms % IDLE_MS);

/**
 * What moves apart from the rest, so that nothing one does interrupts another: a Plushie can blink,
 * and look elsewhere, in the middle of a hop.
 */
export type Channel = 'act' | 'blink' | 'breath' | 'look';
const channelKeys: Record<Channel, readonly (keyof Motion)[]> = {
  act: ['squash', 'hop'],
  breath: ['breath'],
  look: ['lookX', 'lookY'],
  blink: ['blink'],
};
/** What it does once in a while, on the `act` channel. */
export type Act = 'Hop' | 'Squish';
export const ACT_MS: Record<Act, number> = {
  Hop: endOf(gestureMoves.Hop),
  Squish: endOf(gestureMoves.Squish),
};

/** Moments each step is cut into, between which a straight line looks like its curve. */
const CUTS = 10;
/** One channel's poses through an act or a round of idling, and when each comes (0 to 1). */
export function poses(channel: Channel, doing: Act | 'idle') {
  const moves: Moves = doing === 'idle' ? idleMoves : gestureMoves[doing];
  const length = doing === 'idle' ? IDLE_MS : ACT_MS[doing];
  const times = new Set([0, length]);
  for (const key of channelKeys[channel])
    for (const { at, ms } of moves[key] ?? [])
      for (let cut = 0; cut <= CUTS; cut++) times.add(at + (ms * cut) / CUTS);
  return [...times]
    .sort((a, b) => a - b)
    .map(ms => ({ offset: ms / length, motion: poseAt(moves, ms) }));
}
