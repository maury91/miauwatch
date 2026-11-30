import type { ReactNode } from 'react';

import { ProgressSpinner } from '../progress/Progress';
import * as styles from './action.css';

export type { ActionStateProps } from './actionTypes';

/** The icon slot, holding the spinner while loading. Icons are decorative. */
export function ActionIcon({ icon, loading }: { icon?: ReactNode; loading: boolean }) {
  if (!loading && !icon) return null;
  return (
    <span className={styles.iconSlot} aria-hidden="true">
      {loading ? <ProgressSpinner decorative size="inherit" /> : icon}
    </span>
  );
}
