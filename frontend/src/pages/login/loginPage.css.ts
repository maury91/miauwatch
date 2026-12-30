import { color, fontFamily, space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

/** The login screen: the canvas over the whole window, its content centred. */
export const page = style({
  position: 'fixed',
  top: 0,
  left: 0,
  width: '100vw',
  height: '100vh',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: color.canvas,
  color: color.text,
  fontFamily,
  // Holds DOM focus only for its Back key (usePageBack)
  outline: 'none',
});

/** The form and the pairing panel, side by side. */
export const content = style({
  width: '100%',
  maxWidth: '56rem',
});

/** The remote legend, under the content. */
export const legend = style({
  position: 'absolute',
  bottom: space['2xl'],
  left: 0,
  right: 0,
});

// A phone scrolls when the keyboard or a short screen leaves too little room, so the content is
// centred with margins: centred by the page, its top would be out of reach.
globalStyle(`[data-mobile] ${page}`, {
  bottom: 0,
  width: '100%',
  height: 'auto',
  boxSizing: 'border-box',
  justifyContent: 'flex-start',
  overflowY: 'auto',
  padding: '24px 16px 48px',
});
globalStyle(`[data-mobile] ${page} > :first-child`, { marginTop: 'auto', maxWidth: '72vw' });
globalStyle(`[data-mobile] ${content}`, { maxWidth: '27.5rem', marginBottom: 'auto' });

/** No remote on a phone. */
globalStyle(`[data-mobile] ${legend}`, { display: 'none' });
