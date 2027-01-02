import { Switch } from '@shared/design-system';
import { useT } from '@shared/i18n';

import { StoragePoolSelect } from './StoragePoolSelect';

/** Who a profile shares storage with, and whether its watchlist may download. */
export function StorageFields({
  poolId,
  canDownload,
  onPool,
  onCanDownload,
}: {
  /** Null is the pool new profiles join. */
  poolId: string | null;
  canDownload: boolean;
  onPool: (poolId: string) => void;
  onCanDownload: (allowed: boolean) => void;
}) {
  const t = useT();
  return (
    <>
      <Switch
        navId="storage-can-download"
        label={t('manageProfiles.downloads')}
        description={t('manageProfiles.downloadsHint')}
        checked={canDownload}
        onCheckedChange={onCanDownload}
      />
      <StoragePoolSelect navId="storage-pool" poolId={poolId} onChange={onPool} />
    </>
  );
}
