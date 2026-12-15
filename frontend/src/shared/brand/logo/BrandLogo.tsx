import { Image } from 'react-native';

import { brandLogoSource } from './brandLogoSource';
import { BRAND_LOGO_ASPECT } from './logoGeometry';

/**
 * The Miauwatch wordmark as a React Native image, `height` points tall: the SVG on the web, a PNG
 * rasterized at build time on the TV. Placed by its parent.
 */
export function BrandLogo({ height, label }: { height: number; label: string }) {
  return (
    <Image
      role="img"
      aria-label={label}
      fadeDuration={0}
      source={{ uri: brandLogoSource(height) }}
      style={{ width: height * BRAND_LOGO_ASPECT, height }}
    />
  );
}
