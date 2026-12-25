import { space } from '@shared/design-system/tokens';
import { style } from '@vanilla-extract/css';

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
