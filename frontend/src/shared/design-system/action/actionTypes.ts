import type { LengthValue } from 'react-native';

export interface ActionSpinnerProps {
  /** The icon's size. */
  size: LengthValue;
  /** The action's content colour. */
  color: string;
}

/** Props every inverted-fill action shares. */
export interface ActionStateProps {
  /** Control size; `sm` is for web only (too small for TV). */
  size?: 'sm' | 'md' | 'lg';
  /**
   * Virtual focus, owned by the navigation layer (the pointer focuses what it moves onto). Shown as
   * the white fill; DOM focus never changes the look.
   */
  focused?: boolean;
  /**
   * Current state, not focus: the Home tab on Home, the chosen option. Shown as a translucent fill
   * on solid surfaces. Pair it with the semantic attribute the role needs (`aria-current`,
   * `aria-selected`); toggles use IconButton's `pressed`.
   */
  selected?: boolean;
  /**
   * Busy: the icon slot shows a spinner (text alone, in place of the label), focus and size stay,
   * and activation is ignored until it ends. Use `disabled` only for actions that are unavailable.
   */
  loading?: boolean;
}
