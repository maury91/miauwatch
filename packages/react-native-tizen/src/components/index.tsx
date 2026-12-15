// React Native's core components, drawn natively on the TV. View, Text and Image are host
// components; the others are built from them, as React Native builds them from its host views.
import {
  createElement,
  type ReactElement,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useRef,
} from 'react';

import { Animated, AnimatedValue } from '../apis/Animated';
import { Easing } from '../apis/Easing';
import { StyleSheet } from '../apis/StyleSheet';
import type { HostInstance } from '../renderer/hostConfig';
import type { ImageStyle, LayoutChangeEvent, StyleProp, TextStyle, ViewStyle } from '../types';

/**
 * React Native's accessibility props (the `role` and `aria-*` forms). react-native-web turns them
 * into DOM attributes and, for some roles, elements (`heading` with `aria-level` is an h1–h6); the
 * TV has no screen reader, so they are accepted and not sent.
 */
export interface AccessibilityProps {
  role?: string;
  id?: string;
  nativeID?: string;
  accessible?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-hidden'?: boolean;
  'aria-level'?: number;
  'aria-live'?: 'polite' | 'assertive' | 'off';
  'aria-busy'?: boolean;
  'aria-checked'?: boolean | 'mixed';
  'aria-controls'?: string;
  'aria-current'?: boolean | 'page' | 'step' | 'location' | 'date' | 'time';
  'aria-disabled'?: boolean;
  'aria-expanded'?: boolean;
  'aria-haspopup'?: boolean | 'menu' | 'listbox' | 'dialog';
  'aria-pressed'?: boolean;
  'aria-selected'?: boolean;
}

/**
 * Props only react-native-web uses, for components that still sit among DOM ones while the web
 * migrates: `data-*` attributes (`dataSet`), the tab order, and mouse movement and hover (pointer focus follows the mouse; the TV
 * has no pointer). The TV ignores them.
 */
export interface WebProps {
  dataSet?: Record<string, string | number | boolean | undefined>;
  tabIndex?: 0 | -1;
  onMouseMove?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  /** A field's buttons prevent its default, so the field keeps the DOM focus. */
  onMouseDown?: (event: { preventDefault(): void }) => void;
}

export interface ViewProps extends AccessibilityProps, WebProps {
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  onLayout?: (event: LayoutChangeEvent) => void;
  ref?: Ref<HostInstance>;
  testID?: string;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
}

export interface TextProps extends AccessibilityProps {
  style?: StyleProp<TextStyle>;
  children?: ReactNode;
  /** Wraps to at most this many lines and ends the last with an ellipsis; 0 means no limit. */
  numberOfLines?: number;
  onLayout?: (event: LayoutChangeEvent) => void;
  ref?: Ref<HostInstance>;
  testID?: string;
}

export type ImageSource = { uri: string } | readonly { uri: string }[];

export interface ImageProps extends AccessibilityProps {
  source: ImageSource;
  style?: StyleProp<ImageStyle>;
  resizeMode?: 'cover' | 'contain' | 'stretch' | 'center';
  /** Android's prop: ms to fade the image in once decoded (250 on the TV unless set; 0 for none). */
  fadeDuration?: number;
  onLayout?: (event: LayoutChangeEvent) => void;
  ref?: Ref<HostInstance>;
  testID?: string;
}

export function View(props: ViewProps): ReactElement {
  return createElement('View', props);
}

export function Text(props: TextProps): ReactElement {
  return createElement('Text', props);
}

export function Image(props: ImageProps): ReactElement {
  return createElement('Image', props);
}

export interface ImageBackgroundProps extends Omit<ImageProps, 'style'> {
  style?: StyleProp<ViewStyle>;
  imageStyle?: StyleProp<ImageStyle>;
  children?: ReactNode;
}

export function ImageBackground({
  style,
  imageStyle,
  children,
  source,
  resizeMode,
  fadeDuration,
  ...rest
}: ImageBackgroundProps) {
  return (
    <View style={style} {...rest}>
      <Image
        source={source}
        resizeMode={resizeMode}
        fadeDuration={fadeDuration}
        style={[StyleSheet.absoluteFill, imageStyle]}
      />
      {children}
    </View>
  );
}

export interface PressableState {
  pressed: boolean;
  focused: boolean;
}

export interface PressableProps extends Omit<ViewProps, 'style' | 'children'> {
  style?: StyleProp<ViewStyle> | ((state: PressableState) => StyleProp<ViewStyle>);
  children?: ReactNode | ((state: PressableState) => ReactNode);
  onPress?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  disabled?: boolean;
  hasTVPreferredFocus?: boolean;
}

/**
 * A View with React Native's Pressable props. Focus and OK presses come with the navigation layer
 * (the plan's Phase 3); until then it never reports focused or pressed.
 */
export function Pressable({
  style,
  children,
  onPress: _onPress,
  onFocus: _onFocus,
  onBlur: _onBlur,
  disabled: _disabled,
  hasTVPreferredFocus: _preferred,
  ...rest
}: PressableProps) {
  const state: PressableState = { pressed: false, focused: false };
  return (
    <View style={typeof style === 'function' ? style(state) : style} {...rest}>
      {typeof children === 'function' ? children(state) : children}
    </View>
  );
}

/** What a ref to a ScrollView gets: React Native's scrollTo, and the outer view's measuring. */
export interface ScrollViewHandle extends Pick<HostInstance, 'measure' | 'measureInWindow'> {
  scrollTo(options: { x?: number; y?: number; animated?: boolean }): void;
}

export interface ScrollViewProps extends Omit<ViewProps, 'ref'> {
  horizontal?: boolean;
  contentContainerStyle?: StyleProp<ViewStyle>;
  ref?: Ref<ScrollViewHandle>;
  /** Not drawn on the TV. */
  showsHorizontalScrollIndicator?: boolean;
  showsVerticalScrollIndicator?: boolean;
}

/**
 * Clips its content and moves it with scrollTo(), animated natively. A TV has no touch scrolling:
 * focus moves the content.
 */
export function ScrollView({
  horizontal = false,
  style,
  contentContainerStyle,
  children,
  ref,
  showsHorizontalScrollIndicator: _h,
  showsVerticalScrollIndicator: _v,
  ...rest
}: ScrollViewProps) {
  const offset = useRef<AnimatedValue | null>(null);
  offset.current ??= new AnimatedValue(0);
  const value = offset.current;
  const outer = useRef<HostInstance>(null);
  useImperativeHandle(
    ref,
    () => ({
      measure: callback => outer.current?.measure(callback),
      measureInWindow: callback => outer.current?.measureInWindow(callback),
      scrollTo({ x = 0, y = 0, animated = true }) {
        const to = -(horizontal ? x : y);
        if (!animated) value.setValue(to);
        else
          Animated.timing(value, {
            toValue: to,
            duration: 250,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start();
      },
    }),
    [horizontal, value]
  );
  return (
    <View ref={outer} style={[styles.scroll, style]} {...rest}>
      <View
        style={[
          horizontal ? styles.horizontal : null,
          contentContainerStyle,
          { transform: [horizontal ? { translateX: value } : { translateY: value }] },
        ]}
      >
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { overflow: 'hidden' },
  horizontal: { flexDirection: 'row', alignSelf: 'flex-start' },
});

export { ActivityIndicator, type ActivityIndicatorProps } from './ActivityIndicator';
export { FlatList, type FlatListHandle, type FlatListProps, type ItemLayout } from './FlatList';
export { Modal, type ModalProps } from './Modal';
export { TextInput, type TextInputHandle, type TextInputProps } from './TextInput';
