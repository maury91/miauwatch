import { IS_TV } from '@shared/config/constants';
import { breakpoint } from '@shared/design-system/tokens';
import { useSyncExternalStore } from 'react';

// Include landscape phones without changing small laptop or TV layouts.
const query = `(width < ${breakpoint.medium}), (pointer: coarse) and (max-height: 32em) and (max-width: 60em)`;
const matches = () => !IS_TV && !!window.matchMedia?.(query).matches;
function subscribe(update: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener?.('change', update);
  return () => media?.removeEventListener?.('change', update);
}
export function useMobileLayout() {
  return useSyncExternalStore(subscribe, matches, () => false);
}
