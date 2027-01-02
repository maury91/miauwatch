import { useReorderStoragePoolsMutation } from '@features/profiles/api/managed-profiles.api';
import type { StoragePoolsResponse, StoragePoolView } from '@miauwatch/backend';
import {
  ActionGroup,
  Badge,
  Button,
  IconButton,
  List,
  ListItem,
  Section,
  useWindowClass,
} from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import type { ReactNode } from 'react';

import { RequestError } from '../profiles/dialogParts';
import { poolUsage } from '../profiles/managedProfile';
import { useRequest } from '../profiles/useRequest';
import * as styles from './storagePools.css';

import DownIcon from '~icons/mdi/arrow-down';
import UpIcon from '~icons/mdi/arrow-up';
import DeleteIcon from '~icons/mdi/delete-outline';
import PlusIcon from '~icons/mdi/plus';

/** Who shares storage with whom, the highest pool first: a press changes one. */
export function StoragePools({
  storage: { pools, limitBytes },
  onCreate,
  onEdit,
  onDelete,
}: {
  storage: StoragePoolsResponse;
  onCreate: () => void;
  onEdit: (pool: StoragePoolView) => void;
  onDelete: (pool: StoragePoolView) => void;
}) {
  const t = useT();
  const { busy, error, run } = useRequest();
  // On a phone the badge would squeeze the pool out of its row: it goes under it instead
  const compact = useWindowClass() === 'compact';
  const [reorder] = useReorderStoragePoolsMutation();
  const move = (index: number, by: -1 | 1) => {
    const ids = pools.map(({ id }) => id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    void run(async () => void (await reorder(ids).unwrap()));
  };
  return (
    <Section
      title={t('storage.pools')}
      description={t('storage.poolsDescription')}
      actions={
        <ActionGroup>
          <Button navId="storage-pool-new" icon={<PlusIcon />} onClick={onCreate}>
            {t('storage.newPool')}
          </Button>
        </ActionGroup>
      }
    >
      <RequestError>{error}</RequestError>
      <div data-stack-metadata="">
        <List label={t('storage.pools')} divided>
          {pools.map((pool, index) => {
            const { id, name } = pool;
            const badge = pool.isDefault && <Badge>{t('storage.poolDefault')}</Badge>;
            return (
              <ListItem
                key={id}
                navId={`storage-pool:${id}`}
                title={name}
                metadata={(!compact && badge) || undefined}
                description={
                  <PoolDetails pool={pool} limitBytes={limitBytes}>
                    {compact && badge}
                  </PoolDetails>
                }
                onClick={() => onEdit(pool)}
                trailing={
                  pools.length > 1 ? (
                    <>
                      <IconButton
                        navId={`storage-pool-up:${id}`}
                        label={t('storage.poolUp', { name })}
                        icon={<UpIcon />}
                        disabled={busy || index === 0}
                        onClick={() => move(index, -1)}
                      />
                      <IconButton
                        navId={`storage-pool-down:${id}`}
                        label={t('storage.poolDown', { name })}
                        icon={<DownIcon />}
                        disabled={busy || index === pools.length - 1}
                        onClick={() => move(index, 1)}
                      />
                      <IconButton
                        navId={`storage-pool-delete:${id}`}
                        label={t('storage.poolDelete', { name })}
                        icon={<DeleteIcon />}
                        disabled={busy}
                        onClick={() => onDelete(pool)}
                      />
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </List>
      </div>
    </Section>
  );
}

/** How full it is, out of its maximum or else of the server's; the text says it too. */
function PoolDetails({
  pool,
  limitBytes,
  children,
}: {
  pool: StoragePoolView;
  limitBytes: number | null;
  children?: ReactNode;
}) {
  const t = useT();
  const { guaranteedBytes, maxBytes, people, usedBytes } = pool;
  const full = maxBytes ?? limitBytes;
  const share = (bytes: number) => Math.min(1, bytes / full!);
  return (
    <span className={styles.details}>
      {full !== null && full > 0 && (
        <span className={styles.bar} aria-hidden="true">
          <span
            className={styles.used}
            data-full={(maxBytes !== null && (usedBytes ?? 0) >= maxBytes) || undefined}
            style={{ transform: `scaleX(${share(usedBytes ?? 0)})` }}
          />
          {guaranteedBytes > 0 && guaranteedBytes < full && (
            <span
              className={styles.guaranteed}
              style={{ left: `${share(guaranteedBytes) * 100}%` }}
            />
          )}
        </span>
      )}
      <span>
        {[
          poolUsage(pool),
          ...(guaranteedBytes > 0
            ? [t('storage.poolGuaranteed', { size: formatBytes(guaranteedBytes) })]
            : []),
          t('storage.poolPeople', { count: people }),
        ].join(' · ')}
      </span>
      {children && <span>{children}</span>}
    </span>
  );
}
