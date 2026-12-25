import type { SubtitleCandidateDto } from '@miauwatch/backend';
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useSubtitleLanguage } from './useSubtitleLanguage';

it('searches for a language that only has an AI track, rather than turning that on', () => {
  const handlers = { select: vi.fn(), cancelSearch: vi.fn(), search: vi.fn() };
  const { result } = renderHook(() =>
    useSubtitleLanguage({
      candidates: [{ id: 'ai', language: 'it', provider: 'ai' } as SubtitleCandidateDto],
      selectedId: null,
      ...handlers,
    })
  );
  result.current('it');
  expect(handlers.select).not.toHaveBeenCalled();
  expect(handlers.search).toHaveBeenCalledWith('it', { autoSelect: true });
});
