import { forwardRef } from 'react';

import { joinIds } from '../ids';
import { SwitchControl } from './ChoiceControl';
import type { SwitchControlProps } from './choiceControlTypes';
import { ChoiceFrame, type ChoiceProps } from './ChoiceFrame';
import { useChoiceIds } from './useChoiceIds';

export type SwitchProps = Omit<
  SwitchControlProps,
  'controlRef' | 'disabled' | 'checked' | 'onCheckedChange'
> &
  ChoiceProps & {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    disabled?: boolean;
  };

/**
 * A setting that applies at once, never navigation or submission. Name the setting, not the action
 * ("Episode syncing", not "Turn on"), and keep the label stable as the value changes. The switch
 * sits at the far end of the row. Confirm toggles it; arrows never do (style guide, section 9).
 */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  {
    label,
    description,
    focused,
    onPointerFocus,
    navId,
    checked,
    onCheckedChange,
    disabled = false,
    'aria-describedby': callerDescribedBy,
    ...props
  },
  ref
) {
  const { labelId, descriptionId, describedBy } = useChoiceIds(description, undefined);
  return (
    <ChoiceFrame
      kind="switch"
      label={label}
      description={description}
      descriptionId={descriptionId}
      labelId={labelId}
      focused={focused}
      navId={navId}
      onPointerFocus={onPointerFocus}
      checked={checked}
      disabled={disabled}
      control={
        <SwitchControl
          {...props}
          controlRef={ref}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
          aria-labelledby={labelId}
          aria-describedby={joinIds(callerDescribedBy, describedBy)}
        />
      }
    />
  );
});
