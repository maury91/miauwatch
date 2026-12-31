import type { PlushieLook, ToyStyle } from './look';

// Distance from the centreline in outline units. Follow the upper contour
// at that point so changes in roundness move the ears with the head.
const earFit: Partial<
  Record<PlushieLook['kind'], { spacing: number; size: number; lift: number }>
> = {
  egg: { spacing: 0.44, size: 1, lift: 0 },
  blob: { spacing: 0.49, size: 1, lift: 0 },
  drop: { spacing: 0.28, size: 0.86, lift: 13 },
  triangle: { spacing: 0.35, size: 0.86, lift: 4 },
  pill: { spacing: 0.35, size: 0.83, lift: 0 },
  cloud: { spacing: 0.45, size: 1, lift: 0 },
};

// Cut the ears and paws from the same material as the body before adding the face.
export function addToyDetails(
  c: CanvasRenderingContext2D,
  style: Exclude<ToyStyle, 'classic'>,
  kind: PlushieLook['kind'],
  points: number[][],
  radius: number,
  scale: number,
  centerY: number,
  feet: boolean
) {
  const fabric = document.createElement('canvas');
  fabric.width = fabric.height = 96;
  fabric.getContext('2d')!.drawImage(c.canvas, 208, centerY - 48, 96, 96, 0, 0, 96, 96);
  const kitten = style === 'kitten';
  const ear = new Path2D(
    kitten
      ? kind === 'drop' || kind === 'triangle'
        ? 'M-22 8 Q-31 -5 -6 -37 Q0 -45 7 -36 Q29 -9 24 6 Q19 21 0 25 Q-18 25 -22 8 Z'
        : 'M-28 13 Q-27 -9 -6 -37 Q0 -45 7 -36 Q29 -9 28 13 Z'
      : 'M-27 0 A27 27 0 1 0 27 0 A27 27 0 1 0 -27 0'
  );
  const paw = new Path2D();
  paw.ellipse(0, 0, 17, 19, 0, 0, 2 * Math.PI);
  function pad(shape: Path2D) {
    c.save();
    c.clip(shape);
    if (shape === paw) c.drawImage(fabric, -48, -48, 96, 96);
    const shade = c.createRadialGradient(-5, -8, 2, 0, 0, shape === paw ? 21 : 32);
    shade.addColorStop(0, '#fff5dc50');
    shade.addColorStop(0.55, '#ffffff00');
    shade.addColorStop(1, '#50142b72');
    c.fillStyle = shade;
    c.fill(shape);
    if (shape === ear) c.drawImage(fabric, -48, -48, 96, 96);
    c.restore();
  }
  const fit = earFit[kind];
  const upper = fit ? points.filter(([, y]) => y > 0) : points;
  for (const side of [-1, 1]) {
    const earScore = ([x, y]: number[]) =>
      fit ? -Math.abs(x * side - fit.spacing) : side * x * 0.87 + y - Math.abs(x * side - 0.63);
    const [x, y] = upper.reduce((a, b) => (earScore(a) > earScore(b) ? a : b));
    c.save();
    c.translate(x * radius, -y * radius + 3 - (fit?.lift ?? 0));
    c.rotate(side * (kitten ? (fit ? 0.28 : 0.44) : 0.25));
    if (fit) c.scale(fit.size, fit.size);
    // Composite behind the silhouette, from the seam to the outer fabric.
    c.globalCompositeOperation = 'destination-over';
    c.save();
    c.scale(0.59, 0.62);
    c.setLineDash([3, 3]);
    c.lineWidth = 1.6;
    c.strokeStyle = '#ffeed5';
    c.stroke(ear);
    const pink = c.createLinearGradient(0, -24, 0, 10);
    pink.addColorStop(0, '#ffa5a1');
    pink.addColorStop(1, '#ffd7bc');
    c.fillStyle = pink;
    c.fill(ear);
    c.restore();
    pad(ear);
    c.restore();
    if (!feet) continue;
    const pawScore = ([x, y]: number[]) => side * x * 0.5 - y - Math.abs(x * side - 0.45);
    const [px, py] = points.reduce((a, b) => (pawScore(a) > pawScore(b) ? a : b));
    c.save();
    c.translate(px * radius, -py * radius - 9);
    c.rotate(side * 0.32);
    c.shadowColor = '#46152970';
    c.shadowBlur = 6 * scale;
    c.shadowOffsetY = 3 * scale;
    c.fillStyle = '#874837';
    c.fill(paw);
    c.shadowColor = 'transparent';
    pad(paw);
    c.fillStyle = '#fff0d9';
    c.beginPath();
    c.ellipse(0, 4, 8, 6, 0, 0, 2 * Math.PI);
    c.fill();
    for (const toe of [-1, 0, 1]) {
      c.beginPath();
      c.ellipse(toe * 7, -7 + Math.abs(toe) * 2, 2.7, 3.3, toe * 0.28, 0, 2 * Math.PI);
      c.fill();
    }
    c.restore();
  }
}
