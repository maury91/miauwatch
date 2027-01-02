import { Text } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';

import * as styles from './sharedSpace.css';

/**
 * How full the space a profile shares is: its own part first, then everyone else's together.
 * Who they are, and what they have, stays theirs.
 */
export function SharedSpace({
  usedBytes,
  shared,
}: {
  /** The profile's own part. */
  usedBytes: number;
  shared: { usedBytes: number; maxBytes: number };
}) {
  const t = useT();
  const own = Math.min(usedBytes, shared.usedBytes);
  const others = shared.usedBytes - own;
  // Over its maximum, the bar is full
  const full = Math.max(shared.maxBytes, shared.usedBytes, 1);
  const part = (label: string, bytes: number, swatch: string) => (
    <li>
      <span className={`${styles.swatch} ${swatch}`} />
      <Text tone="secondary">{label}</Text>
      <span className={styles.size}>
        <Text>{formatBytes(bytes)}</Text>
      </span>
    </li>
  );
  return (
    <div>
      <div className={styles.header}>
        <Text variant="label">{t('library.sharedSpace')}</Text>
        <Text variant="label" tone="secondary">
          {t('library.usedOf', {
            used: formatBytes(shared.usedBytes),
            max: formatBytes(shared.maxBytes),
          })}
        </Text>
      </div>
      <div className={styles.track} aria-hidden="true">
        <span className={styles.own} style={{ width: `${(own / full) * 100}%` }} />
        <span className={styles.others} style={{ width: `${(others / full) * 100}%` }} />
      </div>
      <ul className={styles.parts} aria-label={t('library.sharedSpace')}>
        {part(t('library.you'), own, styles.own)}
        {part(t('library.others'), others, styles.others)}
      </ul>
    </div>
  );
}
