import { useRequestStorageMutation } from '@features/library/api/library.api';
import { largerSizes, sizeItems } from '@features/library/lib/quota';
import type { OpenStorageRequest } from '@miauwatch/backend';
import { DialogForm, FormActions, RequestError } from '@pages/settings/profiles/dialogParts';
import { useRequest } from '@pages/settings/profiles/useRequest';
import { Dialog, Select, TextField } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useState } from 'react';

const SIZE_NAV = 'ask-storage-size';

/** Asks the administrators for more space, or changes what was asked. */
export function AskStorageDialog({
  session,
  quotaBytes,
  request,
  onDone,
  onClose,
}: {
  session: string;
  quotaBytes: number;
  request: OpenStorageRequest | null;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [ask] = useRequestStorageMutation();
  // The request may be older than a raise that already covers it
  const asked = request && request.requestedBytes > quotaBytes ? request.requestedBytes : null;
  const items = sizeItems(asked, largerSizes(quotaBytes));
  const [chosen, setSize] = useState<string | null>(null);
  // The limit may change while this is open: what it covers by then can't be asked for
  const size =
    items.find(({ value }) => value === chosen)?.value ?? (asked ? String(asked) : items[0]!.value);
  const [message, setMessage] = useState(request?.message ?? '');
  const close = () => {
    if (!busy) onClose();
  };
  const submit = () =>
    void run(async () => {
      await ask({
        session,
        requestedBytes: Number(size),
        message: message.trim() || null,
      }).unwrap();
      onDone(t('library.askSent'));
    });
  return (
    <Dialog
      open
      title={t('library.askTitle')}
      description={t('library.askDescription')}
      size="sm"
      initialNavId={SIZE_NAV}
      onDismiss={close}
      actions={
        <FormActions label={t('library.askSend')} busy={busy} disabled={false} onCancel={close} />
      }
    >
      <DialogForm onSubmit={submit}>
        <Select
          navId={SIZE_NAV}
          label={t('library.askSize')}
          value={size}
          items={items}
          onChange={setSize}
        />
        <TextField
          navId="ask-storage-message"
          label={t('library.askMessage')}
          indicator={t('manageProfiles.optional')}
          value={message}
          maxLength={200}
          autoComplete="off"
          onChange={event => setMessage(event.target.value)}
        />
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}
