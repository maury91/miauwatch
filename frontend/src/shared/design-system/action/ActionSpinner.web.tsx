import { ProgressSpinner } from '../progress/Progress';
import type { ActionSpinnerProps } from './actionTypes';

/**
 * A busy action's spinner in browsers: the design system's, 1em in the action's content colour
 * (its icon slot sets both).
 */
export function ActionSpinner(_props: ActionSpinnerProps) {
  return <ProgressSpinner decorative size="inherit" />;
}
