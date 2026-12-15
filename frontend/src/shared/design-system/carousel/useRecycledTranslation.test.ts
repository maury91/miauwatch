import { renderHook } from '@testing-library/react';
import { Animated } from 'react-native';
import { expect, it, vi } from 'vitest';

import { useRecycledTranslation } from './useRecycledTranslation';

it('animates within a row and resets an in-flight slide when its slot changes owner', () => {
  const timing = vi.spyOn(Animated, 'timing');
  try {
    const { result, rerender } = renderHook(
      ({ column, row }) => useRecycledTranslation(-column * 100, 250, row),
      { initialProps: { column: 0, row: 0 } }
    );
    const value = result.current;
    const reset = vi.spyOn(value, 'setValue');
    expect(timing).not.toHaveBeenCalled();
    rerender({ column: 0, row: 6 });
    expect(reset).not.toHaveBeenCalled();
    rerender({ column: 1, row: 6 });
    expect(timing).toHaveBeenCalledTimes(1);

    // Even an identical target must interrupt the previous owner's unfinished slide.
    rerender({ column: 1, row: 0 });
    expect(result.current).toBe(value);
    expect(reset).toHaveBeenCalledWith(-100);
    rerender({ column: 3, row: 6 });
    expect(reset).toHaveBeenLastCalledWith(-300);
    expect(timing).toHaveBeenCalledTimes(1);
  } finally {
    timing.mockRestore();
  }
});
