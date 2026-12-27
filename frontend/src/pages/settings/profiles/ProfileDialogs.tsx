import {
  useBlockProfileMutation,
  useCreateAccountMutation,
  useDeleteProfileMutation,
  useEraseProfileMutation,
  useGetDeletionPreviewQuery,
  useRestoreProfileMutation,
  useSignOutProfileMutation,
  useUnblockProfileMutation,
  useUpdateManagedProfileMutation,
} from '@features/profiles/api/managed-profiles.api';
import type { ManagedProfileListItem, UserRole } from '@miauwatch/backend';
import {
  Button,
  Dialog,
  Message,
  PasswordField,
  ProgressSpinner,
  Stack,
  Switch,
  Text,
  TextField,
} from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatRelativeTime } from '@shared/lib/relative-time';
import { type FormEvent, type ReactNode, useState } from 'react';

import { formatDay, profileErrorMessage, profileName, profileState } from './managedProfile';

const NAV = {
  name: 'manage-profile-name',
  email: 'manage-profile-email',
  confirmEmail: 'manage-profile-confirm-email',
} as const;
const FORM_ID = 'manage-profile-form';
const MIN_PASSWORD_LENGTH = 8;

/** What a profile's dialog shows: its details, or one action being filled in or confirmed. */
export type ProfileView = 'block' | 'delete' | 'details' | 'edit' | 'erase' | 'signOut';

interface ProfileDialogProps {
  profile: ManagedProfileListItem;
  onView: (view: ProfileView) => void;
  /** Finished, with what to announce. */
  onDone: (notice: string) => void;
  onClose: () => void;
}

/** One request at a time, with its failure as a message. */
function useRequest() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (request: () => Promise<void>) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await request();
    } catch (requestError) {
      setError(profileErrorMessage(requestError));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function RequestError({ children }: { children: string }) {
  const t = useT();
  return children ? (
    <Message tone="danger" toneLabel={t('common.error')} live="assertive">
      {children}
    </Message>
  ) : null;
}

export function ProfileDialog({
  view,
  own,
  ...props
}: ProfileDialogProps & { view: ProfileView; own: boolean }) {
  switch (view) {
    case 'details':
      return <DetailsDialog {...props} own={own} />;
    case 'edit':
      return <EditDialog {...props} own={own} />;
    case 'block':
      return <BlockDialog {...props} />;
    case 'signOut':
      return <SignOutDialog {...props} />;
    case 'delete':
      return <DeleteDialog {...props} />;
    case 'erase':
      return <EraseDialog {...props} />;
  }
}

function DetailsDialog({
  profile,
  own,
  onView,
  onDone,
  onClose,
}: ProfileDialogProps & { own: boolean }) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [unblock] = useUnblockProfileMutation();
  const [restore] = useRestoreProfileMutation();
  const name = profileName(profile);
  const state = profileState(profile);

  const action = (label: string, onClick: () => void, loading = false) => (
    <Button
      navId={`manage-profile:${label}`}
      fullWidth
      loading={loading}
      // Finishing closes the open dialog: it must still be this one
      disabled={busy && !loading}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  const edit = action(t('manageProfiles.edit'), () => onView('edit'));
  const remove = action(t('manageProfiles.delete'), () => onView('delete'));

  let actions: ReactNode = null;
  let notice: string | null = null;
  if (own) {
    actions = edit;
    notice = t('manageProfiles.ownNotice');
  } else if (state.kind === 'active') {
    actions = (
      <>
        {edit}
        {action(t('manageProfiles.signOut'), () => onView('signOut'))}
        {action(t('manageProfiles.block'), () => onView('block'))}
        {remove}
      </>
    );
  } else if (state.kind === 'blocked') {
    notice = t('manageProfiles.blockedNotice');
    actions = (
      <>
        {action(
          t('manageProfiles.unblock'),
          () =>
            void run(async () => {
              await unblock(profile.id).unwrap();
              onDone(t('manageProfiles.unblockedDone', { name }));
            }),
          busy
        )}
        {edit}
        {remove}
      </>
    );
  } else if (state.kind === 'recoverable') {
    notice = t('manageProfiles.pendingNotice', { date: formatDay(state.until) });
    actions = (
      <>
        {action(
          t('manageProfiles.restore'),
          () =>
            void run(async () => {
              await restore(profile.id).unwrap();
              onDone(t('manageProfiles.restoredDone', { name }));
            }),
          busy
        )}
        {action(t('manageProfiles.erase'), () => onView('erase'))}
      </>
    );
  } else {
    notice = t('manageProfiles.erasingNotice');
  }

  return (
    <Dialog
      open
      title={name}
      description={profile.email}
      size="sm"
      actionsLayout="column"
      onDismiss={busy ? undefined : onClose}
      actions={
        <>
          {actions}
          {action(t('common.close'), onClose)}
        </>
      }
    >
      <Stack gap="md">
        <div>
          <Text tone="secondary">
            {profile.lastActiveAt
              ? t('manageProfiles.lastActive', { when: formatRelativeTime(profile.lastActiveAt) })
              : t('manageProfiles.neverActive')}
          </Text>
          <Text tone="secondary">
            {t('manageProfiles.since', { date: formatDay(profile.createdAt) })}
          </Text>
        </div>
        {notice && <Message>{notice}</Message>}
        <RequestError>{error}</RequestError>
      </Stack>
    </Dialog>
  );
}

/** The fields of a dialog whose submit Button sits in its actions. */
function DialogForm({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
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

function FormActions({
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

function EditDialog({ profile, own, onView, onDone }: ProfileDialogProps & { own: boolean }) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [update] = useUpdateManagedProfileMutation();
  const [name, setName] = useState(profile.displayName ?? '');
  const [email, setEmail] = useState(profile.email);
  const [administrator, setAdministrator] = useState(profile.role === 'admin');
  const back = () => {
    if (!busy) onView('details');
  };

  const changes = {
    ...(name.trim() && name.trim() !== profile.displayName ? { displayName: name.trim() } : {}),
    ...(email.trim() !== profile.email ? { email: email.trim() } : {}),
    ...(administrator !== (profile.role === 'admin')
      ? { role: (administrator ? 'admin' : 'user') as UserRole }
      : {}),
  };
  const valid = Object.keys(changes).length > 0 && isEmail(email);
  const save = () => {
    if (!valid) return;
    void run(async () => {
      await update({ id: profile.id, changes }).unwrap();
      onDone(t('manageProfiles.saved'));
    });
  };

  return (
    <Dialog
      open
      title={t('manageProfiles.editTitle', { name: profileName(profile) })}
      size="sm"
      initialNavId={NAV.name}
      onDismiss={back}
      actions={
        <FormActions label={t('common.save')} busy={busy} disabled={!valid} onCancel={back} />
      }
    >
      <DialogForm onSubmit={save}>
        <TextField
          navId={NAV.name}
          label={t('profiles.name')}
          value={name}
          maxLength={40}
          autoComplete="off"
          onChange={event => setName(event.target.value)}
        />
        <TextField
          navId={NAV.email}
          type="email"
          label={t('profiles.email')}
          value={email}
          autoComplete="off"
          onChange={event => setEmail(event.target.value)}
        />
        {!own && (
          <Switch
            navId="manage-profile-role"
            label={t('manageProfiles.administrator')}
            description={t('manageProfiles.administratorHint')}
            checked={administrator}
            onCheckedChange={setAdministrator}
          />
        )}
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

/** A yes-or-no question; Cancel comes first, so a stray press changes nothing. */
function ConfirmDialog({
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

function BlockDialog({ profile, onView, onDone }: ProfileDialogProps) {
  const t = useT();
  const [block] = useBlockProfileMutation();
  const name = profileName(profile);
  return (
    <ConfirmDialog
      title={t('manageProfiles.blockTitle', { name })}
      description={t('manageProfiles.blockDescription')}
      label={t('manageProfiles.block')}
      onCancel={() => onView('details')}
      request={async () => {
        await block(profile.id).unwrap();
        onDone(t('manageProfiles.blockedDone', { name }));
      }}
    />
  );
}

function SignOutDialog({ profile, onView, onDone }: ProfileDialogProps) {
  const t = useT();
  const [signOut] = useSignOutProfileMutation();
  const name = profileName(profile);
  return (
    <ConfirmDialog
      title={t('manageProfiles.signOutTitle', { name })}
      description={t('manageProfiles.signOutDescription')}
      label={t('manageProfiles.signOut')}
      onCancel={() => onView('details')}
      request={async () => {
        await signOut(profile.id).unwrap();
        onDone(t('manageProfiles.signedOut', { name }));
      }}
    />
  );
}

function DeleteDialog({ profile, onView, onDone }: ProfileDialogProps) {
  const t = useT();
  const [remove] = useDeleteProfileMutation();
  const {
    data: preview,
    error,
    isLoading,
    isFetching,
    refetch,
  } = useGetDeletionPreviewQuery(profile.id);
  const name = profileName(profile);
  return (
    <ConfirmDialog
      title={t('manageProfiles.deleteTitle', { name })}
      description={t('manageProfiles.deleteDescription')}
      label={t('manageProfiles.delete')}
      onCancel={() => onView('details')}
      request={async () => {
        await remove(profile.id).unwrap();
        onDone(t('manageProfiles.deletedDone', { name }));
      }}
    >
      {isLoading && <ProgressSpinner label={t('common.loading')} />}
      {!isLoading && error && (
        <Message
          tone="danger"
          toneLabel={t('common.error')}
          live="polite"
          actions={
            <Button
              navId="manage-profile-retry-preview"
              loading={isFetching}
              onClick={() => void refetch()}
            >
              {t('common.tryAgain')}
            </Button>
          }
        >
          {t('manageProfiles.previewFailed')}
        </Message>
      )}
      {preview && !error && (
        <Stack as="ul" gap="2xs">
          <li>{t('manageProfiles.preview.devices', { count: preview.devices })}</li>
          <li>{t('manageProfiles.preview.watchlist', { count: preview.watchlist })}</li>
          <li>{t('manageProfiles.preview.progress', { count: preview.progress })}</li>
          <li>{t('manageProfiles.preview.ratings', { count: preview.ratings })}</li>
          {preview.traktConnected && <li>{t('manageProfiles.preview.trakt')}</li>}
        </Stack>
      )}
    </ConfirmDialog>
  );
}

function EraseDialog({ profile, onView, onDone }: ProfileDialogProps) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [erase] = useEraseProfileMutation();
  const [email, setEmail] = useState('');
  const name = profileName(profile);
  const matches = email.trim().toLowerCase() === profile.email.toLowerCase();
  const back = () => {
    if (!busy) onView('details');
  };
  const submit = () => {
    if (!matches) return;
    void run(async () => {
      const { state } = await erase({ id: profile.id, email: email.trim() }).unwrap();
      onDone(
        t(state === 'deleted' ? 'manageProfiles.erasedDone' : 'manageProfiles.eraseWaiting', {
          name,
        })
      );
    });
  };
  return (
    <Dialog
      open
      title={t('manageProfiles.eraseTitle', { name })}
      description={t('manageProfiles.eraseDescription', { email: profile.email })}
      size="sm"
      initialNavId={NAV.confirmEmail}
      onDismiss={back}
      actions={
        <FormActions
          label={t('manageProfiles.erase')}
          busy={busy}
          disabled={!matches}
          onCancel={back}
        />
      }
    >
      <DialogForm onSubmit={submit}>
        <TextField
          navId={NAV.confirmEmail}
          type="email"
          label={t('manageProfiles.eraseEmail')}
          value={email}
          autoComplete="off"
          onChange={event => setEmail(event.target.value)}
        />
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

/** An account for someone else; this device stays signed in as it is. */
export function CreateAccountDialog({
  onDone,
  onClose,
}: Pick<ProfileDialogProps, 'onClose' | 'onDone'>) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [create] = useCreateAccountMutation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const tooShort = password.length < MIN_PASSWORD_LENGTH;
  const valid = Boolean(name.trim()) && isEmail(email) && !tooShort;
  const close = () => {
    if (!busy) onClose();
  };
  const submit = () => {
    if (!valid) return;
    void run(async () => {
      await create({ displayName: name.trim(), email: email.trim(), password }).unwrap();
      onDone(t('manageProfiles.created', { name: name.trim() }));
    });
  };
  return (
    <Dialog
      open
      title={t('manageProfiles.create')}
      description={t('manageProfiles.createDescription')}
      size="sm"
      initialNavId={NAV.name}
      onDismiss={close}
      actions={
        <FormActions
          label={t('manageProfiles.create')}
          busy={busy}
          disabled={!valid}
          onCancel={close}
        />
      }
    >
      <DialogForm onSubmit={submit}>
        <TextField
          navId={NAV.name}
          label={t('profiles.name')}
          value={name}
          maxLength={40}
          autoComplete="off"
          onChange={event => setName(event.target.value)}
        />
        <TextField
          navId={NAV.email}
          type="email"
          label={t('profiles.email')}
          value={email}
          autoComplete="off"
          onChange={event => setEmail(event.target.value)}
        />
        <PasswordField
          navId="manage-profile-password"
          label={t('profiles.password')}
          showLabel={t('profiles.showPassword')}
          hideLabel={t('profiles.hidePassword')}
          description={t('auth.passwordTooShort', { count: MIN_PASSWORD_LENGTH })}
          value={password}
          autoComplete="new-password"
          onChange={event => setPassword(event.target.value)}
        />
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
