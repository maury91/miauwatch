import { NavigationStage } from '@shared/design-system/storyHelpers';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor } from 'storybook/test';

import { TraktMove } from './TraktMove';

const meta = {
  title: 'Home/Trakt Move',
  component: TraktMove,
  parameters: { layout: 'fullscreen' },
  decorators: [
    Story => (
      <NavigationStage>
        <Story />
      </NavigationStage>
    ),
  ],
  args: {
    sessionId: 'storybook-session',
    authorizationId: 'authorization',
    username: 'alice',
    onMoved: fn(),
    onDeclined: fn(),
    onEnded: fn(),
  },
} satisfies Meta<typeof TraktMove>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Starts on Cancel, so a stray press moves nothing. */
export const Default: Story = {
  play: async () => {
    await waitFor(() =>
      expect(document.querySelector('[data-focused]')).toHaveTextContent('Cancel')
    );
    await expect(screen.getByText(/@alice/)).toBeInTheDocument();
  },
};
