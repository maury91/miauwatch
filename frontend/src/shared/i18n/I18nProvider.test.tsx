import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, useT } from './index';

function Label() {
  return <p>{useT()('details.watchNow')}</p>;
}

describe('I18nProvider', () => {
  afterEach(() => vi.restoreAllMocks());

  it('renders in a browser that returns a new language list on every read, and follows a change', () => {
    let languages = ['en-GB', 'en'];
    vi.spyOn(navigator, 'languages', 'get').mockImplementation(() => [...languages]);
    render(
      <I18nProvider>
        <Label />
      </I18nProvider>
    );
    expect(screen.getByText('Watch now')).toBeVisible();

    languages = ['it-IT', 'it'];
    act(() => void window.dispatchEvent(new Event('languagechange')));
    expect(document.documentElement.lang).toBe('it');
    expect(screen.queryByText('Watch now')).toBeNull();
  });
});
