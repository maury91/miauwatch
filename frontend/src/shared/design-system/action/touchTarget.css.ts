import { globalStyle } from '@vanilla-extract/css';

import { controlSize, controlSizes } from '../tokens';

/**
 * Touch screens: small actions get extra hit area on each side, to reach 2.75rem (44px), from an
 * invisible pseudo-element. Web-only (pseudo-elements have no React Native form); the action sets
 * `data-touch-target` through react-native-web's `dataSet`.
 */
for (const size of controlSizes) {
  const extension = controlSize[size].touchExtension;
  if (extension === '0') continue;
  const offset = `-${extension}`;
  globalStyle(`[data-touch-target="${size}"]::after`, {
    '@media': {
      '(pointer: coarse)': {
        content: '""',
        position: 'absolute',
        top: offset,
        right: offset,
        bottom: offset,
        left: offset,
      },
    },
  });
}
