import { color, fontFamily } from '@shared/design-system/tokens';
import { style } from '@vanilla-extract/css';

export const footer = style({
  position: 'fixed',
  bottom: 0,
  left: 0,
  right: 0,
  zIndex: 1005,
  display: 'grid',
  gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
  background: color.canvas,
  boxShadow: '0 -1px 0 rgba(255,255,255,.15)',
  paddingBottom: 'env(safe-area-inset-bottom)',
  height: '4rem',
  boxSizing: 'content-box',
});
export const tab = style({
  border: 0,
  background: 'transparent',
  color: color.textSecondary,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 4,
  fontFamily,
  fontSize: '0.7rem',
  padding: 0,
  overflowWrap: 'anywhere',
  selectors: { '&[aria-current]': { color: '#ff514b' } },
});
export const icon = style({ position: 'relative', display: 'flex', fontSize: 24 });
export const badge = style({
  position: 'absolute',
  top: -5,
  left: 14,
  background: '#bf2721',
  color: 'white',
  borderRadius: 12,
  padding: '1px 5px',
  fontSize: 11,
});
