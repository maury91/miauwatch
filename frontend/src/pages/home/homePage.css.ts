import { color } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

import { MOBILE_HEADER } from './home-layout';
import { HOME_VH } from './homeLayout';

const rowsMask = `linear-gradient(180deg, transparent ${HOME_VH.rowsFadeFrom}vh, #000 ${HOME_VH.rowsFadeTo}vh)`;

/**
 * Home's page. Absolute, not fixed: a fixed element is its own stacking context, which would keep
 * the rail below the app logo. Nothing above Home scrolls, so it fills the viewport.
 */
export const page = style({
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  overflow: 'hidden',
  // Black, like the hero's shade it continues (the canvas colour showed as a step under it)
  backgroundColor: '#000',
  color: color.text,
  outline: 'none',
});

/** A wrapper that only carries `inert` (the Trakt prompt); no box of its own. */
export const contents = style({
  display: 'contents',
});

/**
 * The rows under the hero, fading in at the top. Rows span the window: each carousel centres
 * itself, and titles line up with the rows' left edge.
 */
const content = style({
  position: 'absolute',
  top: `${HOME_VH.rowsTop}vh`,
  right: 0,
  bottom: 0,
  left: 0,
  // Over the hero, which still layers its own parts (1 to 4)
  zIndex: 2,
  padding: `${HOME_VH.rowsPaddingTop}vh 0 ${HOME_VH.rowsPaddingBottom}vh`,
  WebkitMaskImage: rowsMask,
  maskImage: rowsMask,
  scrollbarWidth: 'none',
  selectors: {
    '&::-webkit-scrollbar': { display: 'none' },
  },
});

/** On the web the rows scroll natively (wheel, touch, scrollbar), animated by smooth-scroll. */
export const contentWeb = style([content, { overflowX: 'hidden', overflowY: 'auto' }]);

/**
 * On the TV the rows move on a transform transition inside a clipped content (see
 * SmoothScrollerOptions): scrolling would lay out every mounted row on every frame.
 */
export const contentTv = style([content, { overflow: 'hidden', willChange: 'transform' }]);

/** Full height of every row; only the mounted rows are rendered, each at its own offset. */
export const rows = style({
  position: 'relative',
});

export const rowsTv = style([rows, { willChange: 'transform' }]);

/**
 * VITE_TV_GL_ROWS: the rows are drawn by the GL canvas over them. The DOM rows stay for focus and
 * semantics, invisible (Chromium skips painting an opacity 0 subtree), unpromoted, and out of the
 * pointer's way: the canvas hit-tests what it draws and forwards to them.
 */
export const contentGl = style([
  content,
  { overflow: 'hidden', opacity: 0, pointerEvents: 'none' },
]);

/** The GL canvas: the whole page, the hero under the rows, above the DOM they replace. */
export const glCanvas = style({
  position: 'absolute',
  top: 0,
  left: 0,
  zIndex: 2,
});

export const rowSlot = style({
  position: 'absolute',
  left: 0,
  right: 0,
});

export const fullPageState = style({
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: color.textSecondary,
});

globalStyle(`[data-mobile] ${page}`, { bottom: 'var(--mobile-footer, 0px)' });

/** A phone scrolls the hero and the rows together: the rows start under the hero (42vh). */
globalStyle(`[data-mobile] ${contentWeb}`, {
  top: 0,
  paddingTop: '42vh',
  paddingBottom: 8,
  maskImage: 'none',
  WebkitMaskImage: 'none',
});

/** Under a phone's logo, once the hero has scrolled up beneath it. */
export const header = style({
  position: 'absolute',
  top: 0,
  right: 0,
  left: 0,
  zIndex: 4,
  height: MOBILE_HEADER,
  background: 'linear-gradient(180deg, #000 75%, rgba(0, 0, 0, 0))',
  opacity: 0,
  transition: 'opacity 200ms',
  pointerEvents: 'none',
  selectors: { '&[data-scrolled]': { opacity: 1 } },
});

export const heroActions = style({
  position: 'absolute',
  top: 'calc(37vh - 44px)',
  left: 12,
  right: 12,
  display: 'flex',
  gap: 10,
  justifyContent: 'center',
  zIndex: 3,
  '@media': { '(max-height:30em)': { display: 'none' } },
});
globalStyle(`${heroActions} button`, { fontSize: 14, minWidth: 0, padding: '0 10px' });
globalStyle(`${heroActions} button:first-child`, { background: 'white', color: 'black' });
