import { style } from '@vanilla-extract/css';

/** The web's native control, invisible over the indicator: semantics, forms and clicks stay native. */
export const nativeInput = style({
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  height: '100%',
  margin: 0,
  padding: 0,
  border: 0,
  opacity: 0,
  cursor: 'inherit',
});
