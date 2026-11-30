import { useContext } from 'react';
import { Image } from 'react-native';

import { IconContext } from './iconContext';

/**
 * An `~icons/<collection>/<name>` icon in the TV build: tizen/js/build.mjs rasterizes the SVG at
 * build time into white masks in the app's res folder (`icons/<collection>-<name>@<px>.png`, one
 * per size in `sizes`) and makes the import this component. It draws the smallest mask at least
 * as large as its `Icon`'s box, tinted natively with the icon's colour.
 */
export function createIcon(name: string, sizes: readonly number[]) {
  function TvIcon() {
    const { size, color } = useContext(IconContext);
    const px = sizes.find(s => s >= size) ?? sizes[sizes.length - 1];
    return (
      <Image
        source={{ uri: `res:icons/${name}@${px}.png` }}
        fadeDuration={0}
        resizeMode="contain"
        style={{ width: '100%', height: '100%', tintColor: color }}
      />
    );
  }
  TvIcon.displayName = `Icon(${name})`;
  return TvIcon;
}
