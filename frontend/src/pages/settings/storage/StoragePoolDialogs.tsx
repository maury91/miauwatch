import {
  useCreateStoragePoolMutation,
  useDeleteStoragePoolMutation,
  useUpdateStoragePoolMutation,
} from '@features/profiles/api/managed-profiles.api';
import type { StoragePoolsResponse, StoragePoolView } from '@miauwatch/backend';
import { Dialog, NumberField, Select, Switch, TextField } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import { useState } from 'react';

import { ConfirmDialog, DialogForm, FormActions, RequestError } from '../profiles/dialogParts';
import { useRequest } from '../profiles/useRequest';

const NAME_NAV = 'storage-pool-name';
const GIB = 1024 ** 3;
/** A maximum to start from when a pool gets its first. */
const NEW_MAXIMUM = 50 * GIB;

interface PoolDialogProps {
  storage: StoragePoolsResponse;
  /** Finished, with what to announce. */
  onDone: (notice: string) => void;
  onClose: () => void;
}

/** A new pool, or `pool` to change: its name, how much it may hold, and what it is guaranteed. */
export function StoragePoolDialog({
  storage: { pools, limitBytes },
  pool,
  onDone,
  onClose,
}: PoolDialogProps & { pool?: StoragePoolView }) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [create] = useCreateStoragePoolMutation();
  const [update] = useUpdateStoragePoolMutation();
  // As it was when the form opened: the list loads again meanwhile
  const [initial] = useState(pool);
  const [name, setName] = useState(pool?.name ?? '');
  const [limited, setLimited] = useState(pool?.maxBytes != null);
  const [maximum, setMaximum] = useState<number | null>(pool?.maxBytes ?? NEW_MAXIMUM);
  const [guaranteed, setGuaranteed] = useState(pool?.guaranteedBytes ?? 0);
  const [isDefault, setIsDefault] = useState(pool?.isDefault ?? false);

  const maxBytes = limited ? maximum : null;
  const overMaximum = maxBytes !== null && guaranteed > maxBytes;
  const details = { name: name.trim(), maxBytes, guaranteedBytes: guaranteed };
  const changes = {
    ...(details.name !== initial?.name ? { name: details.name } : {}),
    ...(maxBytes !== initial?.maxBytes ? { maxBytes } : {}),
    ...(guaranteed !== initial?.guaranteedBytes ? { guaranteedBytes: guaranteed } : {}),
    ...(isDefault && !initial?.isDefault ? { isDefault: true as const } : {}),
  };
  const valid =
    details.name !== '' &&
    !overMaximum &&
    (!limited || maximum !== null) &&
    Object.keys(changes).length > 0;
  // What the other pools leave to guarantee
  const left =
    limitBytes === null
      ? null
      : pools
          .filter(({ id }) => id !== pool?.id)
          .reduce((rest, other) => rest - other.guaranteedBytes, limitBytes);
  const close = () => {
    if (!busy) onClose();
  };
  const submit = () => {
    if (!valid) return;
    void run(async () => {
      if (initial) await update({ id: initial.id, changes }).unwrap();
      else await create({ ...details, ...(isDefault && { isDefault }) }).unwrap();
      onDone(t('storage.poolSaved', { name: details.name }));
    });
  };
  const steps = (field: string) => ({
    decrementLabel: t('config.decrease', { field }),
    incrementLabel: t('config.increase', { field }),
  });
  return (
    <Dialog
      open
      title={initial ? t('storage.editPool', { name: initial.name }) : t('storage.newPool')}
      size="sm"
      initialNavId={NAME_NAV}
      onDismiss={close}
      actions={
        <FormActions label={t('common.save')} busy={busy} disabled={!valid} onCancel={close} />
      }
    >
      <DialogForm onSubmit={submit}>
        <TextField
          navId={NAME_NAV}
          label={t('storage.poolName')}
          description={t('storage.poolNameHint')}
          value={name}
          maxLength={40}
          autoComplete="off"
          onChange={event => setName(event.target.value)}
        />
        <Switch
          navId="storage-pool-limited"
          label={t('storage.poolLimited')}
          description={t('storage.poolLimitedHint')}
          checked={limited}
          onCheckedChange={setLimited}
        />
        {limited && (
          <NumberField
            navId="storage-pool-maximum"
            label={t('storage.poolMaximum')}
            {...steps(t('storage.poolMaximum'))}
            min={1}
            value={maximum === null ? null : maximum / GIB}
            onChange={size => setMaximum(size === null ? null : size * GIB)}
          />
        )}
        <NumberField
          navId="storage-pool-guaranteed"
          label={t('storage.poolGuarantee')}
          {...steps(t('storage.poolGuarantee'))}
          description={
            left === null
              ? t('storage.poolGuaranteeHint')
              : `${t('storage.poolGuaranteeHint')} ${t('storage.poolGuaranteeLeft', {
                  size: formatBytes(Math.max(0, left)),
                })}`
          }
          error={overMaximum ? t('storage.poolError.overMaximum') : undefined}
          min={0}
          value={guaranteed / GIB}
          onChange={size => setGuaranteed((size ?? 0) * GIB)}
        />
        <Switch
          navId="storage-pool-default"
          label={t('storage.poolJoin')}
          description={initial?.isDefault ? t('storage.poolJoinHint') : undefined}
          checked={isDefault}
          disabled={initial?.isDefault}
          onCheckedChange={setIsDefault}
        />
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

/** Deleting a pool asks where its people go. */
export function DeletePoolDialog({
  storage: { pools },
  pool,
  onDone,
  onClose,
}: PoolDialogProps & { pool: StoragePoolView }) {
  const t = useT();
  const [remove] = useDeleteStoragePoolMutation();
  const others = pools.filter(({ id }) => id !== pool.id);
  const [chosen, setChosen] = useState<string | null>(null);
  // The one chosen may be deleted meanwhile
  const moveTo =
    others.find(({ id }) => id === chosen) ??
    others.find(({ isDefault }) => isDefault) ??
    others.at(-1);
  return (
    <ConfirmDialog
      title={t('storage.deletePoolTitle', { name: pool.name })}
      description={t('storage.deletePoolDescription')}
      label={t('storage.deletePool')}
      onCancel={onClose}
      request={async () => {
        if (!moveTo) return;
        await remove({ id: pool.id, moveTo: moveTo.id }).unwrap();
        onDone(t('storage.poolDeleted', { name: pool.name }));
      }}
    >
      <Select
        navId="storage-pool-move-to"
        label={t('storage.deletePoolTo')}
        value={moveTo?.id ?? null}
        items={others.map(({ id, name }) => ({ value: id, label: name }))}
        onChange={setChosen}
      />
    </ConfirmDialog>
  );
}
