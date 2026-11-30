import { canMirror } from '@shared/navigation/dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Button } from '../button/Button';
import { Text } from '../text/Text';

describe('Action on the web', () => {
  it('stays the form submitter while loading, and submits nothing', () => {
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    const { rerender } = render(
      <form onSubmit={event => onSubmit(event.nativeEvent)}>
        <input aria-label="Name" />
        <Button type="submit" loading>
          Save
        </Button>
      </form>
    );
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'submit');
    fireEvent.click(button);
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(
      <form onSubmit={event => onSubmit(event.nativeEvent)}>
        <input aria-label="Name" />
        <Button type="submit">Save</Button>
      </form>
    );
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('presses a tab once on Space or Enter, outside a navigation layer', () => {
    const onPress = vi.fn();
    render(
      <div role="tablist">
        <Button role="tab" tabIndex={-1} onPress={onPress}>
          Seasons
        </Button>
      </div>
    );
    const tab = screen.getByRole('tab', { name: 'Seasons' });
    expect(tab.tagName).toBe('DIV');

    const space = fireEvent.keyDown(tab, { key: ' ' });
    expect(space).toBe(false); // no page scroll
    fireEvent.keyUp(tab, { key: ' ' });
    expect(onPress).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(tab, { key: 'Enter' });
    fireEvent.keyUp(tab, { key: 'Enter' });
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it('mirrors DOM focus onto a tab out of the Tab order, as onto a <button>', () => {
    render(
      <Button role="tab" tabIndex={-1}>
        Extras
      </Button>
    );
    expect(canMirror(screen.getByRole('tab', { name: 'Extras' }))).toBe(true);
  });
});

describe('Text on the web', () => {
  it('keeps emphasis inline and gives one clamped line a block', () => {
    render(
      <>
        <Text as="strong">Bold</Text>
        <Text as="span" maxLines={1}>
          A long title
        </Text>
      </>
    );
    expect(getComputedStyle(screen.getByText('Bold')).display).toBe('inline');
    expect(getComputedStyle(screen.getByText('A long title')).display).toBe('block');
  });
});
