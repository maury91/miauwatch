import { type BackAccessory, seededRandom } from './look';

// Cache one mirrored wing or the complete cape, at two pixels per drawing unit.
export function makeBackPanel(back: Exclude<BackAccessory, 'none'>) {
  const panel = document.createElement('canvas');
  panel.width = back === 'cape' ? 576 : 224;
  panel.height = 384;
  const c = panel.getContext('2d')!;
  c.scale(2, 2);
  c.translate(back === 'cape' ? 144 : 36, 96);
  const piece = (outline: string, light: string, dark: string) => {
    const shape = new Path2D(outline);
    c.save();
    const fill = c.createLinearGradient(36, -46, 5, 45);
    fill.addColorStop(0, light);
    fill.addColorStop(1, dark);
    c.fillStyle = fill;
    c.shadowColor = '#220a3077';
    c.shadowBlur = 6;
    c.shadowOffsetY = 4;
    c.fill(shape);
    c.shadowColor = 'transparent';
    c.clip(shape);
    c.lineWidth = 7;
    c.strokeStyle = '#4b21402e';
    c.stroke(shape);
    c.lineWidth = 2;
    c.strokeStyle = '#fff7e680';
    c.stroke(shape);
    c.restore();
  };
  if (back === 'angelWings') {
    for (let i = 2; i >= 0; i--) {
      c.save();
      c.translate(-i * 4, i * 6);
      c.rotate(i * 0.27);
      piece(
        'M-34 25 Q-25 -9 12 -23 C38 -33 57 -68 63 -48 Q73 -15 30 7 Q4 27 -34 25Z',
        '#fffbed',
        '#deb8a7'
      );
      c.restore();
    }
  } else if (back === 'butterflyWings') {
    piece('M-30 -12 C56 -32 63 48 30 53 Q5 59 -30 16Z', '#ffd7e9', '#ac68ae');
    piece('M-31 13 C-15 -47 68 -92 63 -44 Q59 14 -31 13Z', '#e7c2ff', '#9552b0');
    c.fillStyle = '#ffedcd';
    for (const [x, y, r] of [
      [43, -36, 8],
      [26, -20, 4],
      [25, 28, 6],
    ]) {
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
    }
  } else if (back === 'batWings') {
    piece(
      'M-32 19 Q-11 -7 8 -45 Q12 -58 19 -46 Q33 -44 58 -47 Q69 -51 63 -39 Q46 -17 55 18 Q59 32 48 25 Q30 11 22 32 Q19 42 13 34 Q0 20 -32 32Z',
      '#ab8adb',
      '#503866'
    );
    c.strokeStyle = '#634381';
    c.lineWidth = 3;
    c.stroke(new Path2D('M-15 17 Q9 -21 54 -42 Q22 -9 18 32'));
  } else {
    piece(
      'M-60 -49 Q0 -64 60 -49 Q88 -44 97 -15 Q104 25 133 53 C147 69 128 82 106 74 C68 60 43 84 0 84 C-43 84 -68 60 -106 74 C-128 82 -147 69 -133 53 Q-104 25 -97 -15 Q-88 -44 -60 -49Z',
      '#fd6566',
      '#8d1336'
    );
    c.strokeStyle = '#ffd38c';
    c.lineWidth = 3;
    c.setLineDash([4, 3]);
    c.stroke(
      new Path2D('M-132 62 Q-129 76 -107 68 C-68 54 -43 78 0 78 C43 78 68 54 107 68 Q129 76 132 62')
    );
  }
  const pixels = c.getImageData(0, 0, panel.width, panel.height);
  const random = seededRandom('felt');
  for (let i = 0; i < pixels.data.length; i += 4) {
    if (!pixels.data[i + 3]) continue;
    const grain = (random() - 0.5) * 27;
    for (let j = 0; j < 3; j++) pixels.data[i + j] += grain;
  }
  c.putImageData(pixels, 0, 0);
  return panel;
}
