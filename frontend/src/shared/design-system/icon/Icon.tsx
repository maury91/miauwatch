import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { color as colors, type ControlSize, controlSize, points, rem } from '../foundations';
import { webStyle } from '../platform';
import { IconContext } from './iconContext';

export type IconProps = {
  /**
   * The icon (an `~icons/...` component): an SVG drawn in `currentColor` on the web, a tinted mask
   * on the TV. It fills the box.
   */
  children: ReactNode;
  /**
   * A control size's icon size, or `inherit`: 1em on the web, to match the surrounding text; the
   * body text's size on the TV, where nothing is inherited.
   */
  size?: ControlSize | 'inherit';
  /** Its colour. Unset, the surrounding text's colour on the web and the text colour on the TV. */
  color?: string;
} & (
  | {
      /** Meaningful on its own (a status with no text beside it): named as an image. */
      label: string;
    }
  | {
      /** Decorative (the default): hidden from assistive technology. */
      label?: undefined;
    }
);

type Sized = ReactElement<{ width?: string; height?: string }>;

/**
 * A standalone icon with the shared sizes. Icons inside Buttons, fields and list rows are sized by
 * those components; use this one beside text or as a status. Never a focus target.
 */
export function Icon({ children, size = 'inherit', color, label }: IconProps) {
  const box = size === 'inherit' ? undefined : controlSize[size].icon;
  return (
    <IconContext.Provider value={{ size: points(box ?? rem(1)), color: color ?? colors.text }}>
      <View
        {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
        style={[
          styles.icon,
          size === 'inherit' ? styles.inherit : styles[size],
          color !== undefined && webStyle({ color }),
        ]}
      >
        {Children.map(children, child =>
          isValidElement(child)
            ? cloneElement(child as Sized, { width: '100%', height: '100%' })
            : child
        )}
      </View>
    </IconContext.Provider>
  );
}

const styles = StyleSheet.create({
  icon: {
    flexGrow: 0,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    // Beside text on the web, as an inline box on the text's middle, in its colour
    ...webStyle({ display: 'inline-flex', verticalAlign: 'middle', color: 'inherit' }),
  },
  inherit:
    Platform.OS === 'web'
      ? webStyle({ width: '1em', height: '1em' })
      : { width: rem(1), height: rem(1) },
  sm: { width: controlSize.sm.icon, height: controlSize.sm.icon },
  md: { width: controlSize.md.icon, height: controlSize.md.icon },
  lg: { width: controlSize.lg.icon, height: controlSize.lg.icon },
});
