import { color, radius, space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

export const details = style({});
globalStyle(`${details} > span`, { display: 'block' });
globalStyle(`${details} > * + *`, { marginTop: space.xs });

/** What a pool uses, with a mark at what it is guaranteed. */
export const bar = style({
  position: 'relative',
  maxWidth: '30rem',
  height: '0.5rem',
  marginTop: space.xs,
  overflow: 'hidden',
  borderRadius: radius.full,
  backgroundColor: color.control,
});

export const used = style({
  display: 'block',
  height: '100%',
  backgroundColor: color.brand,
  transformOrigin: 'left center',
  selectors: {
    '&[data-full]': { backgroundColor: color.warning },
  },
});

export const guaranteed = style({
  position: 'absolute',
  top: 0,
  bottom: 0,
  width: '2px',
  marginLeft: '-1px',
  backgroundColor: color.text,
});
