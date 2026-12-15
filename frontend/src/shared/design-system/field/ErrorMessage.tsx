import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { color, points, rem, rems, space, typeStyle } from '../foundations';
import { IconContext } from '../icon/iconContext';
import { webStyle } from '../platform';
import * as tokens from '../tokens';

import AlertIcon from '~icons/mdi/alert-circle-outline';

/** A validation message: danger color plus an icon, never color alone. */
export function ErrorMessage({ id, children }: { id: string; children: ReactNode }) {
  return (
    <View id={id} style={styles.error}>
      <View aria-hidden style={styles.icon}>
        <IconContext.Provider value={{ size: points(iconSize), color: color.danger }}>
          {/* One line of caption text tall, so the icon centres on the first line */}
          <View style={styles.iconBox}>
            <AlertIcon />
          </View>
        </IconContext.Provider>
      </View>
      <Text style={[typeRoles.caption, styles.text]}>{children}</Text>
    </View>
  );
}

const typeRoles = StyleSheet.create(typeStyle);

/** 1.125 times the caption's size. */
const iconSize = rem(rems(tokens.typeScale.caption.fontSize) * 1.125);

const styles = StyleSheet.create({
  error: { flexDirection: 'row', alignItems: 'flex-start', marginTop: space.xs },
  icon: {
    flexShrink: 0,
    height: typeStyle.caption.lineHeight,
    marginEnd: space['2xs'],
    justifyContent: 'center',
  },
  iconBox: {
    width: iconSize,
    height: iconSize,
    ...webStyle({ fontSize: iconSize, lineHeight: 0, color: color.danger }),
  },
  text: { flexShrink: 1, color: color.danger },
});
