import { useRequestStorageMutation } from '@features/library/api/library.api';
import type { OpenStorageRequest } from '@miauwatch/backend';
import { DialogForm, FormActions, RequestError } from '@pages/settings/profiles/dialogParts';
import { useRequest } from '@pages/settings/profiles/useRequest';
import { Dialog, TextField } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useState } from 'react';

const MESSAGE_NAV = 'ask-storage-message';

/** Asks the administrators for more space, or changes what was said with it. */
export function AskStorageDialog({
  session,
  request,
  onDone,
  onClose,
}: {
  session: string;
  request: OpenStorageRequest | null;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [ask] = useRequestStorageMutation();
  const [message, setMessage] = useState(request?.message ?? '');
  const close = () => {
    if (!busy) onClose();
  };
  const submit = () =>
    void run(async () => {
      await ask({ session, message: message.trim() || null }).unwrap();
      onDone(t('library.askSent'));
    });
  return (
    <Dialog
      open
      title={t('library.askTitle')}
      description={t('library.askDescription')}
      size="sm"
      initialNavId={MESSAGE_NAV}
      onDismiss={close}
      actions={
        <FormActions label={t('library.askSend')} busy={busy} disabled={false} onCancel={close} />
      }
    >
      <DialogForm onSubmit={submit}>
        <TextField
          navId={MESSAGE_NAV}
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
