import {
  useChangeEmailMutation,
  useChangePasswordMutation,
  useSignOutDevicesMutation,
} from '@features/profiles/api/profiles.api';
import {
  ConfirmDialog,
  DialogForm,
  FormActions,
  RequestError,
} from '@pages/settings/profiles/dialogParts';
import { isEmail } from '@pages/settings/profiles/managedProfile';
import { useRequest } from '@pages/settings/profiles/useRequest';
import { Dialog, PasswordField, TextField } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useState } from 'react';

const NAV = {
  email: 'my-profile-new-email',
  currentPassword: 'my-profile-current-password',
  newPassword: 'my-profile-new-password',
} as const;
const MIN_PASSWORD_LENGTH = 8;

interface AccountDialogProps {
  session: string;
  /** Finished, with what to announce. */
  onDone: (notice: string) => void;
  onClose: () => void;
}

export function EmailDialog({
  email,
  session,
  onDone,
  onClose,
}: AccountDialogProps & { email: string }) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [changeEmail] = useChangeEmailMutation();
  const [next, setNext] = useState('');
  const [password, setPassword] = useState('');
  const valid = isEmail(next) && next.trim() !== email && Boolean(password);
  const close = () => {
    if (!busy) onClose();
  };
  const submit = () => {
    if (!valid) return;
    void run(async () => {
      await changeEmail({ session, currentPassword: password, email: next.trim() }).unwrap();
      onDone(t('myProfile.emailChanged'));
    });
  };
  return (
    <Dialog
      open
      title={t('myProfile.emailTitle')}
      description={email}
      size="sm"
      initialNavId={NAV.email}
      onDismiss={close}
      actions={
        <FormActions label={t('common.save')} busy={busy} disabled={!valid} onCancel={close} />
      }
    >
      <DialogForm onSubmit={submit}>
        <TextField
          navId={NAV.email}
          type="email"
          label={t('myProfile.newEmail')}
          value={next}
          autoComplete="email"
          onChange={event => setNext(event.target.value)}
        />
        <CurrentPassword value={password} onChange={setPassword} />
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

export function PasswordDialog({ session, onDone, onClose }: AccountDialogProps) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [changePassword] = useChangePasswordMutation();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const valid = Boolean(current) && next.length >= MIN_PASSWORD_LENGTH;
  const close = () => {
    if (!busy) onClose();
  };
  const submit = () => {
    if (!valid) return;
    void run(async () => {
      await changePassword({ session, currentPassword: current, newPassword: next }).unwrap();
      onDone(t('myProfile.passwordChanged'));
    });
  };
  return (
    <Dialog
      open
      title={t('myProfile.passwordTitle')}
      description={t('myProfile.passwordDescription')}
      size="sm"
      initialNavId={NAV.currentPassword}
      onDismiss={close}
      actions={
        <FormActions label={t('common.save')} busy={busy} disabled={!valid} onCancel={close} />
      }
    >
      <DialogForm onSubmit={submit}>
        <CurrentPassword value={current} onChange={setCurrent} />
        <PasswordField
          navId={NAV.newPassword}
          label={t('myProfile.newPassword')}
          showLabel={t('profiles.showPassword')}
          hideLabel={t('profiles.hidePassword')}
          description={t('auth.passwordTooShort', { count: MIN_PASSWORD_LENGTH })}
          value={next}
          autoComplete="new-password"
          onChange={event => setNext(event.target.value)}
        />
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

function CurrentPassword({
  value,
  onChange,
}: {
  value: string;
  onChange: (password: string) => void;
}) {
  const t = useT();
  return (
    <PasswordField
      navId={NAV.currentPassword}
      label={t('myProfile.currentPassword')}
      showLabel={t('profiles.showPassword')}
      hideLabel={t('profiles.hidePassword')}
      value={value}
      autoComplete="current-password"
      onChange={event => onChange(event.target.value)}
    />
  );
}

/** Sign out one device, or with no `device` all the others. */
export function SignOutDialog({
  device,
  session,
  onDone,
  onClose,
}: AccountDialogProps & { device?: { id: string; name: string } }) {
  const t = useT();
  const [signOut] = useSignOutDevicesMutation();
  return (
    <ConfirmDialog
      title={
        device
          ? t('myProfile.signOutTitle', { device: device.name })
          : t('myProfile.signOutOthersTitle')
      }
      description={t(
        device ? 'myProfile.signOutDescription' : 'myProfile.signOutOthersDescription'
      )}
      label={t('myProfile.signOut')}
      onCancel={onClose}
      request={async () => {
        await signOut({ session, id: device?.id }).unwrap();
        onDone(
          device
            ? t('myProfile.signedOut', { device: device.name })
            : t('myProfile.othersSignedOut')
        );
      }}
    />
  );
}
