import { createContext } from 'react';

import { color, points, typeStyle } from '../foundations';

/**
 * What an icon inside `Icon` draws at: its box's size in points and its colour. On the web the SVG
 * fills the box in `currentColor`; on the TV the icon is a mask (tvIcon.tsx) that reads this.
 */
export const IconContext = createContext<{ size: number; color: string }>({
  size: points(typeStyle.body.fontSize),
  color: color.text,
});
