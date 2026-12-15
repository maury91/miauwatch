import { IS_TV } from '@shared/config/constants';
import type { ReactNode, Ref } from 'react';
import {
  type HostInstance,
  type LengthValue,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { ActionBase } from '../action/Action';
import {
  color,
  type ControlSize,
  controlSize,
  radius,
  rem,
  space,
  typeStyle,
} from '../foundations';
import { useNavComposite } from '../navFocus';
import { webStyle } from '../platform';
import { useSurfaceContext } from '../surface';

import CheckIcon from '~icons/mdi/check';
import CloseIcon from '~icons/mdi/close';

/**
 * Chips (docs/plans/style-guide.md, sections 4 and 8.4): pills in the `sm` (web) or `md` (TV)
 * control size, caption or label type.
 *
 * - Passive Chip: a label on an opaque quiet fill, never a focus target.
 * - FilterChip: an inverted-fill action, edged on solid surfaces like a text Button (on the web
 *   a border that takes room); selected adds the translucent fill and a check (the check carries
 *   selection over media, where rest is already translucent).
 * - RemovableChip: one edged pill holding two sibling actions, the body and the remove circle,
 *   each with its own white focus fill inside the edge.
 */

/** `sm` on the web (dense), `md` on TV. */
export type ChipSize = Extract<ControlSize, 'sm' | 'md'>;
const defaultSize: ChipSize = IS_TV || Platform.OS !== 'web' ? 'md' : 'sm';

export interface ChipProps {
  /** Short text from the feature (i18n). */
  children: string;
  size?: ChipSize;
}

/**
 * A passive label in a pill: a genre, a language. Never a focus target. An opaque quiet fill and
 * no edge, so it never reads as a resting action.
 */
export function Chip({ children, size = defaultSize }: ChipProps) {
  return (
    <View style={[styles.passive, passiveSizes[size]]}>
      <Text
        numberOfLines={Platform.OS === 'web' ? undefined : 1}
        style={[typeRoles[controlSize[size].text], styles.passiveLabel]}
      >
        {children}
      </Text>
    </View>
  );
}

export interface FilterChipProps {
  children: string;
  /** Whether the filter applies: translucent fill and a check, `aria-pressed`. */
  selected: boolean;
  /** Confirm or a press toggles it. */
  onSelectedChange: (selected: boolean) => void;
  /** Decorative icon shown while not selected (the check replaces it when selected). */
  icon?: ReactNode;
  /** Virtual focus (white fill), from the navigation layer. */
  focused?: boolean;
  onPointerFocus?: () => void;
  disabled?: boolean;
  size?: ChipSize;
  /** Fills its container's width, content at the start: a list of filters, one per line. */
  fullWidth?: boolean;
  /** See NavigableProps. A selected filter is where its group is entered. */
  navId?: string;
}

/** A toggleable filter: an inverted-fill action whose selection is carried by fill and check. */
export function FilterChip({
  children,
  selected,
  onSelectedChange,
  icon,
  focused = false,
  onPointerFocus,
  disabled = false,
  size = defaultSize,
  fullWidth = false,
  navId,
}: FilterChipProps) {
  const surface = useSurfaceContext();
  return (
    <ActionBase
      shape="pill"
      outlined={surface === 'solid'}
      edgeTakesRoom
      size={size}
      fullWidth={fullWidth}
      align={fullWidth ? 'start' : 'center'}
      icon={selected ? <CheckIcon /> : icon}
      label={children}
      selected={selected}
      aria-pressed={selected}
      focused={focused}
      disabled={disabled}
      navId={navId}
      onMouseMove={onPointerFocus}
      onPress={() => onSelectedChange(!selected)}
      forwardedRef={null}
    />
  );
}

export interface RemovableChipProps {
  /** The chip's text, such as a recent search. */
  children: string;
  /** Names the remove action, from the feature (i18n): "Remove “dune”". */
  removeLabel: string;
  onRemove: () => void;
  /** Activating the body (run the search again). Without it the body is not a focus target. */
  onClick?: () => void;
  /** Which part holds virtual focus. Right moves body → remove, edges exit. */
  focusedPart?: 'body' | 'remove';
  onPointerFocus?: (part: 'body' | 'remove') => void;
  size?: ChipSize;
  /** See NavigableProps: a composite of the body (when it acts) and the remove action. */
  navId?: string;
}

/**
 * A removable query: the body and the remove circle are sibling actions in one pill, each with its
 * own white focus fill. After removal the collection focuses the nearest chip.
 */
export function RemovableChip({
  children,
  removeLabel,
  onRemove,
  onClick,
  focusedPart: focusedPartProp,
  onPointerFocus: onPointerFocusProp,
  size = defaultSize,
  navId,
}: RemovableChipProps) {
  const surface = useSurfaceContext();
  const parts: ('body' | 'remove')[] = onClick ? ['body', 'remove'] : ['remove'];
  const { ref, focusedPart, onPointerFocus } = useNavComposite<'body' | 'remove', HTMLElement>(
    navId,
    parts,
    { focusedPart: focusedPartProp, onPointerFocus: onPointerFocusProp }
  );
  const partProps = (part: 'body' | 'remove') => ({
    shape: 'pill' as const,
    outlined: false,
    transparentAtRest: true,
    size,
    focused: focusedPart === part,
    // Where the navigation layer mirrors DOM focus for this part
    dataSet: { navPart: part },
    onMouseMove: () => onPointerFocus(part),
    forwardedRef: null,
  });
  return (
    <View
      // react-native-web's host instance is the DOM element the navigation layer measures
      ref={ref as unknown as Ref<HostInstance>}
      style={[styles.removable, pills[size], surface === 'overMedia' && styles.removableOverMedia]}
    >
      {onClick ? (
        <ActionBase
          {...partProps('body')}
          frame={[styles.part, bodies[size]]}
          label={children}
          onPress={onClick}
        />
      ) : (
        // A body without an action is text, not a control
        <View style={[styles.part, styles.passiveBody, bodies[size]]}>
          <Text
            numberOfLines={Platform.OS === 'web' ? undefined : 1}
            style={[typeRoles[controlSize[size].text], styles.bodyLabel]}
          >
            {children}
          </Text>
        </View>
      )}
      <ActionBase
        {...partProps('remove')}
        frame={[styles.part, styles.remove]}
        icon={<CloseIcon />}
        iconSize={removeIcon[size]}
        accessibleLabel={removeLabel}
        onPress={onRemove}
      />
    </View>
  );
}

const typeRoles = StyleSheet.create(typeStyle);

/** The pill's edge, and the gap between it and the parts inside. */
const edge = 1;
const innerInset = rem(0.125);

const styles = StyleSheet.create({
  passive: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    borderRadius: radius.full,
    backgroundColor: color.surfaceRaised,
    ...webStyle({ display: 'inline-flex', verticalAlign: 'middle' }),
  },
  passiveLabel: {
    color: color.text,
    ...webStyle({ whiteSpace: 'nowrap' }),
  },
  removable: {
    flexDirection: 'row',
    alignItems: 'stretch',
    maxWidth: '100%',
    padding: innerInset,
    borderWidth: edge,
    borderColor: color.borderControl,
    borderRadius: radius.full,
    ...webStyle({ display: 'inline-flex', verticalAlign: 'middle' }),
  },
  removableOverMedia: {
    borderColor: 'transparent',
    backgroundColor: color.actionTranslucent,
  },
  /** Both parts fill the pill's height inside its edge. */
  part: { height: '100%' },
  passiveBody: {
    flexDirection: 'row',
    alignItems: 'center',
    ...webStyle({ cursor: 'default' }),
  },
  bodyLabel: {
    color: color.onAction,
    ...webStyle({ display: 'block', whiteSpace: 'nowrap' }),
  },
  /** The remove circle, after the body. */
  remove: { aspectRatio: 1, paddingHorizontal: 0, marginStart: space['2xs'] },
});

const passiveSizes = StyleSheet.create({
  sm: { height: controlSize.sm.height, paddingHorizontal: controlSize.sm.paddingX },
  md: { height: controlSize.md.height, paddingHorizontal: controlSize.md.paddingX },
});

const pills = StyleSheet.create({
  sm: { height: controlSize.sm.height },
  md: { height: controlSize.md.height },
});

/** The body's padding, the shorter side toward the remove circle (mirrored right to left). */
const bodies = StyleSheet.create({
  sm: { paddingStart: space.sm, paddingEnd: space.xs },
  md: { paddingStart: space.md, paddingEnd: space.sm },
});

/** The remove circle's icon: smaller than the control size's, to fit the circle inside the pill. */
const removeIcon: Record<ChipSize, LengthValue> = {
  sm: rem(1),
  md: rem(1.25),
};
