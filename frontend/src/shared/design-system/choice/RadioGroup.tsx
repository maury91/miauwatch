import { FocusGroup } from '@shared/navigation/NavigationProvider';
import { type KeyboardEvent, type ReactNode, useId } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { color, space, typeStyle } from '../foundations';
import { webStyle } from '../platform';
import { RadioControl } from './ChoiceControl';
import { ChoiceError, ChoiceFrame } from './ChoiceFrame';
import { useChoiceIds } from './useChoiceIds';

export interface RadioOption<Value extends string = string> {
  value: Value;
  label: string;
  description?: ReactNode;
  /** Short facts at the option's end (a Badge such as "Default"); shown with `appearance="rows"`. */
  metadata?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<Value extends string = string> {
  /** The question the choices answer; the group's accessible name. */
  label: string;
  /** Keeps the label for assistive technology only, when a heading above already shows it. */
  hideLabel?: boolean;
  /** Short text next to the label, such as a translated "Optional". */
  indicator?: string;
  /** Help below the label. Not a focus target. */
  description?: ReactNode;
  /** Validation message below the choices, with an icon. */
  error?: ReactNode;
  options: readonly RadioOption<Value>[];
  /** The chosen value; `null` before a choice. */
  value: Value | null;
  onChange: (value: Value) => void;
  /** Vertical moves with Up/Down, horizontal with Left/Right (style guide, section 9). */
  orientation?: 'vertical' | 'horizontal';
  /**
   * `rows` draws each option as a full-width row on a quiet fill, with its `metadata` at the end
   * (a panel's list of choices); `plain` hugs the text. Vertical only.
   */
  appearance?: 'plain' | 'rows';
  /** The option holding virtual focus (outline). Confirm selects it: focus never selects. */
  focusedValue?: Value;
  /** Called when the pointer moves onto an option, so the navigation layer can focus it. */
  onPointerFocus?: (value: Value) => void;
  /** Form field name. Generated when not given. */
  name?: string;
  disabled?: boolean;
  /**
   * Registers the options as a group with the navigation layer (each `<navId>:<value>`), moving
   * along `orientation` and entered at the chosen option. See NavigableProps.
   */
  navId?: string;
}

const ARROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/**
 * A DOM-focused native radio selects its neighbour on an arrow key (a simulated click). Focus only
 * moves; Confirm selects, so the browser's arrow behaviour is cancelled.
 */
const preventArrowSelection = (event: KeyboardEvent<HTMLInputElement>) => {
  if (ARROW_KEYS.has(event.key)) event.preventDefault();
};

/**
 * One choice among a few visible options. Moving focus never changes the choice; Confirm (or a
 * press) selects the focused option, as TV manual activation requires. Use Select when the list is
 * long or space is tight.
 */
export function RadioGroup<Value extends string = string>({
  label,
  hideLabel = false,
  indicator,
  description,
  error,
  options,
  value,
  onChange,
  orientation = 'vertical',
  appearance = 'plain',
  focusedValue,
  onPointerFocus,
  name,
  disabled = false,
  navId,
}: RadioGroupProps<Value>) {
  const generatedName = useId();
  const { labelId, descriptionId, errorId, describedBy } = useChoiceIds(description, error);
  const horizontal = orientation === 'horizontal';
  const rows = appearance === 'rows' && !horizontal;
  return (
    <View
      role="group"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      aria-invalid={error ? true : undefined}
      style={styles.group}
    >
      <View style={[styles.labelRow, hideLabel && styles.visuallyHidden]}>
        <Text id={labelId} style={[typeRoles.label, styles.label]}>
          {label}
        </Text>
        {indicator ? <Text style={[typeRoles.caption, styles.indicator]}>{indicator}</Text> : null}
      </View>
      {description ? (
        <Text id={descriptionId} style={[typeRoles.caption, styles.description]}>
          {description}
        </Text>
      ) : null}
      <FocusGroup id={navId} layout={orientation} disabled={navId === undefined}>
        <View style={[styles.options, horizontal && styles.horizontal, rows && styles.rows]}>
          {options.map((option, index) => {
            const optionDisabled = disabled || Boolean(option.disabled);
            // By position: a value may hold a space, which would split an ID reference list
            const optionId = `${generatedName}-${index}`;
            return (
              <View
                key={option.value}
                style={rows ? styles.rowOption : horizontal ? styles.inlineOption : styles.option}
              >
                <ChoiceFrame
                  kind="radio"
                  appearance={rows ? 'rows' : 'plain'}
                  label={option.label}
                  description={option.description}
                  metadata={rows ? option.metadata : undefined}
                  labelId={`${optionId}-label`}
                  descriptionId={option.description ? `${optionId}-description` : undefined}
                  focused={focusedValue === option.value}
                  navId={navId === undefined ? undefined : `${navId}:${option.value}`}
                  onPointerFocus={() => onPointerFocus?.(option.value)}
                  checked={value === option.value}
                  invalid={Boolean(error)}
                  disabled={optionDisabled}
                  control={
                    <RadioControl
                      name={name ?? generatedName}
                      aria-labelledby={`${optionId}-label`}
                      aria-describedby={option.description ? `${optionId}-description` : undefined}
                      value={option.value}
                      checked={value === option.value}
                      disabled={optionDisabled}
                      onSelect={() => onChange(option.value)}
                      onKeyDown={preventArrowSelection}
                    />
                  }
                />
              </View>
            );
          })}
        </View>
      </FocusGroup>
      <ChoiceError id={errorId}>{error}</ChoiceError>
    </View>
  );
}

const typeRoles = StyleSheet.create(typeStyle);

const styles = StyleSheet.create({
  group: { minWidth: 0 },
  labelRow: { flexDirection: 'row', alignItems: 'baseline', marginBottom: space.xs },
  label: { color: color.text },
  indicator: { marginStart: space.xs, color: color.textSecondary },
  description: { marginTop: space.xs, color: color.textSecondary },
  /** Kept for assistive technology only, when a heading above already shows the label. */
  visuallyHidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    margin: -1,
    overflow: 'hidden',
    ...webStyle({ clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }),
  },
  options: { alignItems: 'flex-start' },
  horizontal: { flexDirection: 'row', flexWrap: 'wrap' },
  rows: { alignItems: 'stretch' },
  // Room for the outline between choices
  option: { marginVertical: space.xs },
  inlineOption: { marginTop: space.xs, marginEnd: space.lg },
  rowOption: { marginBottom: space.xs },
});
