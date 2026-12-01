import type { ControlSize } from '../foundations';

/**
 * The data attribute that extends a small action's hit area on touch screens (touchTarget.web.ts).
 * The TV has no touch.
 */
export function touchTarget(_size: ControlSize): Record<string, string> | undefined {
  return undefined;
}
