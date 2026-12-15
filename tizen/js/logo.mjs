// The Miauwatch wordmark for the TV: the web's SVG (frontend/public/assets/images/logo.svg)
// rasterized into the app's res folder at each height BrandLogo draws
// (frontend/src/shared/brand/logo/brandLogoSource.ts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const svg = path.resolve(here, '../../frontend/public/assets/images/logo.svg');

/** Keep in step with BRAND_LOGO_HEIGHTS. */
export const LOGO_HEIGHTS = [44, 130];

export async function brandLogo(resDir) {
  const dir = path.join(resDir, 'brand');
  fs.mkdirSync(dir, { recursive: true });
  const source = fs.readFileSync(svg);
  await Promise.all(
    LOGO_HEIGHTS.map(height =>
      sharp(source, { density: 300 })
        .resize({ height })
        .png({ compressionLevel: 9 })
        .toFile(path.join(dir, `logo@${height}.png`))
    )
  );
}
