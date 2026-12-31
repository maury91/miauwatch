import { color, fontFamily, space, typeScale } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

/**
 * The details screen (docs/plans/style-guide.md, section 8): the back rail, then the title's
 * information over its backdrop and, for shows, the episodes beside it. Over media throughout: the
 * actions take the translucent rest look. Margins instead of flex `gap` (Chromium 69).
 */

/** Darkens the backdrop behind the information (start) and the episodes (end). */
const canvasAt = (alpha: number) => `rgba(10, 13, 15, ${alpha})`;

export const page = style({
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  zIndex: 3,
  display: 'flex',
  overflow: 'hidden',
  backgroundColor: color.canvas,
  color: color.text,
  fontFamily,
});

/** The backdrop, placed by the feature (an inline image, position and size). */
export const backdrop = style({
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  backgroundRepeat: 'no-repeat',
});

export const scrim = style({
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  pointerEvents: 'none',
  background: [
    `linear-gradient(90deg, ${color.canvas} 0%, ${canvasAt(0.94)} 29%, ${canvasAt(0.22)} 57%, ${canvasAt(0.3)} 100%)`,
    `linear-gradient(0deg, ${color.canvas} 0%, ${canvasAt(0)} 30%)`,
  ].join(', '),
  selectors: {
    // The episodes need a dark end too
    '&[data-episodes]': {
      background: [
        `linear-gradient(90deg, ${color.canvas} 0%, ${canvasAt(0.94)} 29%, ${canvasAt(0.22)} 57%, ${canvasAt(0.92)} 100%)`,
        `linear-gradient(0deg, ${color.canvas} 0%, ${canvasAt(0)} 30%)`,
      ].join(', '),
    },
  },
});

export const rail = style({
  position: 'relative',
  flex: 'none',
  height: '100%',
});

/** Everything right of the rail; the app logo sits over its top. */
export const body = style({
  position: 'relative',
  flex: '1 1 0%',
  minWidth: 0,
  boxSizing: 'border-box',
  height: '100%',
  padding: `6rem ${space['2xl']} ${space.xl}`,
});

export const info = style({
  maxWidth: '36rem',
  paddingBottom: space.xl,
});

export const logoFrame = style({
  maxWidth: '24rem',
  marginBottom: space.md,
});

export const logo = style({
  display: 'block',
  maxWidth: '100%',
  maxHeight: '8rem',
  objectFit: 'contain',
  objectPosition: 'left bottom',
});

export const title = style({
  marginBottom: space.sm,
});

export const facts = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
});

/** A fact and the separator dot after it. */
export const fact = style({
  display: 'inline-flex',
  alignItems: 'center',
  marginRight: space.sm,
  ...typeScale.label,
});

export const dot = style({
  display: 'inline-block',
  width: '0.25rem',
  height: '0.25rem',
  marginRight: space.sm,
  borderRadius: '50%',
  backgroundColor: color.textSecondary,
});

export const star = style({
  width: '1em',
  height: '1em',
  marginRight: space['2xs'],
  color: color.warning,
});

export const genres = style({
  marginTop: space['2xs'],
});

export const overview = style({
  marginTop: space.lg,
});

export const block = style({
  marginTop: space.lg,
});

/** The main action, the share already watched, and torrent preparation in words. */
export const watch = style({
  display: 'inline-block',
  marginTop: space.md,
});

export const watched = style({
  marginTop: space.xs,
});

export const warmup = style({
  marginTop: space.xs,
});

export const seasons = style({
  marginTop: space.xl,
});

export const seasonList = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  marginTop: space.sm,
});

export const seasonItem = style({
  marginBottom: space.xs,
});

/** The episodes pane: its heading, then the list scrolling under it. */
export const episodes = style({
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
});

export const episodeScroll = style({
  flex: '1 1 0%',
  minHeight: 0,
  marginTop: space.sm,
});

export const season = style({
  paddingBottom: space.lg,
});

export const seasonHeading = style({
  marginBottom: space.sm,
});

export const listStatus = style({
  paddingBottom: space.lg,
});

globalStyle(`[data-mobile] ${rail}`, {
  position: 'absolute',
  top: 0,
  left: 0,
  zIndex: 5,
  height: '4rem',
});

globalStyle(`[data-mobile] ${body}`, { padding: '4rem 12px 0' });

globalStyle(`[data-mobile] ${info}`, {
  display: 'flex',
  flexDirection: 'column',
  paddingTop: '22vh',
  margin: '0 auto',
});

globalStyle(`[data-mobile] ${watch}`, { width: '100%' });

globalStyle(`[data-mobile] ${watch} button`, { width: '100%' });

globalStyle(`[data-mobile] ${overview}`, { order: 2 });

globalStyle(`[data-mobile] ${seasons}`, { order: 3 });

globalStyle(`[data-mobile] ${block}[data-actions]`, { order: 1 });

globalStyle(`[data-mobile] ${backdrop}`, {
  backgroundPosition: 'center top !important',
  backgroundSize: 'cover !important',
  height: '46vh',
});

globalStyle(`[data-mobile] ${scrim}`, {
  background: 'linear-gradient(180deg,rgba(0,0,0,.68), transparent 16vh, #0a0d0f 44vh)',
});

globalStyle(`[data-mobile] ${scrim}[data-episodes]`, {
  background: 'linear-gradient(180deg,rgba(0,0,0,.68), transparent 16vh, #0a0d0f 44vh)',
});

globalStyle(`[data-mobile] ${logo}`, { maxHeight: '9vh' });

/** The actions' caption slot already separates them from the text. */
globalStyle(`[data-mobile] ${overview}`, { marginTop: 0 });

/** Seasons in one line, scrolled sideways past the page's own margins. */
globalStyle(`[data-mobile] ${seasonList}`, {
  flexDirection: 'row',
  margin: '8px -16px 0',
  padding: '4px 16px',
  overflowX: 'auto',
  scrollbarWidth: 'none',
});
globalStyle(`[data-mobile] ${seasonItem}`, { flex: 'none', margin: '0 8px 0 0' });

/** The backdrop dims once text scrolls over it. */
globalStyle(`[data-mobile] ${scrim}::after`, {
  content: '""',
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  background: canvasAt(0.9),
  opacity: 0,
  transition: 'opacity 200ms',
});
globalStyle(`[data-mobile] [data-scrolled] > ${scrim}::after`, { opacity: 1 });

/** In line with the list under it, which leaves room for focus outlines. */
globalStyle(`[data-mobile] ${episodes} > :first-child`, { paddingLeft: 4 });

/** A phone on its side: the Watch button stays above the fold. */
globalStyle(`[data-mobile] ${info}`, { '@media': { '(max-height: 30em)': { paddingTop: 0 } } });
