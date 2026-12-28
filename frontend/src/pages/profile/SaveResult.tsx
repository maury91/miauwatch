import { Message } from '@shared/design-system';
import { useT } from '@shared/i18n';

import * as styles from './myProfilePage.css';
import type { SavesState } from './useChoices';

/** What became of the last change in a section: a notice, or how its save went. */
export function SaveResult({ notice, saves }: { notice?: string; saves: SavesState }) {
  const t = useT();
  const failed = !notice && saves === 'failed';
  return (
    <div className={styles.result}>
      <Message
        tone={failed ? 'danger' : 'success'}
        toneLabel={failed ? t('common.error') : undefined}
        live={failed ? 'assertive' : 'polite'}
      >
        {notice ??
          t(
            failed
              ? 'preferences.saveFailed'
              : saves === 'saving'
                ? 'preferences.saving'
                : 'preferences.saved'
          )}
      </Message>
    </div>
  );
}
