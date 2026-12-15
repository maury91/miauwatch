import { StyleSheet, Text, View } from 'react-native';

import { color, radius, rem, space } from '../foundations';
import { webStyle } from '../platform';
import { fontFamily } from '../tokens';

/**
 * A pill count ("3", "99+"): light on dark surfaces, dark on a focused (white) action. Badge's
 * `count` kind, and NavItem's.
 */
export function CountBadge({
  children,
  inverted = false,
  hidden = false,
}: {
  children: string;
  inverted?: boolean;
  /** Hidden from assistive technology: what it means is read elsewhere (NavItem's description). */
  hidden?: boolean;
}) {
  return (
    <View aria-hidden={hidden || undefined} style={[styles.pill, inverted && styles.pillInverted]}>
      <Text numberOfLines={1} style={[styles.text, inverted && styles.textInverted]}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: rem(1.25),
    height: rem(1.25),
    paddingHorizontal: space['2xs'],
    borderRadius: radius.full,
    backgroundColor: color.text,
    ...webStyle({ display: 'inline-flex', verticalAlign: 'middle' }),
  },
  pillInverted: { backgroundColor: color.canvas },
  text: {
    fontFamily,
    color: color.canvas,
    fontSize: rem(0.75),
    lineHeight: rem(0.75),
    fontWeight: '600',
    ...webStyle({ whiteSpace: 'nowrap' }),
  },
  textInverted: { color: color.text },
});
