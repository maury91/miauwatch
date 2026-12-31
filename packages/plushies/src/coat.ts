import type { PlushieFabric } from './look';

/** Pictures are drawn on a square this many pixels wide. */
export const SIZE = 512;

/** What a coat is worked out from. Plain data: it is sent to a worker. */
export interface CoatJob {
  color: string;
  fabric: PlushieFabric;
  thickness?: number;
  /** The outline, around the body's centre. */
  points: readonly (readonly number[])[];
  /** Half the body's width in drawing units, `scale` pixels each. */
  radius: number;
  scale: number;
  centerY: number;
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** What the page and the worker each have their own of. */
export interface CoatTools {
  /** A `SIZE` squared canvas to draw on and read back. */
  context: () => Context;
  /** The picture with every fabric's texture. */
  atlas: () => Promise<CanvasImageSource>;
}

/** Called between short steps of the work, which may let the page handle keys and paint. */
export type Pace = () => Promise<void> | void;

// Texture contrast, fringe length in pixels.
const weaves = {
  plush: [0.08, 0.7],
  felt: [0.09, 0],
  velvet: [0.88, 0],
  shaggy: [0.19, 0],
  fleece: [0.07, 6],
} as const;

const AREA = SIZE * SIZE;

/** `seededRandom('fibres')`, able to go on from where an earlier run stopped. */
class Fibres {
  constructor(public state = 0) {
    if (state) return;
    this.state = 2166136261;
    for (const letter of 'fibres')
      this.state = Math.imul(this.state ^ letter.charCodeAt(0), 16777619);
  }
  next() {
    let { state } = this;
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    state ^= state >>> 16;
    this.state = state;
    return (state >>> 0) / 4294967296;
  }
}

const atlasTiles = { plush: 0, felt: 1, velvet: 2, shaggy: 5, fleece: 4 } as const;
/** Brightness of each fabric's texture, `SIZE` squared. */
const textures = new Map<PlushieFabric, Uint8Array>();
async function textureOf(fabric: PlushieFabric, { context, atlas }: CoatTools) {
  const known = textures.get(fabric);
  if (known) return known;
  const picture = await atlas();
  const tile = atlasTiles[fabric];
  const c = context();
  const left = (tile % 3) * SIZE + 6,
    top = Math.floor(tile / 3) * SIZE + 6;
  c.save();
  c.resetTransform();
  c.drawImage(picture, left, top, 500, 500, 0, 0, SIZE, SIZE);
  c.restore();
  const { data } = c.getImageData(0, 0, SIZE, SIZE);
  const texture = new Uint8Array(AREA);
  for (let i = 0; i < AREA; i++) texture[i] = data[4 * i];
  textures.set(fabric, texture);
  return texture;
}

/** The body in its colour, rounded by light and shade, before its fabric. */
function lightBody(c: Context, look: CoatJob) {
  const { points, radius, scale, centerY } = look;
  const top = Math.min(...points.map(([, y]) => -y * radius));
  const bottom = Math.max(...points.map(([, y]) => -y * radius));
  const path = new Path2D();
  for (const [x, y] of points) path.lineTo(x * radius, -y * radius);
  path.closePath();
  c.save();
  c.resetTransform();
  c.clearRect(0, 0, SIZE, SIZE);
  c.setTransform(scale, 0, 0, scale, SIZE / 2, centerY);
  c.fillStyle = look.color;
  c.fill(path);
  c.save();
  c.clip(path);
  // The key light falls from above; the rim follows even concave silhouettes.
  const light = c.createLinearGradient(0, top, 0, bottom);
  light.addColorStop(0, '#fff7e916');
  light.addColorStop(0.5, '#fff5ed00');
  const plush = look.fabric === 'plush';
  const felt = look.fabric === 'felt';
  light.addColorStop(1, plush || felt ? '#49291914' : '#23162b22');
  c.fillStyle = light;
  c.fill(path);
  const outside = new Path2D(path);
  outside.rect(-200, -200, 400, 400);
  function inset(color: string, blur: number, dx: number, dy: number) {
    c.fillStyle = color;
    c.shadowColor = color;
    c.shadowBlur = blur * scale;
    c.shadowOffsetX = dx * scale;
    c.shadowOffsetY = dy * scale;
    c.fill(outside, 'evenodd');
  }
  c.fillStyle = '#242030';
  c.shadowColor = plush || felt ? '#452a2048' : '#22182955';
  // More stuffing curves the body from further inside its edge.
  const stuffing = (look.thickness ?? 0.42) / 0.42;
  c.shadowBlur = scale * 32 * stuffing;
  c.shadowOffsetX = -scale * 6 * stuffing;
  c.shadowOffsetY = -scale * 19 * stuffing;
  c.fill(outside, 'evenodd');
  if (plush) {
    inset('#fff4dec0', 13, 0, 5);
    inset('#fffaf0db', 4, 0, 1);
  } else if (felt) {
    inset('#fff0da70', 23, 3, 10);
  } else if (look.fabric === 'shaggy') {
    inset('#fff4e960', 12, 0, 6);
  } else if (look.fabric === 'fleece') {
    inset('#fff6de80', 14, 0, 7);
    inset('#201c1855', 40, 0, -29);
  } else {
    inset('#fff9efc8', 6, 0, 2);
    inset('#ffffffe0', 2, 0, 1);
  }
  c.restore();
  c.restore();
}

/** A lit body, and its size in pixels. */
interface Body {
  rgba: Uint8ClampedArray<ArrayBuffer>;
  points: CoatJob['points'];
  extent: number;
  centerY: number;
}

// The pile needs fine strands, while felt varies over much broader patches: one seeded grain map
// at the appropriate scale for the material.
function makeGrain(fabric: 'felt' | 'plush', fibres: Fibres) {
  const size = fabric === 'plush' ? SIZE : 17;
  const field = new Uint8ClampedArray(size * size);
  for (let i = 0; i < field.length; i++) field[i] = fibres.next() * 255;
  if (fabric === 'plush') return field;
  const grain = new Uint8ClampedArray(AREA);
  const at = (n: number) => Math.min(size - 1, Math.max(0, ((n + 0.5) * size) / SIZE - 0.5));
  for (let y = 0; y < SIZE; y++) {
    const v = at(y),
      row = Math.min(size - 2, Math.floor(v)),
      below = v - row;
    for (let x = 0; x < SIZE; x++) {
      const u = at(x),
        col = Math.min(size - 2, Math.floor(u)),
        right = u - col;
      const i = row * size + col;
      grain[y * SIZE + x] =
        (field[i] * (1 - right) + field[i + 1] * right) * (1 - below) +
        (field[i + size] * (1 - right) + field[i + size + 1] * right) * below;
    }
  }
  return grain;
}

const grains = new Map<string, { grain: Uint8ClampedArray; state: number }>();
function grainFor(fabric: PlushieFabric, fibres: Fibres) {
  if (fabric !== 'plush' && fabric !== 'felt') return undefined;
  let known = grains.get(fabric);
  if (!known) {
    known = { grain: makeGrain(fabric, fibres), state: fibres.state };
    grains.set(fabric, known);
  }
  fibres.state = known.state;
  return known.grain;
}

// Build a height map of overlapping wool tufts. The pile leans away from
// the centre, so the tips turn into short streaks towards the silhouette.
async function fleecePile(extent: number, centerY: number, fibres: Fibres, pace: Pace) {
  const pile = new Float32Array(AREA);
  const step = extent / 41;
  for (let row = -45; row <= 45; row++) {
    await pace();
    for (let col = -45; col <= 45; col++) {
      const x = (col + fibres.next() * 0.8) * step;
      const y = (row + fibres.next() * 0.8) * step;
      const size = step * (0.74 + fibres.next() * 0.28);
      const height = 0.76 + fibres.next() * 0.4;
      const distance = Math.sqrt(x * x + y * y) / extent;
      const lean = 2.4 * Math.min(1, distance) ** 3;
      const dx = (x / extent) * lean,
        dy = (y / extent) * lean;
      const length = 1 + dx * dx + dy * dy;
      const u = SIZE / 2 + x,
        v = centerY + y;
      const span = Math.ceil(size * Math.sqrt(length));
      const left = Math.max(0, Math.floor(u) - span),
        right = Math.min(SIZE - 1, u + span);
      for (let j = Math.max(0, Math.floor(v) - span); j <= Math.min(SIZE - 1, v + span); j++) {
        const b = (j - v) / size;
        for (let i = left; i <= right; i++) {
          const a = (i - u) / size;
          const along = a * dx + b * dy;
          const tuft = height - (a * a + b * b - (along * along) / length);
          const index = j * SIZE + i;
          if (tuft > pile[index]) pile[index] = tuft;
        }
      }
    }
  }
  return pile;
}

/** How much lighter or darker the fabric makes each pixel of the body, whatever its colour. */
async function weave(
  { rgba, extent, centerY }: Body,
  fabric: PlushieFabric,
  texture: Uint8Array,
  fibres: Fibres,
  pace: Pace
) {
  const [contrast] = weaves[fabric];
  const grain = grainFor(fabric, fibres);
  await pace();
  const pile = fabric === 'fleece' ? await fleecePile(extent, centerY, fibres, pace) : null;
  const tones = new Float32Array(AREA);
  const coordinate = (n: number) => Math.floor((1 + Math.min(1, Math.max(-1, n))) * 255.5);
  for (let row = 0, index = 0; row < SIZE; row++) {
    if (row % 4 === 0) await pace();
    const y = (row - centerY) / extent;
    for (let col = 0; col < SIZE; col++, index++) {
      if (!rgba[4 * index + 3]) continue;
      const x = (col - SIZE / 2) / extent;
      const square = x * x + y * y;
      const warp = 0.78 + 0.22 * Math.min(1, square);
      const u = coordinate(x * warp),
        v = coordinate(y * warp);
      let tone = ((texture[v * SIZE + u] - 132) * contrast) / 128;
      if (grain && fabric === 'plush') {
        // Follow the nap from the centre out, with a slight downward bias.
        const offset = SIZE + Math.floor(x + fibres.next());
        const noise = grain[index] + grain[index + offset] + grain[index + 2 * offset] - 382.5;
        tone += noise * 0.00061 * (1 - 0.65 * Math.min(1, square * square));
      } else if (grain) {
        tone += (fibres.next() - 0.5) * 0.075 + (grain[index] - 128) * 0.0011;
      }
      if (pile)
        tone +=
          (pile[index] - 0.94) * 0.26 +
          (pile[index + SIZE + 1] - pile[index - SIZE - 1]) * 0.1 +
          (fibres.next() - 0.5) * 0.08;
      tones[index] = tone;
    }
  }
  return tones;
}

// Grow the coat from the lit surface, continuing the same fibres past the contour.
// Projecting gravity and radial lift together gives short tips above and long ones below.
async function growShaggy({ rgba, extent, centerY }: Body, fibres: Fibres, pace: Pace) {
  const roots = rgba.slice();
  for (let n = 0; n < extent * extent * 2.7; n++) {
    if (n % 256 === 0) await pace();
    const x = fibres.next() * 2 - 1,
      y = fibres.next() * 2 - 1;
    const px = Math.round(SIZE / 2 + x * extent),
      py = Math.round(centerY + y * extent);
    const root = 4 * (py * SIZE + px);
    if (!(roots[root + 3] >= 245)) continue;
    const length = extent * (0.045 + fibres.next() * 0.085);
    const dx = length * (x * 0.62 + (fibres.next() - 0.5) * 0.24);
    const dy = length * (0.72 + y * 0.57 + (fibres.next() - 0.5) * 0.18);
    const steps = Math.ceil(Math.sqrt(dx * dx + dy * dy));
    const shade = (fibres.next() - 0.51) * 0.46;
    const opacity = 0.32 + fibres.next() * 0.36;
    const strand = (color: number) => color + shade * (shade < 0 ? color : 255 - color);
    const red = strand(roots[root]),
      green = strand(roots[root + 1]),
      blue = strand(roots[root + 2]);
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const u = px + t * dx,
        v = py + t * dy;
      if (u < 0 || u >= SIZE || v < 0 || v >= SIZE) break;
      blend(
        rgba,
        4 * (Math.floor(v) * SIZE + Math.floor(u)),
        red,
        green,
        blue,
        opacity * (1 - t * t)
      );
    }
  }
}

function blend(
  rgba: Uint8ClampedArray,
  index: number,
  red: number,
  green: number,
  blue: number,
  alpha: number
) {
  const old = (rgba[index + 3] / 255) * (1 - alpha);
  const total = alpha + old;
  if (!total) return;
  rgba[index] = (red * alpha + rgba[index] * old) / total;
  rgba[index + 1] = (green * alpha + rgba[index + 1] * old) / total;
  rgba[index + 2] = (blue * alpha + rgba[index + 2] * old) / total;
  rgba[index + 3] = 255 * total;
}

// Short curled fibres along the contour. They pick up lit colours from just inside it,
// including the dark underside.
async function growFringe(
  { rgba, points, extent, centerY }: Body,
  fringe: number,
  fibres: Fibres,
  pace: Pace
) {
  const roots = rgba.slice();
  for (let i = 0; i < points.length; i++) {
    await pace();
    const [x, y] = points[i],
      [nextX, nextY] = points[(i + 1) % points.length];
    const dx = (nextX - x) * extent,
      dy = (y - nextY) * extent;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (!length) continue;
    const nx = -dy / length,
      ny = dx / length;
    for (let j = 0; j < length * 5; j++) {
      const t = fibres.next();
      const px = SIZE / 2 + x * extent + dx * t - nx * 2,
        py = centerY - y * extent + dy * t - ny * 2;
      const root = 4 * (Math.round(py) * SIZE + Math.round(px));
      if (!roots[root + 3]) continue;
      const reach = 2 + fringe * fibres.next();
      const curl = (fibres.next() - 0.5) * fringe;
      const bendX = nx * reach * 0.7,
        bendY = ny * reach * 0.7;
      const tipX = nx * reach - ny * curl,
        tipY = ny * reach + nx * curl + fringe * 0.38;
      const span = Math.sqrt(tipX * tipX + tipY * tipY) + 0.85;
      const steps = Math.ceil(span);
      // A fibre 0.85 px wide at 48%, its ink shared between the four pixels around each step
      const ink = (0.85 * 0.48 * span) / steps;
      for (let step = 0; step < steps; step++) {
        const s = (step + 0.5) / steps;
        const u = px + 2 * s * (1 - s) * bendX + s * s * tipX - 0.5,
          v = py + 2 * s * (1 - s) * bendY + s * s * tipY - 0.5;
        const col = Math.floor(u),
          row = Math.floor(v);
        if (col < 0 || row < 0 || col >= SIZE - 1 || row >= SIZE - 1) continue;
        for (let corner = 0; corner < 4; corner++) {
          const right = corner & 1,
            below = corner >> 1;
          const share = (right ? u - col : 1 - u + col) * (below ? v - row : 1 - v + row) * ink;
          blend(
            rgba,
            4 * ((row + below) * SIZE + col + right),
            roots[root],
            roots[root + 1],
            roots[root + 2],
            share
          );
        }
      }
    }
  }
}

/** A megabyte each: enough to go back and forth between a few shapes and fabrics. */
const MAX_WEAVES = 4;
const known = new Map<string, { tones: Float32Array; state: number }>();

/** Draws a body covered in its fabric: `SIZE` squared RGBA pixels. */
export async function makeCoat(job: CoatJob, tools: CoatTools, pace: Pace) {
  const { fabric, points, radius, scale, centerY } = job;
  const texture = await textureOf(fabric, tools);
  const c = tools.context();
  lightBody(c, job);
  const rgba = c.getImageData(0, 0, SIZE, SIZE).data;
  const body: Body = { rgba, points, extent: radius * scale, centerY };
  await pace();
  // The weave is the same in every colour
  const shape = JSON.stringify([fabric, points, scale, centerY]);
  let woven = known.get(shape);
  const fibres = new Fibres(woven?.state);
  if (!woven) {
    const tones = await weave(body, fabric, texture, fibres, pace);
    woven = { tones, state: fibres.state };
  }
  known.delete(shape);
  known.set(shape, woven);
  if (known.size > MAX_WEAVES) known.delete(known.keys().next().value!);
  const { tones } = woven;
  for (let index = 0, i = 0; index < AREA; index++, i += 4) {
    if (index % 4096 === 0) await pace();
    const tone = tones[index];
    if (!tone || !rgba[i + 3]) continue;
    for (let k = i; k < i + 3; k++)
      rgba[k] += tone * (tone < 0 ? rgba[k] * 0.73 : (255 - rgba[k]) * 0.66);
  }
  if (fabric === 'shaggy') await growShaggy(body, fibres, pace);
  const [, fringe] = weaves[fabric];
  if (fringe) await growFringe(body, fringe, fibres, pace);
  return rgba;
}
