import { space } from '@shared/design-system/tokens';
import { globalStyle, style } from '@vanilla-extract/css';

/** The page's sections, apart from each other (margins: Chromium 69 has no flex `gap`). */
export const sections = style({});
globalStyle(`${sections} > * + *`, { marginTop: space['2xl'] });

/** What became of the last change, under the section it was made in. */
export const result = style({ marginTop: space.md });
