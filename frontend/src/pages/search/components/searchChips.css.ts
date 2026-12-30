import { space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

export const section = style({ marginBottom: space.lg });

export const title = style({ marginBottom: space.sm });

/** One chip per line; padding rather than flex `gap` (Chromium 69). */
export const list = style({ margin: `-${space['2xs']} 0` });

export const cell = style({ padding: `${space['2xs']} 0` });

/**
 * Spaced after each chip only: a negative side margin would make the scrolling column wider than
 * its view, and focus would then scroll the keyboard sideways.
 */
export const row = style({
  display: 'flex',
  flexWrap: 'wrap',
  margin: `-${space['2xs']} 0`,
});

export const rowItem = style({
  boxSizing: 'border-box',
  maxWidth: '100%',
  padding: `${space['2xs']} ${space.xs} ${space['2xs']} 0`,
});

globalStyle(`[data-mobile] ${list}`, {
  display: 'grid',
  gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
  columnGap: 8,
});

globalStyle(`[data-mobile] ${cell} button`, { minHeight: 44 });

globalStyle(`[data-mobile] ${section}`, { flexShrink: 0 });

globalStyle(`[data-mobile] ${section}[aria-labelledby="search-popular-title"]`, { order: 1 });

globalStyle(`[data-mobile] ${cell} button`, {
  height: 'auto',
  padding: '4px 12px',
  lineHeight: 1.2,
  textAlign: 'start',
  whiteSpace: 'normal',
});

globalStyle(`[data-mobile] ${rowItem} button:not([hidden])`, { height: 36, minWidth: 36 });
