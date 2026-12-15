import { useEffect, useRef } from 'react';

import { useMergedRef } from '../navFocus';
import * as styles from './choiceControl.css';
import type {
  CheckboxControlProps,
  RadioControlProps,
  SwitchControlProps,
} from './choiceControlTypes';

// The web's native controls (see choiceControlTypes.ts); the TV's file renders none.

export function CheckboxControl({
  controlRef,
  checked,
  indeterminate,
  disabled,
  onCheckedChange,
  ...props
}: CheckboxControlProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ref = useMergedRef(controlRef, inputRef);

  // `indeterminate` exists only as a DOM property
  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      {...props}
      ref={ref}
      type="checkbox"
      className={styles.nativeInput}
      checked={checked}
      disabled={disabled}
      onChange={event => {
        // Activating a mixed checkbox checks all; the native toggle would report false
        onCheckedChange(indeterminate ? true : event.target.checked);
        // Activation clears the native mixed state. Put it back: an owner keeping
        // `indeterminate` may not re-render, and if it changes it the effect follows
        event.target.indeterminate = indeterminate;
      }}
    />
  );
}

export function SwitchControl({
  controlRef,
  checked,
  disabled,
  onCheckedChange,
  onClick,
  ...props
}: SwitchControlProps) {
  return (
    <button
      {...props}
      ref={controlRef}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={styles.nativeInput}
      onClick={event => {
        onClick?.(event);
        if (!event.defaultPrevented) onCheckedChange(!checked);
      }}
    />
  );
}

export function RadioControl({ onSelect, ...props }: RadioControlProps) {
  return (
    <input {...props} type="radio" className={styles.nativeInput} onChange={() => onSelect()} />
  );
}
