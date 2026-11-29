// React Native's TextInput, without an on-screen keyboard yet: which keyboard the TV gets (Tizen's
// IME or our own) is decided with Search in Phase 4. Until then it draws its value or placeholder,
// and while focused (focus()) takes typed keys from a USB or Bluetooth keyboard.
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { addKeyListener } from '../renderer/events';
import type { HostInstance } from '../renderer/hostConfig';
import type { ColorValue, StyleProp, TextStyle } from '../types';
import { Text } from './index';

export interface TextInputHandle extends Pick<HostInstance, 'measure' | 'measureInWindow'> {
  focus(): void;
  blur(): void;
  isFocused(): boolean;
  clear(): void;
}

export interface TextInputProps {
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  placeholderTextColor?: ColorValue;
  onChangeText?: (text: string) => void;
  onSubmitEditing?: (event: { nativeEvent: { text: string } }) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  editable?: boolean;
  secureTextEntry?: boolean;
  maxLength?: number;
  autoFocus?: boolean;
  style?: StyleProp<TextStyle>;
  ref?: Ref<TextInputHandle>;
  testID?: string;
}

const SUBMIT_KEYS = new Set(['Return', 'KP_Enter']);
const NAMED_CHARACTERS: Record<string, string> = { space: ' ' };

/** The character a key types (Ecore's key name), or null for keys that don't type. */
function characterOf(key: string): string | null {
  if (key.length === 1) return key;
  return NAMED_CHARACTERS[key] ?? null;
}

export function TextInput({
  value,
  defaultValue = '',
  placeholder,
  placeholderTextColor = '#999999',
  onChangeText,
  onSubmitEditing,
  onFocus,
  onBlur,
  editable = true,
  secureTextEntry = false,
  maxLength,
  autoFocus = false,
  style,
  ref,
  testID,
}: TextInputProps) {
  const [own, setOwn] = useState(defaultValue);
  const [focused, setFocused] = useState(autoFocus && editable);
  const focusedNow = useRef(focused);
  const text = value ?? own;
  const outer = useRef<HostInstance>(null);
  const latest = useRef({ text, onChangeText, onSubmitEditing, maxLength, onFocus, onBlur });
  latest.current = { text, onChangeText, onSubmitEditing, maxLength, onFocus, onBlur };

  const change = (next: string) => {
    if (value === undefined) setOwn(next);
    latest.current.onChangeText?.(next);
  };

  const setFocus = (next: boolean) => {
    if ((next && !editable) || focusedNow.current === next) return;
    focusedNow.current = next;
    setFocused(next);
    (next ? latest.current.onFocus : latest.current.onBlur)?.();
  };

  useImperativeHandle(ref, () => ({
    measure: callback => outer.current?.measure(callback),
    measureInWindow: callback => outer.current?.measureInWindow(callback),
    focus: () => setFocus(true),
    blur: () => setFocus(false),
    isFocused: () => focusedNow.current,
    clear: () => change(''),
  }));

  useEffect(() => {
    if (!focused) return;
    return addKeyListener(key => {
      const { text: current, maxLength: max, onSubmitEditing: submit } = latest.current;
      if (SUBMIT_KEYS.has(key)) {
        submit?.({ nativeEvent: { text: current } });
        return;
      }
      if (key === 'BackSpace') {
        if (current) change(current.slice(0, -1));
        return;
      }
      const character = characterOf(key);
      if (character === null || (max !== undefined && current.length >= max)) return;
      change(current + character);
    });
    // change only reads refs and setOwn, both stable.
  }, [focused]);

  useEffect(() => {
    if (!editable && focused) setFocus(false);
  }, [editable]);

  const shown = secureTextEntry ? '•'.repeat(text.length) : text;
  return (
    <Text
      ref={outer}
      testID={testID}
      numberOfLines={1}
      style={[style, !text ? { color: placeholderTextColor } : null]}
    >
      {text ? shown : (placeholder ?? '')}
    </Text>
  );
}
