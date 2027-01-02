import { useGetStoragePoolsQuery } from '@features/profiles/api/managed-profiles.api';
import { Message, Select } from '@shared/design-system';
import { useT } from '@shared/i18n';

import { poolOf, poolUsage } from './managedProfile';

/** Which pool someone shares storage in; `null` is the one new profiles join. */
export function StoragePoolSelect({
  navId,
  poolId,
  onChange,
}: {
  navId: string;
  poolId: string | null;
  onChange: (poolId: string) => void;
}) {
  const t = useT();
  const { data, error } = useGetStoragePoolsQuery();
  const pool = poolOf({ storagePoolId: poolId }, data?.pools);
  if (!data)
    return error ? (
      <Message tone="danger" toneLabel={t('common.error')}>
        {t('storage.poolsFailed')}
      </Message>
    ) : null;
  return (
    <Select
      navId={navId}
      label={t('manageProfiles.pool')}
      description={pool && poolUsage(pool)}
      value={pool?.id ?? null}
      items={data.pools.map(({ id, name }) => ({ value: id, label: name }))}
      onChange={onChange}
    />
  );
}
