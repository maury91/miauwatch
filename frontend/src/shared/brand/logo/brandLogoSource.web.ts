import { brandLogoUrl } from './brandLogo';

/** The web's logo: the SVG, sharp at any height. */
export function brandLogoSource(_height: number): string {
  return brandLogoUrl;
}
