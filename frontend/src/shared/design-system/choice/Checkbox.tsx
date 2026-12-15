import { forwardRef, type ReactNode } from 'react';
import { View } from 'react-native';

import { joinIds } from '../ids';
import { CheckboxControl } from './ChoiceControl';
import type { CheckboxControlProps } from './choiceControlTypes';
import { ChoiceError, ChoiceFrame, type ChoiceProps } from './ChoiceFrame';
import { useChoiceIds } from './useChoiceIds';

export type CheckboxProps = Omit<
  CheckboxControlProps,
  'controlRef' | 'indeterminate' | 'disabled' | 'checked' | 'onCheckedChange'
> &
  ChoiceProps & {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    /** Some of the items it controls are checked. Shown as a dash; a press checks all. */
    indeterminate?: boolean;
    disabled?: boolean;
    /** Validation message below the choice, with an icon. */
    error?: ReactNode;
  };

/**
 * A boolean choice that is part of a form or a list (several can be on at once). For a setting that
 * applies at once, use Switch. Confirm toggles it; arrows never do (style guide, section 9).
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  {
    label,
    description,
    error,
    focused,
    onPointerFocus,
    navId,
    checked,
    onCheckedChange,
    indeterminate = false,
    disabled = false,
    'aria-describedby': callerDescribedBy,
    ...props
  },
  ref
) {
  const { labelId, descriptionId, errorId, describedBy } = useChoiceIds(description, error);
  return (
    <View>
      <ChoiceFrame
        kind="checkbox"
        label={label}
        description={description}
        descriptionId={descriptionId}
        labelId={labelId}
        focused={focused}
        navId={navId}
        onPointerFocus={onPointerFocus}
        checked={checked}
        mixed={indeterminate}
        invalid={Boolean(error)}
        disabled={disabled}
        control={
          <CheckboxControl
            {...props}
            controlRef={ref}
            checked={checked}
            indeterminate={indeterminate}
            disabled={disabled}
            onCheckedChange={onCheckedChange}
            aria-labelledby={labelId}
            aria-describedby={joinIds(callerDescribedBy, describedBy)}
            aria-invalid={error ? true : undefined}
          />
        }
      />
      <ChoiceError id={errorId}>{error}</ChoiceError>
    </View>
  );
});
