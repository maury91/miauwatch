import { forwardRef, type ReactNode } from 'react';

import { ActionBase, type ActionProps } from '../action/Action';
import { useSurfaceContext } from '../surface';

export type ButtonProps = ActionProps & {
  /** Leading icon, decorative. */
  icon?: ReactNode;
  /** Stretch to the container's width. */
  fullWidth?: boolean;
  /** The accessible name, when the visible label alone isn't enough. */
  'aria-label'?: string;
  children: ReactNode;
};

/**
 * An action with a visible label. Its look comes only from the surface it sits on and its state:
 * transparent (solid surface) or translucent (over media) at rest, white with black content when
 * focused or hovered. There are no tones or emphasis levels: a group's main action is its first.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { children, 'aria-label': accessibleLabel, role, ...props },
  forwardedRef
) {
  const surface = useSurfaceContext();
  return (
    <ActionBase
      {...props}
      role={role}
      shape="pill"
      // Rail items, chips and tabs stay transparent; a text button on solid gets an edge
      outlined={surface === 'solid' && role !== 'tab'}
      label={children}
      accessibleLabel={accessibleLabel}
      forwardedRef={forwardedRef}
    />
  );
});
