import { color, radius, space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

export const header = style({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  marginBottom: space.sm,
});
globalStyle(`${header} > :first-child`, { marginRight: space.md });

export const track = style({
  display: 'flex',
  height: '0.875rem',
  overflow: 'hidden',
  borderRadius: radius.full,
  backgroundColor: color.control,
});
globalStyle(`${track} > *`, { flex: 'none', height: '100%' });

export const own = style({ backgroundColor: color.brand });
export const others = style({ backgroundColor: color.textSecondary });

export const parts = style({
  display: 'flex',
  flexWrap: 'wrap',
  margin: `${space.sm} 0 0`,
  padding: 0,
  listStyle: 'none',
});
globalStyle(`${parts} > li`, {
  display: 'flex',
  alignItems: 'center',
  marginRight: space.lg,
});

export const swatch = style({
  flex: 'none',
  width: '0.75rem',
  height: '0.75rem',
  marginRight: space.xs,
  borderRadius: radius.sm,
});

export const size = style({ marginLeft: space.xs });
