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

  it('keeps cancelling clicks while loading after a role change replaces its element', () => {
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    const form = (role: 'tab' | 'button') => (
      <form onSubmit={event => onSubmit(event.nativeEvent)}>
        <Button type="submit" role={role} loading>
          Save
        </Button>
      </form>
    );
    const { rerender } = render(form('tab'));
    expect(screen.getByRole('tab', { name: 'Save' }).tagName).toBe('DIV');
    rerender(form('button'));
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'submit');
    fireEvent.click(button);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows a text-only spinner over its hidden label, so it keeps its size', () => {
    render(<Button loading>Save</Button>);
    const label = screen.getByText('Save');
    expect(getComputedStyle(label).opacity).toBe('0');
    const spinner = screen.getByRole('button', { name: 'Save' }).querySelector('[aria-hidden]');
    expect(spinner).not.toBeNull();
    expect(getComputedStyle(spinner!).position).toBe('absolute');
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

  it('cancels a Space press when focus leaves before the release', () => {
    const onPress = vi.fn();
    render(
      <Button role="tab" tabIndex={-1} onPress={onPress}>
        Seasons
      </Button>
    );
    const tab = screen.getByRole('tab', { name: 'Seasons' });
    fireEvent.keyDown(tab, { key: ' ' });
    fireEvent.blur(tab);
    fireEvent.focus(tab);
    fireEvent.keyUp(tab, { key: ' ' });
    expect(onPress).not.toHaveBeenCalled();

    // The next uninterrupted press still counts, once
    fireEvent.keyDown(tab, { key: ' ' });
    fireEvent.keyUp(tab, { key: ' ' });
    expect(onPress).toHaveBeenCalledTimes(1);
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
