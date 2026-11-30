import { ActivityIndicator } from 'react-native';

import { points } from '../foundations';
import type { ActionSpinnerProps } from './actionTypes';

/** A busy action's spinner on the TV: React Native's indicator, in the action's content colour. */
export function ActionSpinner({ size, color }: ActionSpinnerProps) {
  return <ActivityIndicator size={points(size)} color={color} />;
}
