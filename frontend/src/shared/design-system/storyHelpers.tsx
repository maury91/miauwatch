/**
 * Story-only helpers, on React Native for the TV's story runner (tizen/js/storybook). The web's
 * Storybook takes storyHelpers.web.tsx, the same helpers in DOM elements, so the web's stories and
 * visual snapshots stay as they were.
 */
import type { GroupLayout } from '@shared/navigation/types';
import { Children, isValidElement, type ReactNode, useState } from 'react';
import { type GradientLayer, StyleSheet, View } from 'react-native';

import { Text } from './text/Text';
import { color, radius, space } from './foundations';
import { SurfaceContextProvider, type SurfaceContextValue } from './surface';

/** The web's stand-in artwork (a 115° gradient) as the TV draws it: stops along that angle. */
const artworkStops = [
  [0, '#f4d58d'],
  [0.3, '#e07a5f'],
  [0.65, '#3d405b'],
  [1, '#0b132b'],
] as const;

function artwork(width: number, height: number): GradientLayer[] {
  // CSS's angle: 0° points up, clockwise; the line is as long as the box's projection on it
  const angle = (115 * Math.PI) / 180;
  const dx = Math.sin(angle);
  const dy = -Math.cos(angle);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  const cx = width / 2;
  const cy = height / 2;
  return [
    {
      type: 'linear',
      x0: cx - dx * half,
      y0: cy - dy * half,
      x1: cx + dx * half,
      y1: cy + dy * half,
      stops: artworkStops,
    },
  ];
}

/** A story-only stage: canvas, or artwork for `overMedia`, providing the surface context. */
export function SurfaceStage({
  surface,
  children,
}: {
  surface: SurfaceContextValue;
  children: ReactNode;
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  // A matrix of state cells flows in rows, as the web's inline blocks do
  const cells = Children.toArray(children).every(
    child => isValidElement(child) && child.type === StateCell
  );
  return (
    <SurfaceContextProvider value={surface}>
      <View
        onLayout={
          surface === 'overMedia'
            ? ({ nativeEvent: { layout } }) =>
                setSize({ width: layout.width, height: layout.height })
            : undefined
        }
        style={[
          styles.stage,
          cells && styles.cells,
          surface === 'overMedia' ? styles.overMedia : styles.solid,
          surface === 'overMedia' &&
            size && { experimental_gradients: artwork(size.width, size.height) },
        ]}
      >
        {children}
      </View>
    </SurfaceContextProvider>
  );
}

/** A labelled cell of a state matrix. */
export function StateCell({ name, children }: { name: string; children: ReactNode }) {
  return (
    <View style={styles.cell}>
      <View style={styles.caption}>
        <Text variant="caption" tone="secondary">
          {name}
        </Text>
      </View>
      {children}
    </View>
  );
}

/**
 * Story-only: the navigation layer around an example. The layer is DOM-based until Phase 3 of the
 * React Native plan, so on the TV the example renders without it: `focused` props show, the
 * remote moves nothing.
 */
export function NavigationStage({
  children,
}: {
  layout?: GroupLayout;
  initialId?: string;
  children: ReactNode;
}) {
  return <>{children}</>;
}

/** Story-only: focuses a node when the example mounts. Nothing on the TV until Phase 3. */
export function InitialFocus(_: { id: string; part?: string }) {
  return null;
}

const styles = StyleSheet.create({
  stage: { padding: space.lg, borderRadius: radius.md, alignItems: 'flex-start' },
  cells: { flexDirection: 'row', flexWrap: 'wrap' },
  solid: { backgroundColor: color.canvas },
  overMedia: { backgroundColor: '#3d405b' },
  cell: { marginEnd: space.lg, marginBottom: space.md, alignItems: 'flex-start' },
  caption: { marginBottom: space.xs },
});
