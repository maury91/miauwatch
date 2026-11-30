// `~icons/<collection>/<name>` imports in the TV bundle (the web gets SVG components from
// unplugin-icons): each icon is rasterized here into white alpha masks in the app's res folder,
// and the import becomes a component that draws them tinted (frontend/.../icon/tvIcon.tsx).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { getIconData, iconToHTML, iconToSVG } from '@iconify/utils';
import sharp from 'sharp';

const require = createRequire(import.meta.url);

/** Mask sizes in px: an icon draws the smallest at least as large as its box (30–42 pt for controls). */
export const ICON_SIZES = [24, 36, 48, 72];

const collections = new Map();

function collection(prefix, nodePaths) {
  if (!collections.has(prefix)) {
    const file = require.resolve(`@iconify-json/${prefix}/icons.json`, { paths: nodePaths });
    collections.set(prefix, JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return collections.get(prefix);
}

/** The icon as an SVG of `px` square, drawn in white. */
export function iconSvg(prefix, name, px, nodePaths) {
  const data = getIconData(collection(prefix, nodePaths), name);
  if (!data) throw new Error(`~icons/${prefix}/${name}: no such icon`);
  const { attributes, body } = iconToSVG(data, { width: px, height: px });
  return iconToHTML(body.replace(/currentColor/g, '#fff'), attributes);
}

/**
 * The esbuild plugin. `resDir` is where the app's resources go (beside app.js); `component` the
 * module that exports createIcon.
 */
export function tvIcons({ resDir, component, nodePaths }) {
  return {
    name: 'tv-icons',
    setup(build) {
      build.onResolve({ filter: /^~icons\// }, args => ({
        path: args.path.slice('~icons/'.length),
        namespace: 'tv-icon',
      }));
      build.onLoad({ filter: /.*/, namespace: 'tv-icon' }, async args => {
        const [prefix, name] = args.path.split('/');
        const file = `${prefix}-${name}`;
        const dir = path.join(resDir, 'icons');
        fs.mkdirSync(dir, { recursive: true });
        await Promise.all(
          ICON_SIZES.map(px => {
            const svg = iconSvg(prefix, name, px, nodePaths);
            return sharp(Buffer.from(svg))
              .png({ compressionLevel: 9 })
              .toFile(path.join(dir, `${file}@${px}.png`));
          })
        );
        return {
          contents: `import { createIcon } from ${JSON.stringify(component)};\nexport default createIcon(${JSON.stringify(file)}, ${JSON.stringify(ICON_SIZES)});\n`,
          resolveDir: path.dirname(component),
          loader: 'js',
        };
      });
    },
  };
}
