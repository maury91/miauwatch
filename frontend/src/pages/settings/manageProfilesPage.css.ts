import { space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

/** Results and errors; reserves its line so announcing one doesn't push the list down. */
export const status = style({
  minHeight: '1.5em',
  marginBottom: space.md,
});

/** The activity, apart from the list above it (margins: Chromium 69 has no flex `gap`). */
export const activity = style({
  marginTop: space['2xl'],
});

export const more = style({
  marginTop: space.md,
});

/** A profile's Plushie, the row's leading visual. */
export const avatar = style({
  display: 'block',
  width: '3rem',
  height: '3rem',
});

export const details = style({});
globalStyle(`${details} > span`, { display: 'block' });
globalStyle(`${details} > * + *`, { marginTop: space['2xs'] });

export const badges = style({});
globalStyle(`${badges} > :not(:last-child)`, { marginRight: space.xs });
