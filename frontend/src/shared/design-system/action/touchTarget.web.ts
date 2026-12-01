import './touchTarget.css';

import type { ControlSize } from '../foundations';

/** `data-touch-target`: on coarse pointers the action's hit area reaches 2.75rem (touchTarget.css.ts). */
export function touchTarget(size: ControlSize): Record<string, string> {
  return { touchTarget: size };
}
