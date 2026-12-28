import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useRequest } from './useRequest';

it('starts one request at a time, even when asked twice before a render', async () => {
  let finish = () => {};
  const request = vi.fn(() => new Promise<void>(resolve => (finish = resolve)));
  const { result } = renderHook(() => useRequest());

  act(() => {
    void result.current.run(request);
    void result.current.run(request);
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.current.busy).toBe(true);

  await act(async () => finish());
  expect(result.current.busy).toBe(false);
  act(() => void result.current.run(request));
  expect(request).toHaveBeenCalledTimes(2);
});
