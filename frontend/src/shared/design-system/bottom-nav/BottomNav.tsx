import type { ReactNode } from 'react';

import * as styles from './bottomNav.css';

interface Destination {
  label: string;
  icon: ReactNode;
  current: boolean;
  onSelect: () => void;
  badge?: { text: string; label: string };
}

export function BottomNav({ label, items }: { label: string; items: readonly Destination[] }) {
  return (
    // Outside the page's navigation: Tab moves between its buttons natively
    <nav className={styles.footer} aria-label={label} data-native-tab>
      {items.map(item => (
        <button
          type="button"
          className={styles.tab}
          key={item.label}
          aria-current={item.current ? 'page' : undefined}
          onClick={item.onSelect}
        >
          <span className={styles.icon}>
            {item.icon}
            {item.badge && (
              <span className={styles.badge} aria-label={item.badge.label}>
                {item.badge.text}
              </span>
            )}
          </span>
          {item.label}
        </button>
      ))}
    </nav>
  );
}
