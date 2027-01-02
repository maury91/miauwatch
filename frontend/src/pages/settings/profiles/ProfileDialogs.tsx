import {
  useAnswerStorageRequestMutation,
  useBlockProfileMutation,
  useCreateAccountMutation,
  useCreateResetLinkMutation,
  useDeleteProfileMutation,
  useEraseProfileMutation,
  useGetDeletionPreviewQuery,
  useGetStoragePoolsQuery,
  useRestoreProfileMutation,
  useSignOutProfileMutation,
  useUnblockProfileMutation,
  useUpdateManagedProfileMutation,
} from '@features/profiles/api/managed-profiles.api';
import type { ManagedProfileListItem, PasswordResetLink, UserRole } from '@miauwatch/backend';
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
import { formatBytes } from '@shared/lib/format-bytes';
import { formatRelativeTime } from '@shared/lib/relative-time';
import { type ReactNode, useState } from 'react';

import { AiSubtitlesField } from './AiSubtitlesField';
import { ConfirmDialog, DialogForm, FormActions, RequestError } from './dialogParts';
import { LinkDialog } from './LinkDialog';
import {
  formatDay,
  isEmail,
  poolOf,
  profileName,
  profileState,
  storageUsage,
  supportsAiSubtitles,
  supportsStorage,
} from './managedProfile';
import { StorageFields } from './StorageFields';
import { StoragePoolSelect } from './StoragePoolSelect';
import { useRequest } from './useRequest';

const NAV = {
  name: 'manage-profile-name',
  email: 'manage-profile-email',
  confirmEmail: 'manage-profile-confirm-email',
} as const;
const MIN_PASSWORD_LENGTH = 8;

/** What a profile's dialog shows: its details, or one action being filled in or confirmed. */
export type ProfileView =
  | 'block'
  | 'delete'
  | 'details'
  | 'edit'
  | 'erase'
  | 'resetLink'
  | 'signOut'
  | 'storage';

interface ProfileDialogProps {
  profile: ManagedProfileListItem;
  onView: (view: ProfileView) => void;
  /** Finished, with what to announce. */
  onDone: (notice: string) => void;
  onClose: () => void;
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
    case 'resetLink':
      return <ResetLinkDialog {...props} />;
    case 'delete':
      return <DeleteDialog {...props} />;
    case 'erase':
      return <EraseDialog {...props} />;
    case 'storage':
      return <StorageRequestDialog {...props} />;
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
  const pools = useGetStoragePoolsQuery().data?.pools;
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
  const answerRequest =
    profile.storageRequest && action(t('manageProfiles.storageAnswer'), () => onView('storage'));

  let actions: ReactNode = null;
  let notice: string | null = null;
  if (own) {
    actions = (
      <>
        {answerRequest}
        {edit}
      </>
    );
    notice = t('manageProfiles.ownNotice');
  } else if (state.kind === 'active') {
    actions = (
      <>
        {answerRequest}
        {edit}
        {action(t('manageProfiles.resetLink'), () => onView('resetLink'))}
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
          {supportsStorage(profile) && <Text tone="secondary">{storageUsage(profile, pools)}</Text>}
          {profile.canDownload === false && (
            <Text tone="secondary">{t('manageProfiles.noDownloads')}</Text>
          )}
          {profile.canUseAiSubtitles === false && (
            <Text tone="secondary">{t('manageProfiles.noAiSubtitles')}</Text>
          )}
        </div>
        {notice && <Message>{notice}</Message>}
        <RequestError>{error}</RequestError>
      </Stack>
    </Dialog>
  );
}

function EditDialog({ profile, own, onView, onDone }: ProfileDialogProps & { own: boolean }) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [update] = useUpdateManagedProfileMutation();
  const [initial] = useState(profile);
  const [name, setName] = useState(profile.displayName ?? '');
  const [email, setEmail] = useState(profile.email);
  const [administrator, setAdministrator] = useState(profile.role === 'admin');
  const [poolId, setPoolId] = useState(profile.storagePoolId);
  const [canDownload, setCanDownload] = useState(profile.canDownload);
  const [canUseAiSubtitles, setCanUseAiSubtitles] = useState(profile.canUseAiSubtitles);
  const back = () => {
    if (!busy) onView('details');
  };

  // Against the profile as the form opened, so a list loaded since isn't undone
  const changes = {
    ...(name.trim() && name.trim() !== initial.displayName ? { displayName: name.trim() } : {}),
    ...(email.trim() !== initial.email ? { email: email.trim() } : {}),
    ...(administrator !== (initial.role === 'admin')
      ? { role: (administrator ? 'admin' : 'user') as UserRole }
      : {}),
    ...(poolId && poolId !== initial.storagePoolId ? { storagePoolId: poolId } : {}),
    ...(canDownload !== initial.canDownload ? { canDownload } : {}),
    ...(canUseAiSubtitles !== initial.canUseAiSubtitles ? { canUseAiSubtitles } : {}),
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
        {supportsStorage(profile) && (
          <StorageFields
            poolId={poolId}
            canDownload={canDownload}
            onPool={setPoolId}
            onCanDownload={setCanDownload}
          />
        )}
        {supportsAiSubtitles(profile) && (
          <AiSubtitlesField allowed={canUseAiSubtitles} onChange={setCanUseAiSubtitles} />
        )}
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}

/** A profile asked for more storage: choose its pool, which may be enlarged, or decline. */
function StorageRequestDialog({ profile, onView, onDone }: ProfileDialogProps) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [answerRequest] = useAnswerStorageRequestMutation();
  // What is answered is what is shown, whatever the profile asks meanwhile
  const [request] = useState(profile.storageRequest);
  const pools = useGetStoragePoolsQuery().data?.pools;
  const [chosen, setChosen] = useState(profile.storagePoolId);
  const poolId = poolOf({ storagePoolId: chosen }, pools)?.id;
  const name = profileName(profile);
  const back = () => {
    if (!busy) onView('details');
  };
  const answer = (approve: boolean) =>
    void run(async () => {
      if (!request || (approve && !poolId)) return;
      const requestId = request.id;
      await answerRequest({
        id: profile.id,
        answer: approve
          ? { answer: 'approve', requestId, storagePoolId: poolId! }
          : { answer: 'decline', requestId },
      }).unwrap();
      onDone(
        approve
          ? t('manageProfiles.storageApproved', { name })
          : t('manageProfiles.storageDeclined')
      );
    });
  return (
    <Dialog
      open
      title={t('manageProfiles.storageAnswerTitle', { name })}
      size="sm"
      actionsLayout="column"
      initialNavId="storage-request-pool"
      onDismiss={back}
      actions={
        <>
          <Button
            navId="storage-request-approve"
            fullWidth
            disabled={busy || !request || !poolId}
            onClick={() => answer(true)}
          >
            {t('manageProfiles.storageApprove')}
          </Button>
          <Button
            navId="storage-request-decline"
            fullWidth
            disabled={busy || !request}
            onClick={() => answer(false)}
          >
            {t('manageProfiles.storageDecline')}
          </Button>
          <Button navId="storage-request-cancel" fullWidth disabled={busy} onClick={back}>
            {t('common.cancel')}
          </Button>
        </>
      }
    >
      <Stack gap="md">
        <div>
          <Text>{t('manageProfiles.storageAsked')}</Text>
          {request?.message && <Text tone="secondary">{request.message}</Text>}
          <Text tone="secondary">{storageUsage(profile, pools)}</Text>
        </div>
        <Text tone="secondary">{t('manageProfiles.storageAnswerHint')}</Text>
        <StoragePoolSelect navId="storage-request-pool" poolId={chosen} onChange={setChosen} />
        <RequestError>{error}</RequestError>
      </Stack>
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

/** A link with which someone who forgot their password chooses a new one. */
function ResetLinkDialog({ profile, onView, onClose }: ProfileDialogProps) {
  const t = useT();
  const [createLink] = useCreateResetLinkMutation();
  const [link, setLink] = useState<PasswordResetLink | null>(null);
  const name = profileName(profile);
  if (link)
    return (
      <LinkDialog
        title={t('manageProfiles.resetLinkTitle', { name })}
        path="/reset-password"
        token={link.token}
        expiresAt={link.expiresAt}
        onClose={onClose}
      />
    );
  return (
    <ConfirmDialog
      title={t('manageProfiles.resetLinkConfirm', { name })}
      description={t('manageProfiles.resetLinkDescription')}
      label={t('manageProfiles.createLink')}
      onCancel={() => onView('details')}
      request={async () => setLink(await createLink(profile.id).unwrap())}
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
          {preview.library === null && <li>{t('manageProfiles.preview.libraryUnknown')}</li>}
          {(preview.library ?? 0) > 0 && (
            <li>
              {t('manageProfiles.preview.library', {
                count: preview.library!,
                size: formatBytes(preview.libraryBytes),
              })}
            </li>
          )}
          {(preview.reclaimableBytes ?? 0) > 0 && (
            <li>
              {t('manageProfiles.preview.reclaimable', {
                size: formatBytes(preview.reclaimableBytes),
              })}
            </li>
          )}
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
