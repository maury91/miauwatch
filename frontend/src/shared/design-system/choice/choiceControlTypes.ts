import type { ButtonHTMLAttributes, InputHTMLAttributes, KeyboardEvent, Ref } from 'react';

/**
 * The native control inside a choice on the web: an invisible `<input>` or `<button>` over the
 * indicator, so semantics, forms and clicks stay native (a press on the label reaches it, as the
 * frame is a `<label>`). The TV has none: its OK comes with the navigation layer (Phase 3 of
 * docs/plans/react-native-plan.md).
 */
export type CheckboxControlProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'className' | 'style' | 'type' | 'checked' | 'defaultChecked' | 'onChange' | 'children' | 'size'
> & {
  controlRef?: Ref<HTMLInputElement>;
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export type SwitchControlProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'className' | 'style' | 'type' | 'role' | 'aria-checked' | 'onChange' | 'children'
> & {
  controlRef?: Ref<HTMLButtonElement>;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export interface RadioControlProps {
  name: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  'aria-labelledby': string;
  'aria-describedby'?: string;
  onSelect: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}
