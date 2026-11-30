import { StyleSheet, View } from 'react-native';

import { color, focusRing, type Radius, rem, rems } from '../foundations';
import * as tokens from '../tokens';

export interface FocusOutlineProps {
  /** Shown while the control it outlines is focused. */
  visible: boolean;
  /** The control's corner radius (a token); the outline's corners follow it at its distance. */
  radius?: Radius;
}

/** From the control's edge to the outline's outer edge, in rems. */
const distance = rems(tokens.focusRing.width) + rems(tokens.focusRing.offset);

/**
 * The focus outline (docs/plans/style-guide.md, section 6): a ring in the focus colour,
 * `focusRing.offset` outside the control. The last child of a control with
 * `position: 'relative'`; it takes no space and no pointer events. Toggled with opacity, so
 * showing it changes no layout (one prop on the TV).
 */
export function FocusOutline({ visible, radius }: FocusOutlineProps) {
  return (
    <View
      aria-hidden
      pointerEvents="none"
      style={[styles.outline, radius && corners[radius], visible ? styles.visible : styles.hidden]}
    />
  );
}

const styles = StyleSheet.create({
  outline: {
    position: 'absolute',
    top: rem(-distance),
    right: rem(-distance),
    bottom: rem(-distance),
    left: rem(-distance),
    borderWidth: focusRing.width,
    borderColor: color.focusOutline,
    borderRadius: rem(distance),
  },
  visible: { opacity: 1 },
  hidden: { opacity: 0 },
});

/** Each radius token, grown by the outline's distance. */
const corners = StyleSheet.create(
  Object.fromEntries(
    Object.entries(tokens.radius).map(([name, value]) => [
      name,
      { borderRadius: rem(rems(value) + distance) },
    ])
  ) as Record<Radius, { borderRadius: ReturnType<typeof rem> }>
);
