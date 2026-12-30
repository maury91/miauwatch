import { quotaFromValue, quotaItems, quotaValue } from '@features/library/lib/quota';
import { Select, Switch } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import { useState } from 'react';

/** What a profile may keep on the server: whether it can save titles, and how much they take. */
export function StorageLimitFields({
  quotaBytes,
  canDownload,
  usedBytes = 0,
  onQuota,
  onCanDownload,
}: {
  quotaBytes: number | null;
  canDownload: boolean;
  /** What it uses already, to say when the limit is below it. */
  usedBytes?: number;
  onQuota: (bytes: number | null) => void;
  onCanDownload: (allowed: boolean) => void;
}) {
  const t = useT();
  // The size it had stays among the choices after another is picked
  const [initial] = useState(quotaBytes);
  return (
    <>
      <Switch
        navId="storage-can-download"
        label={t('manageProfiles.downloads')}
        description={t('manageProfiles.downloadsHint')}
        checked={canDownload}
        onCheckedChange={onCanDownload}
      />
      <Select
        navId="storage-quota"
        label={t('manageProfiles.quota')}
        description={
          quotaBytes !== null && quotaBytes < usedBytes
            ? t('manageProfiles.quotaBelowUse', { used: formatBytes(usedBytes) })
            : t('manageProfiles.quotaHint')
        }
        value={quotaValue(quotaBytes)}
        items={quotaItems(t, initial)}
        onChange={value => onQuota(quotaFromValue(value))}
      />
    </>
  );
}
