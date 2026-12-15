import {
  type ForwardedRef,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react';
import {
  type AccessibilityProps,
  type HostInstance,
  type LengthValue,
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';

import { color, type ControlSize, controlSize, points, radius, typeStyle } from '../foundations';
import { IconContext } from '../icon/iconContext';
import { type NavigableProps, useMergedRef, useNavFocus } from '../navFocus';
import { webStyle } from '../platform';
import { useSurfaceContext } from '../surface';
import { ActionSpinner } from './ActionSpinner';
import type { ActionStateProps } from './actionTypes';
import { touchTarget } from './touchTarget';

/** What Button and IconButton take beyond their own props: React Native's, and the web's few. */
export type ActionProps = ActionStateProps &
  NavigableProps &
  Omit<AccessibilityProps, 'aria-busy' | 'aria-label'> & {
    /**
     * Activates it: Enter, Space, a click or a tap on the web. Ignored while loading. The TV's OK
     * comes with its navigation layer (react-native-plan.md, Phase 3); until then nothing presses
     * it there.
     */
    onPress?: () => void;
    disabled?: boolean;
    /**
     * `submit` submits the form around it on the web, as `<button type="submit">` does (Enter in
     * its fields included). The TV has no forms: use `onPress`.
     */
    type?: 'button' | 'submit';
    /** Web: pointer focus is the navigation layer's; this also runs on each mouse move. */
    onMouseMove?: () => void;
    /** Web: a field's buttons prevent its default, so the field keeps the DOM focus. */
    onMouseDown?: (event: { preventDefault(): void }) => void;
    onFocus?: () => void;
    tabIndex?: 0 | -1;
    /** Web: `data-*` attributes (`navPart` is the navigation layer's `data-nav-part`). */
    dataSet?: Record<string, string>;
  };

interface ActionBaseProps extends ActionProps {
  shape: 'pill' | 'circle';
  /** A text Button on a solid surface: a control-coloured edge at rest, so it reads as a button. */
  outlined: boolean;
  /**
   * The web's edge is a 1-pixel border taking room, not the inset shadow (FilterChip's, as before
   * its migration). The TV's edge is a border either way.
   */
  edgeTakesRoom?: boolean;
  fullWidth?: boolean;
  /** Where the content sits along the action: `start` for a full-width item in a list. */
  align?: 'center' | 'start';
  /**
   * Replaces the control size's box (height, minimum width, padding, the circle): a part inside
   * another control's frame, such as RemovableChip's.
   */
  frame?: StyleProp<ViewStyle>;
  /** No fill at rest or selected, over media too: a part on its container's fill. */
  transparentAtRest?: boolean;
  /** The icon's size, when not the control size's. */
  iconSize?: LengthValue;
  /** The gap between the icon and the label, when not the control size's. */
  iconGap?: LengthValue;
  /** Drawn after the label (NavItem's count), given whether the content is on the white fill. */
  after?: (onFocus: boolean) => ReactNode;
  icon?: ReactNode;
  /** The visible label. */
  label?: ReactNode;
  accessibleLabel?: string;
  forwardedRef: ForwardedRef<HTMLButtonElement>;
  /** Wraps the action with what follows its focus (IconButton's tooltip). */
  around?: (action: ReactElement, focused: boolean) => ReactNode;
}

/**
 * The inverted-fill action (docs/plans/style-guide.md, "Actions, focus and state"), shared by
 * Button and IconButton: transparent (solid surface) or translucent (over media) at rest,
 * translucent when selected, white with black content when focused, a darker white while pressed,
 * content at 40% when disabled. Focus is virtual: the navigation layer's, or the caller's
 * `focused`.
 */
export function ActionBase({
  shape,
  outlined,
  edgeTakesRoom = false,
  fullWidth = false,
  align = 'center',
  frame,
  transparentAtRest = false,
  iconSize,
  iconGap,
  after,
  icon,
  label,
  accessibleLabel,
  size = 'md',
  focused = false,
  selected = false,
  loading = false,
  disabled = false,
  type = 'button',
  onPress,
  onMouseMove,
  navId,
  role = 'button',
  forwardedRef,
  around,
  dataSet,
  'aria-disabled': ariaDisabled,
  ...props
}: ActionBaseProps) {
  const surface = useSurfaceContext();
  const nav = useNavFocus(navId, { focused, disabled, selected }, forwardedRef);
  const attributesRef = useWebAttributes({
    type,
    loading,
    // Announced as unavailable while it stays focusable, unlike `disabled`
    ariaDisabled: !disabled && ariaDisabled === true,
    disabled,
  });
  const ref = useMergedRef<HTMLButtonElement>(nav.ref, attributesRef);
  const isFocused = nav.focused && !disabled;
  const metrics = controlSize[size];
  const roomEdge = edgeTakesRoom && Platform.OS === 'web';

  const action = (
    <Pressable
      {...props}
      // react-native-web's host instance is the DOM element: the navigation layer measures and
      // mirrors focus on it (its DOM adapter, until Phase 3 reads layout through `measure`)
      ref={ref as unknown as Ref<HostInstance>}
      role={role}
      disabled={disabled}
      aria-label={accessibleLabel}
      aria-busy={loading || undefined}
      // `data-focused` is what the navigation layer's DOM adapter, useKeyboard and menus look for
      // to find the focused control on the web (until Phase 3)
      dataSet={{ ...touchTarget(size), ...(isFocused ? { focused: '' } : null), ...dataSet }}
      onPress={loading ? undefined : onPress}
      onMouseMove={() => {
        nav.onPointerFocus();
        onMouseMove?.();
      }}
      style={({ pressed }) => {
        const look = lookOf({
          surface,
          selected,
          focused: isFocused,
          pressed: pressed && !disabled && !loading,
          transparentAtRest,
        });
        return [
          styles.action,
          frame ?? [sizes[size], shape === 'circle' && circles[size]],
          fullWidth ? styles.fullWidth : styles.inline,
          align === 'start' && styles.alignStart,
          look.fill,
          outlined && (roomEdge ? styles.borderEdge : edges[size]),
          outlined &&
            (disabled
              ? roomEdge
                ? styles.borderDisabled
                : styles.outlineDisabled
              : look.outlined
                ? roomEdge
                  ? styles.border
                  : styles.outline
                : null),
          loading ? styles.busy : disabled ? styles.disabled : null,
        ];
      }}
    >
      {({ pressed }) => {
        const tone: Tone = disabled
          ? 'disabled'
          : isFocused || (pressed && !loading)
            ? 'onFocus'
            : 'rest';
        const content = toneColor[tone];
        // Text alone: the spinner takes the label's place, which keeps its room (hidden), so the
        // action doesn't change size
        const spinnerOverLabel = loading && !icon && label !== undefined;
        return (
          <>
            {spinnerOverLabel && (
              <View aria-hidden style={[styles.spinnerOverLabel, iconTones[tone]]}>
                <ActionSpinner size={metrics.icon} color={content} />
              </View>
            )}
            {(icon || (loading && label === undefined)) && (
              <View
                aria-hidden
                style={[
                  styles.iconSlot,
                  iconSlots[size],
                  iconSize !== undefined && {
                    width: iconSize,
                    height: iconSize,
                    // The web's icon is 1em
                    ...webStyle({ fontSize: iconSize }),
                  },
                  label !== undefined &&
                    (iconGap === undefined ? iconGaps[size] : { marginEnd: iconGap }),
                  iconTones[tone],
                ]}
              >
                {loading ? (
                  <ActionSpinner size={metrics.icon} color={content} />
                ) : (
                  <IconContext.Provider
                    value={{ size: points(iconSize ?? metrics.icon), color: content }}
                  >
                    <View style={styles.icon}>{icon}</View>
                  </IconContext.Provider>
                )}
              </View>
            )}
            {label !== undefined && (
              <Text
                numberOfLines={Platform.OS === 'web' ? undefined : 1}
                style={[
                  typeRoles[metrics.text],
                  styles.label,
                  labelTones[tone],
                  spinnerOverLabel && styles.hiddenLabel,
                ]}
              >
                {label}
              </Text>
            )}
            {after?.(tone === 'onFocus')}
          </>
        );
      }}
    </Pressable>
  );
  return around ? around(action, isFocused) : action;
}

/** The label's type role, as classes. */
const typeRoles = StyleSheet.create(typeStyle);

/** The content's colour: at rest, on the focused (or pressed) white fill, disabled. */
type Tone = 'rest' | 'onFocus' | 'disabled';

const toneColor: Record<Tone, string> = {
  rest: color.onAction,
  onFocus: color.onActionFocus,
  disabled: color.onActionDisabled,
};

const labelTones = StyleSheet.create({
  rest: { color: toneColor.rest },
  onFocus: { color: toneColor.onFocus },
  disabled: { color: toneColor.disabled },
});

/** On the web an icon (or the spinner) draws in `currentColor`: its slot carries the colour. */
const iconTones = StyleSheet.create({
  rest: webStyle({ color: toneColor.rest }),
  onFocus: webStyle({ color: toneColor.onFocus }),
  disabled: webStyle({ color: toneColor.disabled }),
});

type Look = { fill: object | null; outlined: boolean };

function lookOf({
  surface,
  selected,
  focused,
  pressed,
  transparentAtRest,
}: {
  surface: 'solid' | 'overMedia';
  selected: boolean;
  focused: boolean;
  pressed: boolean;
  transparentAtRest: boolean;
}): Look {
  if (pressed) return { fill: styles.pressed, outlined: false };
  if (focused) return { fill: styles.focused, outlined: false };
  if (transparentAtRest) return { fill: null, outlined: false };
  if (selected || surface === 'overMedia') return { fill: styles.translucent, outlined: true };
  return { fill: null, outlined: true };
}

/**
 * What react-native-web won't do for the web's element:
 * - `type="submit"`: it always renders `type="button"` and never writes it again, so the attribute
 *   set here stays; the button submits its form natively, Enter in a field included, besides
 *   calling `onPress`. Busy, it stays the form's submitter (or Enter in a lone field would submit
 *   the form without it) and its clicks are cancelled.
 * - `aria-disabled` without `disabled`: it writes its own from `disabled`, and a disabled
 *   `<button>` can't take the focus the remote moves through it. React removes `aria-disabled`
 *   when `disabled` goes from true to false; this effect runs after and sets it again.
 * - Space on a host that isn't a `<button>` (a tab renders a `<div>`): it presses only on Enter
 *   there. Inside the navigation layer Space never reaches it: the layer confirms with it first.
 * All of it is attached from the ref callback, so it follows the host when React replaces it
 * (a `role` change swaps a `<div>` for a `<button>`), and reads the latest props; a layout effect
 * writes the attributes again when those change, before anything can click.
 */
function useWebAttributes(props: {
  type: 'button' | 'submit';
  loading: boolean;
  ariaDisabled: boolean;
  disabled: boolean;
}) {
  const latest = useRef(props);
  latest.current = props;
  const element = useRef<HTMLElement | null>(null);
  /** Takes the listeners off the host they were added to. */
  const detach = useRef<(() => void) | null>(null);
  const { type, ariaDisabled, disabled } = props;

  useLayoutEffect(() => {
    if (Platform.OS === 'web' && element.current) writeAttributes(element.current, latest.current);
  }, [type, ariaDisabled, disabled]);

  // Called with null, or straight with the next host: either way the last one is let go first
  // (the merged ref drops a returned cleanup)
  return useCallback((node: HTMLElement | null) => {
    detach.current?.();
    detach.current = null;
    element.current = node;
    if (Platform.OS !== 'web' || !node) return;
    writeAttributes(node, latest.current);

    // Busy, its form isn't submitted (`onPress` is already off)
    const onClick = (event: Event) => {
      if (latest.current.loading) event.preventDefault();
    };
    let spaceDown = false;
    const spacePresses = () => !(node instanceof HTMLButtonElement) && !latest.current.disabled;
    const isSpace = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Spacebar';
    const onKeyDown = (event: KeyboardEvent) => {
      if (!spacePresses() || !isSpace(event) || event.target !== node || event.defaultPrevented)
        return;
      // No page scroll; it presses on release, as a button does
      event.preventDefault();
      spaceDown = true;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isSpace(event) || !spaceDown) return;
      spaceDown = false;
      if (spacePresses()) node.click();
    };
    // Focus leaving cancels the press, as on a button, even if it comes back before the release
    const onBlur = () => {
      spaceDown = false;
    };
    node.addEventListener('click', onClick);
    node.addEventListener('keydown', onKeyDown);
    node.addEventListener('keyup', onKeyUp);
    node.addEventListener('blur', onBlur);
    detach.current = () => {
      node.removeEventListener('click', onClick);
      node.removeEventListener('keydown', onKeyDown);
      node.removeEventListener('keyup', onKeyUp);
      node.removeEventListener('blur', onBlur);
    };
  }, []);
}

function writeAttributes(
  node: HTMLElement,
  { type, ariaDisabled, disabled }: { type: string; ariaDisabled: boolean; disabled: boolean }
) {
  if (node instanceof HTMLButtonElement) node.setAttribute('type', type);
  if (ariaDisabled) node.setAttribute('aria-disabled', 'true');
  // Disabled, the attribute is react-native-web's
  else if (!disabled) node.removeAttribute('aria-disabled');
}

/**
 * The edge of an outlined action: an inset shadow on the web, which takes no room; on the TV a
 * 1-point border (see `edges`), coloured here and transparent when the edge isn't shown.
 */
const edge = (borderColor: string) =>
  Platform.OS === 'web'
    ? webStyle({ boxShadow: `inset 0 0 0 1px ${borderColor}` })
    : { borderColor };

const styles = StyleSheet.create({
  action: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.full,
    ...webStyle({
      verticalAlign: 'middle',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
      // Focus is virtual and shown by the fill; a mirrored DOM focus draws nothing
      outlineStyle: 'none',
    }),
  },
  inline: webStyle({ display: 'inline-flex' }),
  fullWidth: { width: '100%' },
  alignStart: { justifyContent: 'flex-start' },
  translucent: { backgroundColor: color.actionTranslucent },
  focused: { backgroundColor: color.actionFocus },
  pressed: { backgroundColor: color.actionPressed },
  outline: edge(color.borderControl),
  outlineDisabled: edge(color.borderSubtle),
  borderEdge: { borderWidth: 1, borderStyle: 'solid', borderColor: 'transparent' },
  border: { borderColor: color.borderControl },
  borderDisabled: { borderColor: color.borderSubtle },
  busy: webStyle({ cursor: 'progress' }),
  disabled: webStyle({ cursor: 'default' }),
  iconSlot: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  icon: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  label: webStyle({ display: 'block', whiteSpace: 'nowrap' }),
  // Still read out: `aria-busy` says what's happening, the name stays the label
  hiddenLabel: { opacity: 0 },
  spinnerOverLabel: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/** The control sizes: height, a minimum width of the height, padding and the label's type. */
const sizes = StyleSheet.create(
  Object.fromEntries(
    Object.entries(controlSize).map(([name, metrics]) => [
      name,
      {
        height: metrics.height,
        minWidth: metrics.height,
        paddingHorizontal: metrics.paddingX,
      },
    ])
  ) as Record<ControlSize, object>
);

/**
 * An outlined action's room for its edge on the TV: a border always there (transparent unless
 * shown, so focusing moves nothing), taken from the padding so the content sits where the web's
 * inset shadow leaves it.
 */
const edges = StyleSheet.create(
  Object.fromEntries(
    Object.entries(controlSize).map(([name, metrics]) => [
      name,
      Platform.OS === 'web'
        ? {}
        : {
            borderWidth: 1,
            borderColor: 'transparent',
            paddingHorizontal: points(metrics.paddingX) - 1,
          },
    ])
  ) as Record<ControlSize, object>
);

/** The icon slot: the control size's icon size. */
const iconSlots = StyleSheet.create(
  Object.fromEntries(
    Object.entries(controlSize).map(([name, metrics]) => [
      name,
      {
        width: metrics.icon,
        height: metrics.icon,
        // The web's spinner is 1em
        ...webStyle({ fontSize: metrics.icon, lineHeight: 0 }),
      },
    ])
  ) as Record<ControlSize, object>
);

/** The gap after the icon when a label follows (on its end side: mirrored right to left). */
const iconGaps = StyleSheet.create(
  Object.fromEntries(
    Object.entries(controlSize).map(([name, metrics]) => [name, { marginEnd: metrics.iconGap }])
  ) as Record<ControlSize, object>
);

/** Icon-only actions are circles: a fully rounded square. */
const circles = StyleSheet.create(
  Object.fromEntries(
    Object.entries(controlSize).map(([name, metrics]) => [
      name,
      { width: metrics.height, paddingHorizontal: 0 },
    ])
  ) as Record<ControlSize, object>
);
