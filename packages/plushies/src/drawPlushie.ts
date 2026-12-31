import { makeBackPanel } from './backAccessory';
import { SIZE } from './coat';
import { coatFor } from './coatMaker';
import { type PlushieLook } from './look';
import { type Channel, type Motion, rest } from './motion';
import { plushieOutline } from './outline';
import { spriteCell, spriteUrl } from './sprites';
import { addToyDetails } from './toyDetails';

/** Where a point of the picture goes: x' = a·x + c·y + e, y' = b·x + d·y + f, in pixels. */
export type Matrix = readonly [number, number, number, number, number, number];

/** One way a layer moves. */
export interface PlushieMove {
  channel: Channel;
  /** Moves with the same key are the same. */
  key: string;
  pose: (motion: Motion) => { matrix: Matrix; opacity?: number };
}

/**
 * One part of a Plushie, drawn once at rest. Moving the Plushie only moves its layers, which a
 * graphics chip does without drawing any of them again.
 */
export interface PlushieLayer {
  /** Layers with the same picture look the same. */
  picture: string;
  /** How it moves, from the whole Plushie's moves to its own. Neighbours share the first ones. */
  moves: readonly PlushieMove[];
  /** Draws it, the first time it is asked for: nothing is loaded for it until then. */
  canvas: () => Promise<HTMLCanvasElement>;
  /** Its place in the picture, in whole pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
}

type Context = CanvasRenderingContext2D;

// Brim coordinates in a 300 × 225 sprite cell. Trim the visible hollow underside
// along a shallow curve, leaving the tassels and pom-pom outside the cut.
const hats = {
  cowboy: { width: 139, left: 22, right: 278, edge: 126, middle: 171 },
  beanie: { width: 127, left: 55, right: 245, edge: 186, middle: 173 },

  top: { width: 108, left: 39, right: 261, edge: 180, middle: 177 },
  party: { width: 95, left: 71, right: 229, edge: 191, middle: 186 },
  crown: { width: 88, left: 53, right: 247, edge: 190, middle: 181 },
  santa: { width: 133, left: 22, right: 216, edge: 187, middle: 173 },
  graduation: { width: 126, left: 68, right: 230, edge: 161, middle: 145 },
  fez: { width: 97, left: 45, right: 192, edge: 184, middle: 168 },
  hardhat: { width: 128, left: 30, right: 270, edge: 181, middle: 171 },
  fireman: { width: 124, left: 18, right: 282, edge: 179, middle: 166 },
} satisfies Record<Exclude<PlushieLook['hat'], 'none' | 'halo' | 'cap'>, object>;

const toyHatFit: Partial<Record<PlushieLook['kind'], { size: number; depth: number }>> = {
  egg: { size: 0.85, depth: 16 },
  drop: { size: 0.71, depth: 30 },
  triangle: { size: 0.79, depth: 19 },
  pill: { size: 0.76, depth: 14 },
};

const identity: Matrix = [1, 0, 0, 1, 0, 0];
/** Does `b`, then `a`. */
const after = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];
/** Scales by `sx` and `sy` (turning by `angle` first) around a point that then moves by `dx`, `dy`. */
function around(x: number, y: number, sx: number, sy: number, dx = 0, dy = 0, angle = 0): Matrix {
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const a = sx * cos,
    b = sy * sin,
    c = -sx * sin,
    d = sy * cos;
  return [a, b, c, d, x + dx - a * x - c * y, y + dy - b * x - d * y];
}

function newCanvas(width: number, height = width) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** The values kept are the last ones used. */
function remember<T>(known: Map<string, T>, key: string, value: T, most: number) {
  known.delete(key);
  known.set(key, value);
  if (known.size > most) known.delete(known.keys().next().value!);
  return value;
}

/** The pictures of single options, cut from their sheets. */
const cells = new Map<string, HTMLCanvasElement>();
const MAX_CELLS = 24;
const sheets = new Map<string, Promise<HTMLImageElement>>();
function loadSheet(url: string) {
  let sheet = sheets.get(url);
  if (!sheet) {
    const image = new Image();
    image.src = url;
    sheet = image.decode().then(() => image);
    sheets.set(url, sheet);
    // Fetched afresh the next time a picture needs it
    sheet.catch(() => sheets.delete(url));
  }
  return sheet;
}
async function loadCell(part: Parameters<typeof spriteCell>[0], option: string) {
  const cell = spriteCell(part, option);
  if (!cell) return null;
  const key = `${part} ${option}`;
  const known = cells.get(key);
  if (known) return remember(cells, key, known, MAX_CELLS);
  const { sheet, column, row } = cell;
  const image = await loadSheet(spriteUrl(sheet, 3));
  const width = image.width / sheet.columns,
    height = image.height / sheet.rows;
  const canvas = newCanvas(width, height);
  canvas
    .getContext('2d')!
    .drawImage(image, column * width, row * height, width, height, 0, 0, width, height);
  return remember(cells, key, canvas, MAX_CELLS);
}

/** Draws an option centred on a point; `gap` moves its halves apart without stretching them. */
function stamp(
  c: Context,
  cell: HTMLCanvasElement | null,
  x: number,
  y: number,
  width: number,
  gap = 0
) {
  if (!cell) return;
  const { width: w, height: h } = cell;
  const height = (width * h) / w;
  const top = y - height / 2;
  if (!gap) {
    c.drawImage(cell, x - width / 2, top, width, height);
    return;
  }
  c.drawImage(cell, 0, 0, w / 2, h, x - width / 2 - gap, top, width / 2, height);
  c.drawImage(cell, w / 2, 0, w / 2, h, x + gap, top, width / 2, height);
}

/** Where everything goes. Drawing units are centred on the body, `scale` pixels each. */
function frameLook(look: PlushieLook) {
  const { style = 'classic', back = 'none' } = look;
  const toy = style !== 'classic';
  // Frame the whole character together, keeping accessories in body coordinates.
  const hasHat = look.hat !== 'none';
  const baseScale = !hasHat
    ? 2.04
    : look.hat === 'cap' || look.hat === 'crown'
      ? 1.84
      : look.hat === 'beanie'
        ? 1.62
        : 1.69;

  const points = plushieOutline(look.kind, look.roundness);
  const radius = look.fabric === 'shaggy' ? 88 : 92;
  const top = Math.min(...points.map(([, y]) => -y * radius));
  const bottom = Math.max(...points.map(([, y]) => -y * radius));
  // Short silhouettes can fill more of the frame without clipping the sides.
  const halfWidth = radius * Math.max(...points.map(([x]) => Math.abs(x)));
  const fullScale = Math.min(
    back !== 'none' ? 226 / (halfWidth + 62) : Infinity,
    toy ? 1.77 : 2.54,
    baseScale * ((2 * radius) / (bottom - top)) ** 0.45
  );
  // A larger hat needs headroom: draw everything smaller, standing on the same ground.
  const hatSize = look.hatSize ?? 1;
  const scale = hasHat ? fullScale / (1 + 0.3 * Math.max(0, hatSize - 1)) : fullScale;
  const centerY =
    (!hasHat ? 289 : look.hat === 'cap' || look.hat === 'crown' ? 314 : 329) +
    bottom * (fullScale - scale);
  return { toy, points, radius, top, bottom, halfWidth, hatSize, scale, centerY };
}
type Frame = ReturnType<typeof frameLook>;

/** Bodies covered in their fabric, a megabyte each: changing a face or a pin needs no new one. */
const coats = new Map<string, HTMLCanvasElement>();
const MAX_COATS = 6;

const coatKey = (look: PlushieLook, { scale, centerY }: Frame) =>
  JSON.stringify([
    [look.kind, look.roundness, look.fabric, scale, centerY],
    [look.color, look.thickness, look.style, look.feet],
  ]);

async function coatOf(look: PlushieLook, frame: Frame) {
  const { style = 'classic', feet = true, color, fabric, kind, thickness } = look;
  const { points, radius, scale, centerY } = frame;
  const key = coatKey(look, frame);
  const known = coats.get(key);
  if (known) return remember(coats, key, known, MAX_COATS);
  const pixels = await coatFor({ color, fabric, thickness, points, radius, scale, centerY });
  const coat = newCanvas(SIZE);
  const c = coat.getContext('2d')!;
  c.putImageData(new ImageData(pixels, SIZE, SIZE), 0, 0);
  if (style !== 'classic') {
    c.setTransform(scale, 0, 0, scale, SIZE / 2, centerY);
    c.shadowColor = '#25062544';
    c.shadowOffsetY = 2;
    c.shadowBlur = 4;
    addToyDetails(c, style, kind, points, radius, scale, centerY, feet);
  }
  return remember(coats, key, coat, MAX_COATS);
}

const panels = new Map<string, HTMLCanvasElement>();
function backPanel(back: Parameters<typeof makeBackPanel>[0]) {
  return remember(panels, back, panels.get(back) ?? makeBackPanel(back), 4);
}

let turns: Promise<unknown> = Promise.resolve();
/** Drawing takes turns, letting the page handle keys and paint in between. */
const turn = () => (turns = turns.then(() => new Promise(resolve => setTimeout(resolve))));

/** A look's layers, back to front, to be drawn when needed. */
export function plushieLayers(look: PlushieLook): PlushieLayer[] {
  const { back = 'none' } = look;
  const frame = frameLook(look);
  const { toy, points, radius, top, bottom, halfWidth, hatSize, scale, centerY } = frame;
  const path = new Path2D();
  for (const [x, y] of points) path.lineTo(x * radius, -y * radius);
  path.closePath();
  const moustached = look.moustache !== 'none',
    glassed = look.glasses !== 'none';

  const layers: PlushieLayer[] = [];
  /**
   * Adds a layer covering a box given in drawing units, painted with what `load` brings.
   */
  function layer<Parts>(
    picture: readonly unknown[],
    moves: readonly PlushieMove[],
    [left, up, right, down]: readonly [number, number, number, number],
    load: () => Promise<Parts> | Parts,
    paint: (c: Context, parts: Parts) => void
  ) {
    const x = Math.max(0, Math.floor(SIZE / 2 + left * scale)),
      y = Math.max(0, Math.floor(centerY + up * scale));
    const width = Math.min(SIZE, Math.ceil(SIZE / 2 + right * scale)) - x,
      height = Math.min(SIZE, Math.ceil(centerY + down * scale)) - y;
    if (width <= 0 || height <= 0) return;
    let drawn: Promise<HTMLCanvasElement> | undefined;
    const draw = async () => {
      const parts = await load();
      await turn();
      const canvas = newCanvas(width, height);
      const c = canvas.getContext('2d')!;
      c.setTransform(scale, 0, 0, scale, SIZE / 2 - x, centerY - y);
      paint(c, parts);
      return canvas;
    };
    layers.push({
      picture: JSON.stringify([picture, x, y, width, height]),
      moves,
      canvas: () => (drawn ??= draw()),
      x,
      y,
      width,
      height,
    });
  }
  function softShadow(c: Context) {
    c.shadowColor = '#25062544';
    c.shadowOffsetY = 2;
    c.shadowBlur = 4;
  }

  /** A move given in drawing units. `name` is all it depends on besides the frame. */
  const move = (
    channel: Channel,
    name: readonly unknown[],
    pose: (motion: Motion) => Matrix,
    opacity?: (motion: Motion) => number
  ): PlushieMove => ({
    channel,
    key: JSON.stringify([channel, name, bottom, scale, centerY]),
    pose: motion => {
      const [a, b, k, d, e, f] = pose(motion);
      return {
        matrix: [
          a,
          b,
          k,
          d,
          e * scale + (1 - a) * (SIZE / 2) - k * centerY,
          f * scale + (1 - d) * centerY - b * (SIZE / 2),
        ],
        opacity: opacity?.(motion),
      };
    },
  });
  const stretch = ({ squash }: Motion) => 1 - (squash >= 0 ? 0.38 : 0.32) * squash;
  /** The body squashes on its base and leaves the ground with it. */
  const body = [
    move('act', ['body'], motion => {
      const sy = stretch(motion);
      const sx = Math.min(1 / Math.sqrt(sy), 2.55 / scale);
      return around(0, bottom, sx, sy, 0, (-motion.hop * SIZE) / scale);
    }),
    move('breath', ['body'], ({ breath }) => {
      const sy = 1 - 0.03 * breath;
      return around(0, bottom, 1 / Math.sqrt(sy), sy);
    }),
  ];

  layer(
    ['shadow', scale, centerY],
    [
      move(
        'act',
        ['ground'],
        () => identity,
        ({ hop }) => Math.max(0, 1 - hop * 3)
      ),
    ],
    [-radius, bottom - 2 - 0.1 * radius, radius, bottom - 2 + 0.1 * radius],
    () => null,
    c => {
      c.translate(0, bottom - 2);
      c.scale(radius, 0.1 * radius);
      const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      shadow.addColorStop(0, '#09041680');
      shadow.addColorStop(1, '#09041600');
      c.fillStyle = shadow;
      c.fillRect(-1, -1, 2, 2);
    }
  );

  if (back === 'cape') {
    const width = halfWidth + 52;
    const height = (bottom - top) * 0.8;
    const up = bottom - height * 1.25;
    layer(
      ['cape', scale, centerY],
      body,
      [-width, up, width, up + (height * 4) / 3],
      () => backPanel(back),
      (c, panel) => c.drawImage(panel, -width, up, width * 2, (height * 4) / 3)
    );
  } else if (back !== 'none') {
    const root = halfWidth - 8;
    for (const side of [-1, 1])
      layer(
        [back, side, scale, centerY],
        [
          ...body,
          move('act', ['wing', side, root], motion =>
            around(
              side * root,
              0,
              1,
              1,
              0,
              0,
              side * ((stretch(motion) - 1) * 0.52 - motion.hop * 1.6)
            )
          ),
        ],
        side < 0 ? [-root - 76, -96, 36 - root, 96] : [root - 36, -96, root + 76, 96],
        () => backPanel(back),
        (c, panel) => {
          c.scale(side, 1);
          c.drawImage(panel, root - 36, -96, 112, 192);
        }
      );
  }

  // Use the area centroid rather than the bounding box for asymmetric shapes.
  let area = 0,
    sumX = 0,
    sumY = 0;
  points.forEach(([x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    const cross = x * v - u * y;
    area += cross;
    sumX += (x + u) * cross;
    sumY += (y + v) * cross;
  });
  const cx = (radius * sumX) / (3 * area),
    cy = (-radius * sumY) / (3 * area);
  const lift: Partial<Record<PlushieLook['kind'], number>> = {
    triangle: 0.2,
    heart: 0.14,
    star: 0.06,
    cloud: 0.04,
    ghost: 0.1,
    drop: -0.02,
    arch: 0.08,
    bean: -0.04,
  };
  const faceY = cy - radius * ((lift[look.kind] ?? 0) + (look.faceY ?? 0));
  // Larger eyes move apart and push the mouth down; cheeks and glasses follow the eyes.
  const eyeSize = look.eyeSize ?? (toy && !glassed ? 1.32 : 1);
  const spread = (look.eyeSpacing ?? 1) * Math.max(0.8, eyeSize);
  const drop = 3.7 * (eyeSize - 1);
  const mouthY = (moustached ? 16 : 13) + drop;
  const [eyesWidth, eyesGap] = look.eyes === 'oval' ? [34, 11] : [43, 10];
  const eyeX = eyesWidth / 4 + eyesGap;
  // The box is the whole picture: the coat may reach anywhere in it
  const whole = [
    -SIZE / 2 / scale,
    -centerY / scale,
    SIZE / 2 / scale,
    (SIZE - centerY) / scale,
  ] as const;
  layer(
    [
      'coat',
      coatKey(look, frame),
      look.neck,
      look.pin,
      look.eyes,
      look.moustache,
      eyeSize,
      look.faceY,
    ],
    body,
    whole,
    () =>
      Promise.all([coatOf(look, frame), loadCell('neck', look.neck), loadCell('pin', look.pin)]),
    (c, [body, neck, pin]) => {
      c.save();
      c.resetTransform();
      c.drawImage(body, 0, 0);
      c.restore();
      softShadow(c);
      // Fit the visible neckwear below the mouth, including clearance for a downward glance.
      if (neck) {
        const tie = look.neck === 'necktie';
        const hem = bottom + (look.fabric === 'shaggy' ? 3 : -3);
        const start = Math.max(faceY + mouthY + 10, hem - (tie ? 63 : 30));
        const height = Math.max(0, hem - start);
        c.save();
        const knot = Math.min(5, height * 0.18);
        if (tie) {
          c.beginPath();
          c.rect(-20, start + knot + 1, 40, height);
          c.clip();
        }
        c.translate(0, start + height / 2);
        c.scale(tie ? 0.65 : Math.min(1, height / 22), height / (tie ? 63 : 30));
        stamp(c, neck, 0, 0, tie ? 105 : 59);
        c.restore();
        // Preserve the round knot when the blade is shortened for a shallow body.
        if (tie && knot > 0) {
          c.save();
          c.translate(0, start + knot);
          const red = c.createRadialGradient(-knot * 0.35, -knot * 0.5, 0, 0, 0, knot);
          red.addColorStop(0, '#ff7468');
          red.addColorStop(1, '#ac1625');
          c.fillStyle = red;
          c.beginPath();
          c.arc(0, 0, knot, 0, 2 * Math.PI);
          c.fill();
          c.restore();
        }
      }
      if (pin) {
        const head = ['flower', 'bow', 'heart'].includes(look.pin);
        const angle = ((head ? -130 : 35) * Math.PI) / 180;
        const dx = Math.cos(angle),
          dy = Math.sin(angle);
        let reach = 0;
        while (
          reach < radius * 2 &&
          c.isPointInPath(
            path,
            SIZE / 2 + scale * (cx + reach * dx),
            centerY + scale * (cy + reach * dy)
          )
        )
          reach++;
        const distance = reach * (head ? 0.74 : 0.6);
        stamp(c, pin, cx + dx * distance, cy + dy * distance, 27);
      }
    }
  );

  const face = [
    ...body,
    move('look', ['face'], ({ lookX, lookY }) => [1, 0, 0, 1, lookX * 10, lookY * 7]),
  ];
  const lens = Math.max(0.85, eyeSize);
  const faceHalf = Math.max(48, 48 * spread, 45 * spread, 26 * eyeSize + eyeX * spread) + 8;
  const faceBox = [
    cx - faceHalf,
    faceY - 26 * lens - 14,
    cx + faceHalf,
    faceY + 34 + drop,
  ] as const;
  /** What the size and place of everything on the face come from. */
  const facePlace = [cx, faceY, eyeX, eyeSize, spread, scale, centerY];
  if (look.cheeks)
    layer(
      ['cheeks', ...facePlace],
      face,
      faceBox,
      () => loadCell('cheeks', 'blush'),
      (c, cheeks) => {
        softShadow(c);
        c.translate(cx, faceY);
        stamp(c, cheeks, 0, 3, 48, 17 + eyeX * (spread - 1));
      }
    );
  const eyeY = faceY - 9;
  layer(
    ['eyes', look.eyes, toy, ...facePlace],
    [
      ...face,
      move('look', ['eyes'], ({ lookX, lookY }) => [1, 0, 0, 1, lookX * 2, lookY * 2]),
      move('blink', ['eyes', eyeY], ({ blink }) => around(0, eyeY, 1, 1 - 0.93 * blink)),
    ],
    [cx - faceHalf, eyeY - 26 * lens, cx + faceHalf, eyeY + 26 * lens],
    () => loadCell('eyes', look.eyes),
    (c, eyes) => {
      softShadow(c);
      c.translate(cx, eyeY);
      if (look.eyes === 'dot') {
        c.scale(eyeSize, eyeSize);
        for (const side of [-1, 1]) {
          const x = (side * eyeX * spread) / eyeSize;
          const bead = c.createRadialGradient(x - 2, -2, 0, x, 0, 7);
          bead.addColorStop(0, '#55504d');
          bead.addColorStop(0.65, '#282525');
          bead.addColorStop(1, '#161415');
          c.fillStyle = bead;
          c.beginPath();
          c.arc(x, 0, 7, 0, Math.PI * 2);
          c.fill();
          if (toy) {
            c.fillStyle = '#fffaf1';
            c.beginPath();
            c.arc(x - 2, -2.5, 1.9, 0, 2 * Math.PI);
            c.fill();
            c.beginPath();
            c.arc(x + 2, 2, 0.85, 0, 2 * Math.PI);
            c.fill();
          }
        }
      } else {
        stamp(c, eyes, 0, 0, eyesWidth * eyeSize, eyeX * spread - (eyesWidth * eyeSize) / 4);
      }
    }
  );
  if (look.mouth !== 'none' || moustached || glassed)
    layer(
      ['front', look.mouth, look.moustache, look.glasses, ...facePlace],
      face,
      faceBox,
      () =>
        Promise.all([
          loadCell('mouth', look.mouth),
          loadCell('moustache', look.moustache),
          loadCell('glasses', look.glasses),
        ]),
      (c, [mouth, moustache, glasses]) => {
        softShadow(c);
        c.translate(cx, faceY);
        stamp(c, mouth, 0, mouthY, 30);
        stamp(c, moustache, 0, 7 + drop, 37);
        if (look.glasses === 'monocle') stamp(c, glasses, 18 * spread, -9, 46 * lens);
        else {
          c.translate(0, -9);
          c.scale(spread, lens);
          stamp(c, glasses, 0, 0, 90);
        }
      }
    );

  const peak = points.reduce((best, p) =>
    p[1] + 0.001 * p[0] > best[1] + 0.001 * best[0] ? p : best
  );
  const plateau = points.filter(
    ([x, y]) => peak[1] - y < 0.015 && Math.abs(x - peak[0]) < (look.kind === 'square' ? 2 : 0.35)
  );
  const peakX = (radius * plateau.reduce((sum, [x]) => sum + x, 0)) / plateau.length;
  // Fit the brim between the ears and leave enough overlap to hide the tip
  // of a pointed head, even while the body stretches during a hop.
  const fit = toy ? toyHatFit[look.kind] : undefined;
  const tilt = fit ? 0.08 : 0.18;
  const fittedSize = hatSize * (fit?.size ?? 1);
  function drawHat(c: Context, hat: HTMLCanvasElement | null) {
    if (look.hat === 'none') return;
    if (look.hat === 'halo') {
      stamp(c, hat, peakX, top - 22 * hatSize, 86 * hatSize);
      return;
    }
    const width = look.hat === 'cap' ? 100 : hats[look.hat].width;
    const x = peakX;
    // A shallow crown can only cover part of the tip.
    const maxDepth = look.hat === 'cap' ? 15 : look.hat === 'beanie' ? 30 : 21;
    const depth = fit ? Math.min(fit.depth, maxDepth) : look.hat === 'cap' ? 9 : 6;
    const y = top + depth * hatSize;
    c.save();
    c.clip(path);
    c.translate(x, y);
    c.rotate(tilt);
    c.scale(width * 0.41 * fittedSize, 15 * fittedSize);
    const shade = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    shade.addColorStop(0, '#2b0b2666');
    shade.addColorStop(1, '#2b0b2600');
    c.fillStyle = shade;
    c.fillRect(-1, -1, 2, 2);
    c.restore();

    c.save();
    c.translate(x, y);
    c.rotate(tilt);
    c.scale(fittedSize, fittedSize);
    if (look.hat === 'cap') {
      // The picker shows a front view. Draw the turned bill in profile.
      const denim = c.createLinearGradient(-18, -28, 16, 6);
      denim.addColorStop(0, '#96caff');
      denim.addColorStop(0.55, '#548de9');
      denim.addColorStop(1, '#3059aa');
      c.fillStyle = denim;
      c.fill(new Path2D('M-34 0 C-33 -36 32 -39 34 0 Q0 -3 -34 0'));
      c.strokeStyle = '#234d9999';
      c.lineWidth = 0.8;
      c.stroke(new Path2D('M0 -27 Q-7 -18 -6 -1 M0 -27 Q22 -21 26 0'));
      c.fillStyle = '#80b5fc';
      const bill = new Path2D('M-5 -1 Q12 -3 34 0 Q74 15 33 10 Q10 8 -5 -1');
      c.fill(bill);
      c.stroke(bill);
      c.restore();
      return;
    }
    const { left, right, edge, middle } = hats[look.hat];
    const unit = width / 300;
    c.scale(unit, unit * (look.hat === 'cowboy' ? 0.72 : 0.86));
    c.translate(look.hat === 'santa' ? -120 : -150, -middle);
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(300, 0);
    c.lineTo(300, 225);
    c.lineTo(right, 225);
    c.lineTo(right, edge);
    c.quadraticCurveTo((left + right) / 2, 2 * middle - edge, left, edge);
    c.lineTo(left, 225);
    c.lineTo(0, 225);
    c.closePath();
    c.clip();
    c.shadowColor = 'transparent';
    stamp(c, hat, 150, 112.5, 300);
    c.restore();
  }

  if (look.hat !== 'none')
    layer(
      ['hat', look.hat, toy, look.kind, look.roundness, look.fabric, hatSize, scale, centerY],
      [
        ...body,
        move('act', ['hat', peakX, top], motion => {
          const sy = stretch(motion);
          return around(peakX, top, sy ** 0.35, sy ** -0.7);
        }),
      ],
      [peakX - 90 * hatSize, top - 110 * hatSize, peakX + 90 * hatSize, top + 60 * hatSize],
      () => (look.hat === 'cap' ? null : loadCell('hat', look.hat)),
      (c, hat) => {
        softShadow(c);
        drawHat(c, hat);
      }
    );
  return layers;
}

/** Draws a look on a canvas and returns what draws it again in another pose. */
export async function drawPlushie(canvas: HTMLCanvasElement, look: PlushieLook) {
  const c = canvas.getContext('2d')!;
  const parts = await Promise.all(
    plushieLayers(look).map(async layer => ({ part: await layer.canvas(), layer }))
  );
  const paint = (motion: Motion) => {
    c.resetTransform();
    c.globalAlpha = 1;
    c.clearRect(0, 0, SIZE, SIZE);
    for (const { part, layer } of parts) {
      let matrix = identity,
        alpha = 1;
      for (const { pose } of layer.moves) {
        const { matrix: next, opacity = 1 } = pose(motion);
        matrix = after(matrix, next);
        alpha *= opacity;
      }
      c.globalAlpha = alpha;
      c.setTransform(...matrix);
      c.drawImage(part, layer.x, layer.y);
    }
  };
  paint(rest);
  return paint;
}
