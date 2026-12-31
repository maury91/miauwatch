import { plushieOutline } from 'plushies';

import { type PlushieLook, seededRandom } from './look';
import { type Motion, rest } from './motion';
import { spriteCell, spriteUrl } from './sprites';

const atlas = new Image();
atlas.src = new URL('./fabrics.webp', import.meta.url).href;

// Atlas cell, texture contrast, fringe length in canvas pixels.
const materials = {
  plush: [0, 0.14, 1.6],
  felt: [1, 0.58, 1],
  velvet: [2, 0.88, 0],
  shaggy: [5, 0.19, 0],
  fleece: [4, 0.07, 6],
} as const;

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

// Build a height map of overlapping wool tufts. The pile leans away from
// the centre, so the tips turn into short streaks towards the silhouette.
function fleecePile(extent: number, centerY: number, random: () => number) {
  const pile = new Float32Array(512 * 512);
  const step = extent / 41;
  for (let row = -45; row <= 45; row++) {
    for (let col = -45; col <= 45; col++) {
      const x = (col + random() * 0.8) * step;
      const y = (row + random() * 0.8) * step;
      const size = step * (0.74 + random() * 0.28);
      const height = 0.76 + random() * 0.4;
      const distance = Math.hypot(x, y) / extent;
      const lean = 2.4 * Math.min(1, distance) ** 3;
      const dx = (x / extent) * lean,
        dy = (y / extent) * lean;
      const length = 1 + dx * dx + dy * dy;
      const u = 256 + x,
        v = centerY + y;
      const span = Math.ceil(size * Math.sqrt(length));
      for (let j = Math.max(0, Math.floor(v) - span); j <= Math.min(511, v + span); j++) {
        for (let i = Math.max(0, Math.floor(u) - span); i <= Math.min(511, u + span); i++) {
          const a = (i - u) / size,
            b = (j - v) / size;
          const d = a * a + b * b - (a * dx + b * dy) ** 2 / length;
          const index = j * 512 + i;
          pile[index] = Math.max(pile[index], height - d);
        }
      }
    }
  }
  return pile;
}

// Grow the coat from the lit surface, continuing the same fibres past the contour.
// Projecting gravity and radial lift together gives short tips above and long ones below.
function shaggyCoat(body: ImageData, extent: number, centerY: number, random: () => number) {
  const { data, width, height } = body;
  const roots = data.slice();
  for (let n = 0; n < extent * extent * 2.7; n++) {
    const x = random() * 2 - 1,
      y = random() * 2 - 1;
    const px = Math.round(width / 2 + x * extent),
      py = Math.round(centerY + y * extent);
    const root = 4 * (py * width + px);
    if (roots[root + 3] < 245) continue;
    const length = extent * (0.045 + random() * 0.085);
    const dx = length * (x * 0.62 + (random() - 0.5) * 0.24);
    const dy = length * (0.72 + y * 0.57 + (random() - 0.5) * 0.18);
    const steps = Math.ceil(Math.hypot(dx, dy));
    const shade = (random() - 0.51) * 0.46;
    const opacity = 0.32 + random() * 0.36;
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const u = px + t * dx,
        v = py + t * dy;
      if (u < 0 || u >= width || v < 0 || v >= height) break;
      const index = 4 * (Math.floor(v) * width + Math.floor(u));
      const alpha = opacity * (1 - t * t);
      const old = (data[index + 3] / 255) * (1 - alpha);
      for (let k = 0; k < 3; k++) {
        const color = roots[root + k];
        const strand = color + shade * (shade < 0 ? color : 255 - color);
        data[index + k] = (strand * alpha + data[index + k] * old) / (alpha + old);
      }
      data[index + 3] = 255 * (alpha + old);
    }
  }
}

const images = new Map<string, HTMLImageElement>();
export async function drawPlushie(canvas: HTMLCanvasElement, look: PlushieLook) {
  const c = canvas.getContext('2d')!;
  await atlas.decode();
  const random = seededRandom('fibres');
  const parts = ['cheeks', 'eyes', 'mouth', 'moustache', 'glasses', 'neck', 'pin', 'hat'] as const;
  const sprites = await Promise.all(
    parts.map(async part => {
      if (part === 'hat' && look.hat === 'cap') return null;
      const cell = spriteCell(
        part,
        part === 'cheeks' ? (look.cheeks ? 'blush' : 'none') : look[part]
      );
      if (!cell) return null;
      const { sheet, column, row } = cell;
      const url = spriteUrl(sheet, 3);
      let img = images.get(url);
      if (!img) {
        img = new Image();
        img.src = url;
        images.set(url, img);
      }
      await img.decode();
      const w = img.width / sheet.columns,
        h = img.height / sheet.rows;
      return (x: number, y: number, width: number, gap = 0) => {
        const height = (width * h) / w;
        // Separate paired features without stretching the individual eyes or cheeks.
        if (gap) {
          c.drawImage(
            img,
            column * w,
            row * h,
            w / 2,
            h,
            x - width / 2 - gap,
            y - height / 2,
            width / 2,
            height
          );
          c.drawImage(
            img,
            column * w + w / 2,
            row * h,
            w / 2,
            h,
            x + gap,
            y - height / 2,
            width / 2,
            height
          );
          return;
        }
        c.drawImage(img, column * w, row * h, w, h, x - width / 2, y - height / 2, width, height);
      };
    })
  );
  const [cheeks, eyes, mouth, moustache, glasses, neck, pin, hat] = sprites;
  // Frame the whole character together, keeping accessories in body coordinates.
  const hasHat = look.hat !== 'none';
  const scale = !hasHat
    ? 2.04
    : look.hat === 'cap' || look.hat === 'crown'
      ? 1.84
      : look.hat === 'beanie'
        ? 1.62
        : 1.69;
  const centerY = !hasHat ? 289 : look.hat === 'cap' || look.hat === 'crown' ? 314 : 329;
  c.setTransform(scale, 0, 0, scale, 256, centerY);
  const path = new Path2D();
  const points = plushieOutline(look.kind, { roundness: look.roundness });
  const radius = look.fabric === 'shaggy' ? 88 : 92;
  const top = Math.min(...points.map(([, y]) => -y * radius));
  const bottom = Math.max(...points.map(([, y]) => -y * radius));
  for (const [x, y] of points) path.lineTo(x * radius, -y * radius);
  path.closePath();
  c.fillStyle = look.color;
  c.fill(path);
  c.save();
  c.clip(path);
  // The key light falls from above; the rim follows even concave silhouettes.
  const light = c.createLinearGradient(0, top, 0, bottom);
  light.addColorStop(0, '#fff7e916');
  light.addColorStop(0.5, '#fff5ed00');
  light.addColorStop(1, '#23162b22');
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
  c.shadowColor = '#22182955';
  c.shadowBlur = scale * 32;
  c.shadowOffsetX = -scale * 6;
  c.shadowOffsetY = -scale * 19;
  c.fill(outside, 'evenodd');
  if (look.fabric === 'shaggy') {
    inset('#fff4e960', 12, 0, 6);
  } else if (look.fabric === 'fleece') {
    inset('#fff6de80', 14, 0, 7);
    inset('#201c1855', 40, 0, -29);
  } else {
    inset('#fff9efc8', 6, 0, 2);
    inset('#ffffffe0', 2, 0, 1);
  }
  c.restore();
  const [tile, contrast, fringe] = materials[look.fabric];
  const sample = document.createElement('canvas');
  sample.width = sample.height = 512;
  const texture = sample.getContext('2d')!;
  texture.drawImage(
    atlas,
    (tile % 3) * 512 + 6,
    Math.floor(tile / 3) * 512 + 6,
    500,
    500,
    0,
    0,
    512,
    512
  );
  const pixels = texture.getImageData(0, 0, 512, 512).data;
  const body = c.getImageData(0, 0, 512, 512);
  const rgba = body.data;
  const extent = radius * scale;
  const pile = look.fabric === 'fleece' ? fleecePile(extent, centerY, random) : null;
  const coordinate = (n: number) => Math.floor((1 + Math.min(1, Math.max(-1, n))) * 255.5);
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    const x = (((i / 4) % 512) - 256) / extent;
    const y = (Math.floor(i / 2048) - centerY) / extent;
    const warp = 0.78 + 0.22 * Math.min(1, x * x + y * y);
    const u = coordinate(x * warp),
      v = coordinate(y * warp);
    let tone = ((pixels[4 * (v * 512 + u)] - 132) * contrast) / 128;
    if (pile) {
      const index = i / 4;
      tone +=
        (pile[index] - 0.94) * 0.26 +
        (pile[index + 513] - pile[index - 513]) * 0.1 +
        (random() - 0.5) * 0.08;
    }
    for (let k = i; k < i + 3; k++) {
      const channel = rgba[k];
      rgba[k] += tone * (tone < 0 ? channel * 0.73 : (255 - channel) * 0.66);
    }
  }
  if (look.fabric === 'shaggy') shaggyCoat(body, extent, centerY, random);
  c.putImageData(body, 0, 0);
  // Pick up lit colours from just inside the contour, including the dark underside.
  c.save();
  c.resetTransform();
  c.lineWidth = 0.85;
  c.lineCap = 'round';
  for (let i = 0; fringe && i < points.length; i++) {
    const [x, y] = points[i],
      [nextX, nextY] = points[(i + 1) % points.length];
    const dx = (nextX - x) * extent,
      dy = (y - nextY) * extent;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const nx = -dy / length,
      ny = dx / length;
    for (let j = 0; j < length * 5; j++) {
      const t = random();
      const px = 256 + x * extent + dx * t - nx * 2,
        py = centerY - y * extent + dy * t - ny * 2;
      const index = 4 * (Math.round(py) * 512 + Math.round(px));
      if (!rgba[index + 3]) continue;
      c.strokeStyle =
        'rgba(' + rgba[index] + ',' + rgba[index + 1] + ',' + rgba[index + 2] + ',0.48)';
      const reach = 2 + fringe * random();
      const curl = (random() - 0.5) * fringe;
      c.beginPath();
      c.moveTo(px, py);
      c.quadraticCurveTo(
        px + nx * reach * 0.7,
        py + ny * reach * 0.7,
        px + nx * reach - ny * curl,
        py + ny * reach + nx * curl + fringe * 0.38
      );
      c.stroke();
    }
  }
  c.restore();
  c.shadowColor = '#25062544';
  c.shadowOffsetY = 2;
  c.shadowBlur = 4;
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
  const tie = look.neck === 'necktie';
  c.save();
  if (tie) c.scale(0.65, 1);
  neck?.(0, bottom * (tie ? 0.6 : 0.83), tie ? 105 : 59);
  c.restore();
  if (pin) {
    const head = ['flower', 'bow', 'heart'].includes(look.pin);
    const angle = ((head ? -130 : 35) * Math.PI) / 180;
    const dx = Math.cos(angle),
      dy = Math.sin(angle);
    let reach = 0;
    while (
      reach < radius * 2 &&
      c.isPointInPath(path, 256 + scale * (cx + reach * dx), centerY + scale * (cy + reach * dy))
    )
      reach++;
    const distance = reach * (head ? 0.74 : 0.6);
    pin(cx + dx * distance, cy + dy * distance, 27);
  }
  const peak = points.reduce((best, p) =>
    p[1] + 0.001 * p[0] > best[1] + 0.001 * best[0] ? p : best
  );
  const plateau = points.filter(
    ([x, y]) => peak[1] - y < 0.015 && Math.abs(x - peak[0]) < (look.kind === 'square' ? 2 : 0.35)
  );
  const peakX = (radius * plateau.reduce((sum, [x]) => sum + x, 0)) / plateau.length;
  function drawHat(sy: number) {
    c.translate(peakX, top);
    c.scale(Math.pow(sy, 0.35), Math.pow(sy, -0.7));
    c.translate(-peakX, -top);
    if (look.hat === 'none') return;
    if (look.hat === 'halo') {
      hat?.(peakX, top - 22, 86);
      return;
    }
    const width = look.hat === 'cap' ? 100 : hats[look.hat].width;
    const x = peakX;
    const y = top + (look.hat === 'cap' ? 9 : 6);
    c.save();
    c.clip(path);
    c.translate(x, y);
    c.rotate(0.18);
    c.scale(width * 0.41, 15);
    const shade = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    shade.addColorStop(0, '#2b0b2666');
    shade.addColorStop(1, '#2b0b2600');
    c.fillStyle = shade;
    c.fillRect(-1, -1, 2, 2);
    c.restore();

    c.save();
    c.translate(x, y);
    c.rotate(0.18);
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
    hat?.(150, 112.5, 300);
    c.restore();
  }

  const coat = document.createElement('canvas');
  coat.width = coat.height = 512;
  coat.getContext('2d')!.drawImage(canvas, 0, 0);
  const frame = ({ squash, hop, blink, lookX, lookY }: Motion) => {
    c.save();
    c.resetTransform();
    c.shadowColor = 'transparent';
    c.clearRect(0, 0, 512, 512);
    c.setTransform(scale, 0, 0, scale, 256, centerY);
    c.save();
    c.globalAlpha = 1 - hop * 3;
    c.translate(0, bottom - 2);
    c.scale(radius, 0.1 * radius);
    const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    shadow.addColorStop(0, '#09041680');
    shadow.addColorStop(1, '#09041600');
    c.fillStyle = shadow;
    c.fillRect(-1, -1, 2, 2);
    c.restore();

    const sy = 1 - (squash >= 0 ? 0.38 : 0.32) * squash;
    c.translate(0, bottom - (hop * 512) / scale);
    c.scale(1 / Math.sqrt(sy), sy);
    c.translate(0, -bottom);
    c.drawImage(coat, -256 / scale, -centerY / scale, 512 / scale, 512 / scale);
    c.shadowColor = '#25062544';
    c.save();
    c.translate(cx, cy - radius * ((lift[look.kind] ?? 0) + (look.faceY ?? 0)));
    c.translate(lookX * 10, lookY * 7);
    cheeks?.(0, 3, 48, 17);
    c.save();
    c.translate(lookX * 2, -9 + lookY * 2);
    c.scale(1, 1 - 0.93 * blink);
    eyes?.(0, 0, 43, 10);
    c.restore();
    mouth?.(0, moustache ? 16 : 13, 30);
    moustache?.(0, 7, 37);
    glasses?.(look.glasses === 'monocle' ? 18 : 0, -9, look.glasses === 'monocle' ? 46 : 90);
    c.restore();

    drawHat(sy);
    c.restore();
  };
  frame(rest);
  return frame;
}
