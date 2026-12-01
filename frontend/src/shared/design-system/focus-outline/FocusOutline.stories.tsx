import type { Meta, StoryObj } from '@storybook/react-vite';
import { StyleSheet, View } from 'react-native';
import { expect, within } from 'storybook/test';

import { color, type Radius, radius, space } from '../foundations';
import { SurfaceStage } from '../storyHelpers';
import { Text } from '../text/Text';
import { FocusOutline } from './FocusOutline';

const meta = {
  title: 'Design System/Foundations/Focus outline',
  tags: ['autodocs', 'tv'],
  component: FocusOutline,
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'The focus outline on React Native: a ring in the focus colour (`focusRing.width`), `focusRing.offset` outside the control, its corners following the control’s radius at that distance. The control’s last child; it takes no space and no pointer events, and shows with opacity only, so focusing changes no layout. Focus itself comes from `shared/navigation`.',
      },
    },
  },
  args: { visible: true, radius: 'md' },
  decorators: [
    Story => (
      <SurfaceStage surface="solid">
        <Story />
      </SurfaceStage>
    ),
  ],
} satisfies Meta<typeof FocusOutline>;

export default meta;
type Story = StoryObj<typeof FocusOutline>;

function Control({ focused, rounded }: { focused: boolean; rounded?: Radius }) {
  return (
    <View style={[styles.control, { borderRadius: rounded ? radius[rounded] : 0 }]}>
      <Text variant="label" as="span">
        {focused ? 'Focused' : 'At rest'}
      </Text>
      <FocusOutline visible={focused} radius={rounded} />
    </View>
  );
}

/** At rest and focused, on square, rounded and pill corners. */
export const States: Story = {
  render: () => (
    <View style={styles.row}>
      <Control focused={false} rounded="md" />
      <Control focused />
      <Control focused rounded="md" />
      <Control focused rounded="lg" />
    </View>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [rest] = canvas.getAllByText(/At rest|Focused/);
    // The outline sits outside the control and changes nothing in its layout
    const control = rest!.parentElement!;
    const outline = control.lastElementChild as HTMLElement;
    const box = control.getBoundingClientRect();
    const ring = outline.getBoundingClientRect();
    await expect(ring.left).toBeLessThan(box.left);
    await expect(getComputedStyle(outline).opacity).toBe('0');
  },
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.xl, padding: space.md },
  control: {
    position: 'relative',
    minHeight: '2.5rem',
    paddingHorizontal: space.md,
    justifyContent: 'center',
    backgroundColor: color.control,
  },
});
