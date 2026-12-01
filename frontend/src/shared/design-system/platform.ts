import { Platform, type TextStyle } from 'react-native';

/**
 * CSS that only react-native-web applies, where React Native's styles can't say it (a migration
 * fallback: docs/plans/react-native-plan.md, "Extensions beyond React Native"). The TV gets nothing.
 * Keep it to what the DOM around not-yet-migrated components needs.
 */
export function webStyle(css: Record<string, string | number>): TextStyle {
  return Platform.OS === 'web' ? (css as TextStyle) : {};
}
