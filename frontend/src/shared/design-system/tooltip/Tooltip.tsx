import type { ReactNode } from 'react';

export interface TooltipProps {
  /** Short, non-essential description. Comes from the feature (translated there). */
  content: string;
  /** Shown while open: pass the anchor's virtual focus. Hover is focus, so there is no hover rule. */
  open: boolean;
  /** Side of the anchor. Default above. */
  placement?: 'top' | 'bottom';
  /** The bubble's alignment along the anchor; `start`/`end` for anchors near a screen edge. */
  align?: 'center' | 'start' | 'end';
  /** Id of the tooltip text, for the anchor's `aria-describedby` when it adds to the name. */
  id?: string;
  /** The anchor: one focusable control. */
  children: ReactNode;
}

/**
 * The TV's Tooltip, until the tooltip moves to React Native (Phase 2's browse pieces): the anchor
 * alone. Browsers get Tooltip.web.tsx. A tooltip is never the only way to learn what an action
 * does, so nothing is lost but the hint.
 */
export function Tooltip({ children }: TooltipProps) {
  return <>{children}</>;
}
