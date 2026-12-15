import type { ReactNode, Ref } from 'react';
import { type HostInstance, StyleSheet, Text, View } from 'react-native';

import { ErrorMessage } from '../field/ErrorMessage';
import { FocusOutline } from '../focus-outline/FocusOutline';
import { color, duration, points, radius, rem, rems, space, typeStyle } from '../foundations';
import { IconContext } from '../icon/iconContext';
import { useNavFocus } from '../navFocus';
import { webStyle } from '../platform';
import * as tokens from '../tokens';

import CheckIcon from '~icons/mdi/check-bold';
import MixedIcon from '~icons/mdi/minus-thick';

/**
 * Checkbox, Radio and Switch (docs/plans/style-guide.md, section 4 and 8.2). Choices cannot invert,
 * so virtual focus is the white outline, drawn around the whole choice (indicator and label) so it
 * reads at TV distance. Selection is a fill: the indicator turns white with a dark mark, never the
 * brand color.
 */

/** Text and state every choice shares. All text comes from the feature (it is translated there). */
export interface ChoiceProps {
  /** Always visible; names the control. */
  label: string;
  /** Help below the label. Not a focus target. */
  description?: ReactNode;
  /**
   * Virtual focus, owned by the navigation layer (the pointer focuses what it moves onto). Shown as
   * the white outline around the whole choice; DOM focus never changes the look.
   */
  focused?: boolean;
  /** Called when the pointer moves onto the choice, so the navigation layer can focus it. */
  onPointerFocus?: () => void;
  /** See NavigableProps: registers the whole choice with the navigation layer. */
  navId?: string;
}

interface ChoiceFrameProps extends Omit<ChoiceProps, 'description'> {
  description?: ReactNode;
  /** Id of the label text: the control's `aria-labelledby`, so the description is not in its name. */
  labelId: string;
  descriptionId?: string;
  /** The indicator drawn, after the text at the far end for a switch. */
  kind: 'checkbox' | 'radio' | 'switch';
  checked: boolean;
  mixed?: boolean;
  invalid?: boolean;
  disabled: boolean;
  /** `rows`: a full-width row on a quiet fill (RadioGroup's panel list); `plain` hugs the text. */
  appearance?: 'plain' | 'rows';
  /** The web's native control (ChoiceControl), over the indicator. */
  control: ReactNode;
  /** Short facts after the text, at the far end (a radio row's Badge). */
  metadata?: ReactNode;
}

/**
 * The shared shell of a choice: the indicator with its native control and the text. On the web it
 * is a `<label>`, so a press anywhere on it toggles natively. The outline is drawn around all of it.
 */
export function ChoiceFrame({
  label,
  description,
  descriptionId,
  labelId,
  focused = false,
  onPointerFocus,
  navId,
  kind,
  checked,
  mixed = false,
  invalid = false,
  disabled,
  appearance = 'plain',
  control,
  metadata,
}: ChoiceFrameProps) {
  // A radio option is the selected child its group is entered at
  const nav = useNavFocus<HTMLLabelElement>(navId, { focused, disabled, selected: checked });
  const atEnd = kind === 'switch';
  const rows = appearance === 'rows';
  const on = checked && !mixed;
  const slot = (
    <View style={[styles.slot, atEnd ? styles.slotAtEnd : styles.slotAtStart]}>
      <Indicator kind={kind} checked={on} mixed={mixed} invalid={invalid} disabled={disabled} />
      {control}
    </View>
  );
  return (
    <View
      // react-native-web renders the `label` role as a `<label>`; the TV ignores it
      role={'label' as 'none'}
      ref={nav.ref as unknown as Ref<HostInstance>}
      dataSet={{
        ...(nav.focused ? { focused: '' } : null),
        ...(on ? { checked: '' } : null),
        ...(mixed ? { mixed: '' } : null),
        ...(invalid ? { invalid: '' } : null),
        ...(disabled ? { disabled: '' } : null),
      }}
      onMouseMove={() => {
        nav.onPointerFocus();
        onPointerFocus?.();
      }}
      style={[
        styles.choice,
        atEnd ? styles.spread : styles.hug,
        rows && styles.row,
        rows && on && styles.rowChecked,
        disabled && styles.disabledCursor,
      ]}
    >
      {!atEnd && slot}
      <View style={styles.text}>
        <Text id={labelId} style={[typeRoles.body, disabled ? tones.disabled : tones.primary]}>
          {label}
        </Text>
        {description ? (
          <Text
            id={descriptionId}
            style={[typeRoles.caption, disabled ? tones.disabled : tones.secondary]}
          >
            {description}
          </Text>
        ) : null}
      </View>
      {metadata ? <View style={styles.metadata}>{metadata}</View> : null}
      {atEnd && slot}
      <FocusOutline visible={nav.focused} radius="md" gap={rows ? undefined : outlineGap} />
    </View>
  );
}

/** A choice's error below it. */
export function ChoiceError({ id, children }: { id?: string; children: ReactNode }) {
  if (!id || !children) return null;
  return <ErrorMessage id={id}>{children}</ErrorMessage>;
}

function Indicator({
  kind,
  checked,
  mixed,
  invalid,
  disabled,
}: {
  kind: ChoiceFrameProps['kind'];
  checked: boolean;
  mixed: boolean;
  invalid: boolean;
  disabled: boolean;
}) {
  const filled = kind !== 'radio' && (checked || mixed);
  const edge = [
    filled && styles.filled,
    kind === 'radio' && checked && styles.edgeOn,
    invalid && styles.edgeInvalid,
    disabled && styles.edgeDisabled,
    disabled && checked && (kind === 'radio' ? styles.edgeOnDisabled : styles.filledDisabled),
  ];
  if (kind === 'switch')
    return (
      <View style={[styles.box, styles.track, ...edge]}>
        <View
          style={[
            styles.thumb,
            checked ? styles.thumbOn : styles.thumbOff,
            disabled && (checked ? styles.thumbOnDisabled : styles.thumbDisabled),
          ]}
        />
      </View>
    );
  if (kind === 'radio')
    return (
      <View style={[styles.box, styles.circle, ...edge]}>
        <View
          style={[
            styles.dot,
            checked ? styles.dotOn : styles.dotOff,
            disabled && styles.dotDisabled,
          ]}
        />
      </View>
    );
  return (
    <View style={[styles.box, styles.square, ...edge]}>
      {(mixed || checked) && (
        <IconContext.Provider value={{ size: markPoints, color: color.canvas }}>
          <View style={styles.mark}>{mixed ? <MixedIcon /> : <CheckIcon />}</View>
        </IconContext.Provider>
      )}
    </View>
  );
}

const typeRoles = StyleSheet.create(typeStyle);

const tones = StyleSheet.create({
  primary: { color: color.text },
  secondary: { color: color.textSecondary },
  disabled: { color: color.textDisabled },
});

/** The outline keeps this far (rems) from a plain choice's text. */
const outlineGap = rems(tokens.space['2xs']);

/** The indicator is as tall as one line of label text. */
const lineHeight = typeStyle.body.lineHeight;
const indicatorSize = 1.25;
const indicatorBorder = 0.125;
const mark = 1;
const markPoints = points(rem(mark));

const trackWidth = 2.25;
const trackHeight = 1.25;
const thumbSize = 0.875;
const thumbInset = (trackHeight - thumbSize) / 2 - indicatorBorder;
const thumbTravel = trackWidth - thumbSize - 2 * (thumbInset + indicatorBorder);

const motion = webStyle({
  transitionDuration: `${duration.fast}ms`,
  transitionTimingFunction: tokens.easing.standard,
});

const styles = StyleSheet.create({
  choice: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'flex-start',
    minWidth: 0,
    ...webStyle({
      cursor: 'pointer',
      userSelect: 'none',
      WebkitUserSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    }),
  },
  /** Hugs its content, so the outline wraps the choice. */
  hug: { alignSelf: 'flex-start' },
  /** A switch row spans its container, the switch at the far end. */
  spread: { alignSelf: 'stretch', justifyContent: 'space-between' },
  row: {
    alignSelf: 'stretch',
    alignItems: 'center',
    minHeight: rem(3),
    paddingVertical: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: color.surfaceHover,
    ...motion,
    ...webStyle({ transitionProperty: 'background-color' }),
  },
  rowChecked: { backgroundColor: color.borderSubtle },
  disabledCursor: webStyle({ cursor: 'default' }),
  text: { flexShrink: 1, minWidth: 0 },
  metadata: {
    flexDirection: 'row',
    flexShrink: 0,
    alignItems: 'center',
    marginStart: 'auto',
    paddingStart: space.sm,
  },
  /** Holds the indicator, one line tall, so it centres on the label's first line. */
  slot: { position: 'relative', flexShrink: 0, justifyContent: 'center', height: lineHeight },
  slotAtStart: { marginEnd: space.sm },
  slotAtEnd: { marginStart: space.md },
  box: {
    alignItems: 'center',
    justifyContent: 'center',
    width: rem(indicatorSize),
    height: rem(indicatorSize),
    borderWidth: rem(indicatorBorder),
    borderColor: color.borderControl,
  },
  square: { borderRadius: radius.sm },
  circle: { borderRadius: radius.full },
  track: {
    width: rem(trackWidth),
    height: rem(trackHeight),
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
  filled: { backgroundColor: color.text, borderColor: color.text },
  filledDisabled: { backgroundColor: color.textDisabled, borderColor: color.textDisabled },
  edgeOn: { borderColor: color.text },
  edgeOnDisabled: { borderColor: color.textDisabled },
  edgeInvalid: { borderColor: color.danger },
  edgeDisabled: { borderColor: color.borderSubtle },
  mark: {
    width: rem(mark),
    height: rem(mark),
    alignItems: 'center',
    justifyContent: 'center',
    // The web's icon is 1em, in the box's colour
    ...webStyle({ fontSize: rem(mark), lineHeight: 0, color: color.canvas }),
  },
  /** The radio's dot, scaled in when selected. */
  dot: {
    width: rem(0.625),
    height: rem(0.625),
    borderRadius: radius.full,
    backgroundColor: color.text,
    ...motion,
    ...webStyle({ transitionProperty: 'transform' }),
  },
  dotOn: { transform: [{ scale: 1 }] },
  dotOff: { transform: [{ scale: 0 }] },
  dotDisabled: { backgroundColor: color.textDisabled },
  /** Placed from the start edge, mirrored right to left. */
  thumb: {
    position: 'absolute',
    top: rem(thumbInset),
    width: rem(thumbSize),
    height: rem(thumbSize),
    borderRadius: radius.full,
    backgroundColor: color.text,
    ...motion,
    ...webStyle({ transitionProperty: 'inset-inline-start, left, right' }),
  },
  thumbOff: { start: rem(thumbInset) },
  thumbOn: { start: rem(thumbInset + thumbTravel), backgroundColor: color.canvas },
  thumbDisabled: { backgroundColor: color.textDisabled },
  thumbOnDisabled: { backgroundColor: color.borderSubtle },
});
