import { configureStore } from '@reduxjs/toolkit';
import { authSlice } from '@store/slices/auth';
import { searchSlice } from '@store/slices/search';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SearchPage from './SearchPage';

vi.mock('@app/router', () => ({ navigate: vi.fn() }));
vi.mock('@shared/config/constants', async importOriginal => ({
  ...(await importOriginal<typeof import('@shared/config/constants')>()),
  IS_TV: true,
}));

beforeEach(() => {
  // jsdom lays nothing out; the navigation layer only focuses elements on screen
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(
    () => [{}] as unknown as DOMRectList
  );
  // jsdom has no scrolling
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SearchPage on TV', () => {
  it('keeps the Back-only rail compact while it holds focus', () => {
    const store = configureStore({
      reducer: { auth: authSlice.reducer, search: searchSlice.reducer },
    });
    render(
      <Provider store={store}>
        <SearchPage onDismiss={vi.fn()} />
      </Provider>
    );

    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowLeft' });
    });
    expect(screen.getByRole('button', { name: 'Back to Home' })).toHaveFocus();
    expect(screen.getByRole('navigation', { name: 'Search' })).not.toHaveAttribute('data-expanded');
  });
});
