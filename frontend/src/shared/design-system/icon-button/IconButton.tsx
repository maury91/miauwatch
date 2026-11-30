import { forwardRef, type ReactNode, useId } from 'react';

import { ActionBase, type ActionProps } from '../action/Action';
import { joinIds } from '../ids';
import { Tooltip, type TooltipProps } from '../tooltip/Tooltip';

export type IconButtonProps = Omit<ActionProps, 'aria-pressed'> & {
  /** The accessible action name. Required: the button has no visible text. */
  label: string;
  /** Decorative icon. For a toggle, swap outline (off) and filled (on) icons with `pressed`. */
  icon: ReactNode;
  /**
   * Makes it a toggle (`aria-pressed`). On solid surfaces "on" also shows the selected fill; over
   * media the icon must carry the state.
   */
  pressed?: boolean;
  /**
   * A short description shown above the button while it is focused (style guide 8.3 A). It is
   * bound as the accessible description only when it adds to `label`. Inside an IconButtonGroup
   * the group's shared description is used instead.
   */
  tooltip?: string;
  tooltipPlacement?: TooltipProps['placement'];
  tooltipAlign?: TooltipProps['align'];
};

/** A Button without a visible label: a circle, the control height across. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, pressed, tooltip, tooltipPlacement, tooltipAlign, selected, ...props },
  forwardedRef
) {
  const tooltipId = useId();
  const describes = tooltip !== undefined && tooltip !== label;
  return (
    <ActionBase
      {...props}
      shape="circle"
      outlined={false}
      icon={icon}
      accessibleLabel={label}
      aria-pressed={pressed}
      aria-describedby={joinIds(props['aria-describedby'], describes && tooltipId)}
      selected={selected || pressed}
      forwardedRef={forwardedRef}
      // The tooltip shows while the button is focused: the focus it draws
      around={
        tooltip === undefined
          ? undefined
          : (button, focused) => (
              <Tooltip
                content={tooltip}
                open={focused}
                placement={tooltipPlacement}
                align={tooltipAlign}
                id={tooltipId}
              >
                {button}
              </Tooltip>
            )
      }
    />
  );
});
