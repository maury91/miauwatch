import { Button, Dialog, Message, Stack } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { type FormEvent, type ReactNode } from 'react';

import { useRequest } from './useRequest';

const FORM_ID = 'manage-profile-form';

export function RequestError({ children }: { children: string }) {
  const t = useT();
  return children ? (
    <Message tone="danger" toneLabel={t('common.error')} live="assertive">
      {children}
    </Message>
  ) : null;
}

/** The fields of a dialog whose submit Button sits in its actions. */
export function DialogForm({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      id={FORM_ID}
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Stack gap="lg">{children}</Stack>
    </form>
  );
}

export function FormActions({
  label,
  busy,
  disabled,
  onCancel,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  onCancel: () => void;
}) {
  const t = useT();
  return (
    <>
      <Button
        navId="manage-profile-submit"
        type="submit"
        form={FORM_ID}
        loading={busy}
        disabled={disabled}
      >
        {label}
      </Button>
      <Button navId="manage-profile-cancel" disabled={busy} onClick={onCancel}>
        {t('common.cancel')}
      </Button>
    </>
  );
}

/** A yes-or-no question; Cancel comes first, so a stray press changes nothing. */
export function ConfirmDialog({
  title,
  description,
  label,
  request,
  onCancel,
  children,
}: {
  title: string;
  description: string;
  label: string;
  request: () => Promise<void>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const cancel = () => {
    if (!busy) onCancel();
  };
  return (
    <Dialog
      open
      title={title}
      description={description}
      size="sm"
      onDismiss={cancel}
      actions={
        <>
          <Button navId="manage-profile-cancel" disabled={busy} onClick={cancel}>
            {t('common.cancel')}
          </Button>
          <Button navId="manage-profile-confirm" loading={busy} onClick={() => void run(request)}>
            {label}
          </Button>
        </>
      }
    >
      {(children || error) && (
        <Stack gap="md">
          {children}
          <RequestError>{error}</RequestError>
        </Stack>
      )}
    </Dialog>
  );
}
