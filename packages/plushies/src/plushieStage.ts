import { SIZE } from './coat';
import type { Matrix, PlushieLayer, PlushieMove } from './drawPlushie';
import { keepDrawing, keptDrawing } from './keptDrawings';
import { type Act, ACT_MS, IDLE_MS, poses } from './motion';

export interface PlushieStage {
  /** Draws what `show` will need, letting the page handle keys and paint in between. Goes first. */
  prepare: (layers: readonly PlushieLayer[]) => Promise<void>;
  /** Shows a look, keeping the layers and motion it shares with the one before. */
  show: (layers: readonly PlushieLayer[]) => void;
  /** Whether to breathe, blink, glance around and, now and then, hop or squish. */
  idle: (on: boolean) => void;
  /** Hop once. One already under way goes on instead, or is followed by another if landing. */
  hop: () => void;
  dispose: () => void;
}

export interface PlushieStageOptions {
  /** How fast it idles, 1 being as designed. By default each at its own. */
  pace?: number;
  /** Keep what is drawn on the device, to show it at once in the next run. */
  keep?: boolean;
}

interface Frame {
  offset: number;
  matrix: Matrix;
  opacity: number;
}
const transform = (matrix: Matrix) =>
  `matrix(${matrix.map(value => Number(value.toFixed(4))).join(',')})`;

/** Too small to see: a quarter of a pixel anywhere in the picture. */
const TOLERANCE = 0.25;
/** Whether `middle` is on the way from `from` to `to`. */
function between(from: Frame, middle: Frame, to: Frame) {
  const share = (middle.offset - from.offset) / (to.offset - from.offset);
  const off = (a: number, b: number, c: number) => Math.abs(a + (c - a) * share - b);
  return (
    off(from.opacity, middle.opacity, to.opacity) < 0.01 &&
    middle.matrix.every(
      (value, i) => off(from.matrix[i], value, to.matrix[i]) * (i < 4 ? SIZE : 1) < TOLERANCE
    )
  );
}

/** The fewest keyframes that play a move, or none if it stays put. */
function keyframes({ channel, pose }: PlushieMove, doing: Act | 'idle') {
  const all = poses(channel, doing).map(({ offset, motion }): Frame => {
    const { matrix, opacity = 1 } = pose(motion);
    return { offset, matrix, opacity };
  });
  const kept = [all[0]];
  let last = 0;
  for (let next = 2; next < all.length; next++) {
    let straight = true;
    for (let i = last + 1; straight && i < next; i++)
      straight = between(all[last], all[i], all[next]);
    if (straight) continue;
    last = next - 1;
    kept.push(all[last]);
  }
  kept.push(all[all.length - 1]);
  if (kept.length === 2 && between(all[0], all[all.length - 1], { ...all[0], offset: 2 }))
    return null;
  const fades = kept.some(({ opacity }) => opacity !== 1);
  return kept.map(({ offset, matrix, opacity }) => ({
    offset,
    transform: transform(matrix),
    ...(fades && { opacity }),
  }));
}

/** One move on stage: a box that does it, holding the layers and further moves it carries. */
interface Mover {
  move: PlushieMove;
  box: HTMLElement;
  /**
   * Its motions, made when first needed (null if it stays put in one) and then replayed: making
   * them takes a TV long enough to skip frames.
   */
  motions: Partial<Record<Act | 'idle', Animation | null>>;
}
/** A layer on stage. */
interface Actor {
  layer: PlushieLayer;
  canvas: HTMLCanvasElement;
}
const pathOf = ({ moves }: PlushieLayer, length: number) =>
  moves
    .slice(0, length)
    .map(({ key }) => key)
    .join(' ');

/** Between two things it does while idling, besides breathing, blinking and glancing. */
const actDelay = () => 6000 + Math.random() * 6000;

/** Tiles grow a little when focused. */
const FOCUS_SCALE = 1.1;
/** The share of a picture's pixels worth keeping for a Plushie shown this wide. */
function detailFor(width: number) {
  const share = (width * (window.devicePixelRatio || 1) * FOCUS_SCALE) / SIZE;
  return share > 0.75 ? 1 : share;
}
/** A smaller copy: a graphics chip shrinking the full picture skips pixels, and fur looks grainy. */
function atDetail(full: HTMLCanvasElement, detail: number) {
  if (detail === 1) return full;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(full.width * detail));
  canvas.height = Math.max(1, Math.round(full.height * detail));
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(full, 0, 0, canvas.width, canvas.height);
  return canvas;
}
function place({ x, y, width, height }: PlushieLayer, canvas: HTMLCanvasElement) {
  canvas.style.position = 'absolute';
  canvas.style.left = `${x}px`;
  canvas.style.top = `${y}px`;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
}

/**
 * A Plushie as stacked canvases that only ever move. The browser plays their motion by itself:
 * nothing is drawn again and the page is not kept busy, so it stays smooth on TVs.
 *
 * Moves are nested boxes, each with a motion of its own: a hop moves the box around the one that
 * breathes, which holds the one that glances. They add up, so none has to stop for another.
 */
export function plushieStage(
  host: HTMLElement,
  { pace = 0.8 + Math.random() * 0.4, keep = false }: PlushieStageOptions = {}
): PlushieStage {
  // Laid out in picture pixels, then fitted to the host
  const element = document.createElement('div');
  element.style.cssText = `position:absolute;top:0;left:0;width:${SIZE}px;height:${SIZE}px;overflow:hidden;transform-origin:0 0`;
  let actors: Actor[] = [];
  let detail = 0;
  /** What is drawn of each layer, and in how much detail. */
  const drawings = new WeakMap<PlushieLayer, { canvas: HTMLCanvasElement; detail: number }>();
  const draw = async (layer: PlushieLayer) => {
    const wanted = detail;
    const key = `${layer.picture} ${wanted.toFixed(3)}`;
    let canvas = keep ? await keptDrawing(key) : null;
    if (!canvas) {
      canvas = atDetail(await layer.canvas(), wanted);
      if (keep) keepDrawing(key, canvas);
    }
    // A finer one may have been asked for later and be done sooner
    if ((drawings.get(layer)?.detail ?? 0) < wanted)
      drawings.set(layer, { canvas, detail: wanted });
  };
  /** Draws again what the Plushie has outgrown. */
  const sharpen = () => {
    for (const actor of actors) {
      const { layer } = actor;
      if (drawings.get(layer)!.detail >= detail) continue;
      draw(layer).then(
        () => {
          const { canvas } = drawings.get(layer)!;
          if (canvas === actor.canvas) return;
          place(layer, canvas);
          if (actor.canvas.parentNode) actor.canvas.parentNode.replaceChild(canvas, actor.canvas);
          actor.canvas = canvas;
        },
        // The coarser one stays
        () => undefined
      );
    }
  };
  const fit = () => {
    const width = host.clientWidth || SIZE;
    element.style.transform = `scale(${width / SIZE})`;
    const needed = detailFor(width);
    if (needed <= detail) return;
    detail = needed;
    sharpen();
  };
  fit();
  const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
  resized?.observe(host);
  host.appendChild(element);

  const movers = new Map<string, Mover>();
  /** What it does and since when, on the `performance.now()` clock. Idling starts anywhere. */
  let act: { kind: Act; since: number } | null = null;
  let hopAgain = false;
  let idling = false;
  const idleSince = performance.now() - Math.random() * IDLE_MS;
  let actEnd = 0,
    nextAct = 0;

  const doingOf = ({ move }: Mover) =>
    move.channel === 'act' ? act?.kind : idling ? 'idle' : undefined;
  const motionOf = ({ move, box, motions }: Mover, doing: Act | 'idle') => {
    if (motions[doing] === undefined) {
      const frames = typeof box.animate === 'function' ? keyframes(move, doing) : null;
      motions[doing] =
        frames &&
        box.animate(
          frames,
          doing === 'idle'
            ? { duration: IDLE_MS, iterations: Infinity }
            : { duration: ACT_MS[doing], fill: 'forwards' }
        );
      if (doing === 'idle' && motions.idle) motions.idle.playbackRate = pace;
    }
    return motions[doing];
  };
  /** Starts what movers should be doing, exactly in step with those already at it. */
  const start = (starting: readonly Mover[]) => {
    const now = performance.now();
    for (const mover of starting) {
      const doing = doingOf(mover);
      const animation = doing && motionOf(mover, doing);
      if (!animation) continue;
      animation.currentTime =
        doing === 'idle' ? ((now - idleSince) * pace) % IDLE_MS : now - act!.since;
      animation.play();
      for (const other of movers.values()) {
        const startTime = starting.includes(other) ? null : other.motions[doing]?.startTime;
        if (typeof startTime !== 'number') continue;
        animation.startTime = startTime;
        break;
      }
    }
  };
  const stop = ({ motions }: Mover, doing: Act | 'idle') => motions[doing]?.cancel();

  /** One at a time, and each ends where it began: there is never a jump from one to the next. */
  const perform = (kind: Act) => {
    if (act) {
      const landing = act.kind !== 'Hop' || performance.now() - act.since > ACT_MS.Hop / 2;
      if (kind === 'Hop' && landing) hopAgain = true;
      return;
    }
    act = { kind, since: performance.now() };
    start([...movers.values()].filter(({ move }) => move.channel === 'act'));
    window.clearTimeout(nextAct);
    // It starts with the next frame, so it also ends a little later
    actEnd = window.setTimeout(() => {
      movers.forEach(mover => stop(mover, kind));
      act = null;
      if (hopAgain) {
        hopAgain = false;
        perform('Hop');
      } else if (idling) planAct();
    }, ACT_MS[kind] + 50);
  };
  const planAct = () => {
    window.clearTimeout(nextAct);
    nextAct = window.setTimeout(() => perform(Math.random() < 0.5 ? 'Hop' : 'Squish'), actDelay());
  };

  return {
    prepare: async layers => {
      const shown = (layer: PlushieLayer) =>
        actors.some(actor => actor.layer.picture === layer.picture);
      await Promise.all(layers.filter(layer => !shown(layer)).map(draw));
    },
    show: layers => {
      const before = actors;
      const fresh: Mover[] = [];
      /** What each box holds now, back to front. */
      const holds = new Map<HTMLElement, HTMLElement[]>([[element, []]]);
      actors = layers.map(layer => {
        let holder: HTMLElement = element;
        layer.moves.forEach((move, index) => {
          const path = pathOf(layer, index + 1);
          let mover = movers.get(path);
          if (!mover) {
            const box = document.createElement('div');
            box.style.cssText = `position:absolute;top:0;left:0;width:0;height:0;transform-origin:0 0;will-change:transform`;
            mover = { move, box, motions: {} };
            movers.set(path, mover);
            fresh.push(mover);
          }
          if (!holds.has(mover.box)) {
            holds.set(mover.box, []);
            holds.get(holder)!.push(mover.box);
          }
          holder = mover.box;
        });
        const same = before.find(actor => actor.layer.picture === layer.picture);
        // Drawn already (and maybe being sharpened: that updates this very actor), or just now by
        // `prepare`
        const actor = same ?? { layer, canvas: drawings.get(layer)!.canvas };
        place(layer, actor.canvas);
        holds.get(holder)!.push(actor.canvas);
        return actor;
      });
      for (const [path, mover] of movers) {
        if (holds.has(mover.box)) continue;
        (['Hop', 'Squish', 'idle'] as const).forEach(doing => stop(mover, doing));
        mover.box.remove();
        movers.delete(path);
      }
      // Moving only what is out of place: a box put elsewhere starts its motion over
      for (const [holder, wanted] of holds) {
        for (const child of [...holder.children])
          if (!wanted.includes(child as HTMLElement)) child.remove();
        wanted.forEach((child, index) => {
          if (holder.children[index] !== child)
            holder.insertBefore(child, holder.children[index] ?? null);
        });
      }
      start(fresh);
      // It may have grown while they were drawn
      sharpen();
    },
    idle: on => {
      if (on === idling) return;
      idling = on;
      if (on) {
        start([...movers.values()].filter(({ move }) => move.channel !== 'act'));
        if (!act) planAct();
      } else {
        window.clearTimeout(nextAct);
        movers.forEach(mover => stop(mover, 'idle'));
      }
    },
    hop: () => perform('Hop'),
    dispose: () => {
      window.clearTimeout(actEnd);
      window.clearTimeout(nextAct);
      for (const { motions } of movers.values())
        Object.values(motions).forEach(animation => animation?.cancel());
      resized?.disconnect();
      element.remove();
    },
  };
}
