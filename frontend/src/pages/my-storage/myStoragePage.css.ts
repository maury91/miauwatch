import { space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

/** The page's sections, apart from each other (margins: Chromium 69 has no flex `gap`). */
export const sections = style({});
globalStyle(`${sections} > * + *`, { marginTop: space['2xl'] });

export const usage = style({});
globalStyle(`${usage} > * + *`, { marginTop: space.md });

/** The facts under the bar, wrapping side by side. */
export const facts = style({ display: 'flex', flexWrap: 'wrap' });
globalStyle(`${facts} > *`, { marginRight: space.lg });

/** Reserves its line so announcing a result doesn't push the page down. */
export const status = style({ minHeight: '1.5em', marginBottom: space.md });

/** The filters, side by side and wrapping. */
export const filters = style({
  display: 'flex',
  flexWrap: 'wrap',
  marginBottom: space.sm,
});
globalStyle(`${filters} > *`, {
  minWidth: '13rem',
  marginRight: space.md,
  marginBottom: space.md,
});

/** The number of titles, or of selected ones, and what to do with them. */
export const toolbar = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  marginBottom: space.sm,
});
globalStyle(`${toolbar} > *`, { marginBottom: space.sm });

export const poster = style({
  display: 'block',
  width: '3rem',
  overflow: 'hidden',
});

export const details = style({});
globalStyle(`${details} > span`, { display: 'block' });
globalStyle(`${details} > * + *`, { marginTop: space['2xs'] });

export const more = style({ marginTop: space.lg });
