/**
 * The TV's logo: PNGs the TV build rasterizes from the web's SVG (tizen/js/build.mjs), one per
 * height in BRAND_LOGO_HEIGHTS. The smallest at least `height` points tall, so it is never scaled up.
 */
export const BRAND_LOGO_HEIGHTS = [44, 130] as const;

export function brandLogoSource(height: number): string {
  const px =
    BRAND_LOGO_HEIGHTS.find(h => h >= height) ?? BRAND_LOGO_HEIGHTS[BRAND_LOGO_HEIGHTS.length - 1];
  return `res:brand/logo@${px}.png`;
}
