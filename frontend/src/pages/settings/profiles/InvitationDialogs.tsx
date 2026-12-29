import {
  type InvitationDetails,
  useCreateInvitationMutation,
  useRenewInvitationMutation,
  useRevokeInvitationMutation,
  useUpdateInvitationMutation,
} from '@features/profiles/api/managed-profiles.api';
import type { Invitation, InvitationLink } from '@miauwatch/backend';
import { Button, Dialog, RadioGroup, Text, TextField } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { type ReactNode, useState } from 'react';

import { AiSubtitlesField } from './AiSubtitlesField';
import { ConfirmDialog, DialogForm, FormActions, RequestError } from './dialogParts';
import { LinkDialog } from './LinkDialog';
import {
  formatDay,
  invitationName,
  isEmail,
  supportsAiSubtitles,
  supportsStorage,
} from './managedProfile';
import { StorageLimitFields } from './StorageLimitFields';
import { useRequest } from './useRequest';

const NAME_NAV = 'invitation-name';
const LIFETIMES = [1, 7, 30];
const DEFAULT_LIFETIME = '7';
/** The choice that leaves an invitation's end as it is. */
const KEEP = 'keep';

export type InvitationView = 'details' | 'edit' | 'renew' | 'revoke';

interface InvitationDialogProps {
  invitation: Invitation;
  onView: (view: InvitationView) => void;
  /** Finished, with what to announce. */
  onDone: (notice: string) => void;
  onClose: () => void;
}

/** Invite someone: who it is for, then the link to send them. */
export function InviteDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [create] = useCreateInvitationMutation();
  const [created, setCreated] = useState<InvitationLink | null>(null);
  if (created) return <InvitationLinkDialog created={created} onClose={onClose} />;
  return (
    <InvitationForm
      title={t('manageProfiles.invite')}
      description={t('manageProfiles.inviteDescription')}
      label={t('manageProfiles.createLink')}
      onCancel={onClose}
      onSubmit={async details => setCreated(await create(details).unwrap())}
    />
  );
}

export function InvitationDialog({
  view,
  ...props
}: InvitationDialogProps & { view: InvitationView }) {
  switch (view) {
    case 'details':
      return <DetailsDialog {...props} />;
    case 'edit':
      return <EditDialog {...props} />;
    case 'renew':
      return <RenewDialog {...props} />;
    case 'revoke':
      return <RevokeDialog {...props} />;
  }
}

function DetailsDialog({ invitation, onView, onClose }: InvitationDialogProps) {
  const t = useT();
  const action = (label: string, onClick: () => void) => (
    <Button navId={`invitation-action:${label}`} fullWidth onClick={onClick}>
      {label}
    </Button>
  );
  const expired = invitation.state === 'expired';
  return (
    <Dialog
      open
      title={invitationName(invitation) ?? t('manageProfiles.anyone')}
      description={invitation.label ? (invitation.email ?? undefined) : undefined}
      size="sm"
      actionsLayout="column"
      onDismiss={onClose}
      actions={
        <>
          {!expired && action(t('manageProfiles.edit'), () => onView('edit'))}
          {action(t('manageProfiles.newLink'), () => onView('renew'))}
          {action(t('manageProfiles.revoke'), () => onView('revoke'))}
          {action(t('common.close'), onClose)}
        </>
      }
    >
      <Text tone="secondary">
        {t(expired ? 'manageProfiles.expiredOn' : 'manageProfiles.expiresOn', {
          date: formatDay(invitation.expiresAt),
        })}
      </Text>
    </Dialog>
  );
}

function EditDialog({ invitation, onView, onDone }: InvitationDialogProps) {
  const t = useT();
  const [update] = useUpdateInvitationMutation();
  return (
    <InvitationForm
      title={t('manageProfiles.editInvitation')}
      label={t('common.save')}
      invitation={invitation}
      onCancel={() => onView('details')}
      onSubmit={async changes => {
        await update({ id: invitation.id, changes }).unwrap();
        onDone(t('manageProfiles.saved'));
      }}
    />
  );
}

function RenewDialog({ invitation, onView, onClose }: InvitationDialogProps) {
  const t = useT();
  const [renew] = useRenewInvitationMutation();
  const [created, setCreated] = useState<InvitationLink | null>(null);
  if (created) return <InvitationLinkDialog created={created} onClose={onClose} />;
  return (
    <ConfirmDialog
      title={t('manageProfiles.newLinkTitle')}
      description={t('manageProfiles.newLinkDescription')}
      label={t('manageProfiles.createLink')}
      onCancel={() => onView('details')}
      request={async () => setCreated(await renew(invitation.id).unwrap())}
    />
  );
}

function RevokeDialog({ invitation, onView, onDone }: InvitationDialogProps) {
  const t = useT();
  const [revoke] = useRevokeInvitationMutation();
  return (
    <ConfirmDialog
      title={t('manageProfiles.revokeTitle')}
      description={t('manageProfiles.revokeDescription')}
      label={t('manageProfiles.revoke')}
      onCancel={() => onView('details')}
      request={async () => {
        await revoke(invitation.id).unwrap();
        onDone(t('manageProfiles.revoked'));
      }}
    />
  );
}

function InvitationLinkDialog({
  created: { invitation, token },
  onClose,
}: {
  created: InvitationLink;
  onClose: () => void;
}) {
  const t = useT();
  const name = invitationName(invitation);
  return (
    <LinkDialog
      title={name ? t('manageProfiles.linkFor', { name }) : t('manageProfiles.linkTitle')}
      path="/invite"
      token={token}
      expiresAt={invitation.expiresAt}
      onClose={onClose}
    />
  );
}

/** Who an invitation is for and how long it lasts; for a new one, or to change `invitation`. */
function InvitationForm({
  title,
  description,
  label,
  invitation,
  onSubmit,
  onCancel,
}: {
  title: string;
  description?: ReactNode;
  label: string;
  invitation?: Invitation;
  onSubmit: (details: InvitationDetails) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const { busy, error, run } = useRequest();
  const [name, setName] = useState(invitation?.label ?? '');
  const [email, setEmail] = useState(invitation?.email ?? '');
  const [lifetime, setLifetime] = useState(invitation ? KEEP : DEFAULT_LIFETIME);
  // As it was when the form opened: the list may load again meanwhile
  const [initial] = useState({
    storageQuotaBytes: invitation?.storageQuotaBytes ?? null,
    canDownload: invitation?.canDownload ?? true,
    canUseAiSubtitles: invitation?.canUseAiSubtitles ?? true,
  });
  const [quota, setQuota] = useState(initial.storageQuotaBytes);
  const [canDownload, setCanDownload] = useState(initial.canDownload);
  const [canUseAiSubtitles, setCanUseAiSubtitles] = useState(initial.canUseAiSubtitles);
  const valid = !email.trim() || isEmail(email);
  const cancel = () => {
    if (!busy) onCancel();
  };
  const submit = () => {
    if (!valid) return;
    void run(() =>
      onSubmit({
        label: name.trim() || null,
        email: email.trim() || null,
        ...(lifetime !== KEEP && { expiresInDays: Number(lifetime) }),
        ...(quota !== initial.storageQuotaBytes && { storageQuotaBytes: quota }),
        ...(canDownload !== initial.canDownload && { canDownload }),
        ...(canUseAiSubtitles !== initial.canUseAiSubtitles && { canUseAiSubtitles }),
      })
    );
  };
  return (
    <Dialog
      open
      title={title}
      description={description}
      size="sm"
      initialNavId={NAME_NAV}
      onDismiss={cancel}
      actions={<FormActions label={label} busy={busy} disabled={!valid} onCancel={cancel} />}
    >
      <DialogForm onSubmit={submit}>
        <TextField
          navId={NAME_NAV}
          label={t('manageProfiles.inviteName')}
          indicator={t('manageProfiles.optional')}
          value={name}
          maxLength={40}
          autoComplete="off"
          onChange={event => setName(event.target.value)}
        />
        <TextField
          navId="invitation-email"
          type="email"
          label={t('manageProfiles.inviteEmail')}
          indicator={t('manageProfiles.optional')}
          description={t('manageProfiles.inviteEmailHint')}
          value={email}
          autoComplete="off"
          onChange={event => setEmail(event.target.value)}
        />
        <RadioGroup
          navId="invitation-lifetime"
          label={t(invitation ? 'manageProfiles.expiry' : 'manageProfiles.linkLasts')}
          value={lifetime}
          onChange={setLifetime}
          options={[
            ...(invitation
              ? [
                  {
                    value: KEEP,
                    label: t('manageProfiles.keepExpiry', {
                      date: formatDay(invitation.expiresAt),
                    }),
                  },
                ]
              : []),
            ...LIFETIMES.map(count => ({
              value: String(count),
              label: t('manageProfiles.days', { count }),
            })),
          ]}
        />
        {(!invitation || supportsStorage(invitation)) && (
          <StorageLimitFields
            quotaBytes={quota}
            canDownload={canDownload}
            onQuota={setQuota}
            onCanDownload={setCanDownload}
          />
        )}
        {(!invitation || supportsAiSubtitles(invitation)) && (
          <AiSubtitlesField allowed={canUseAiSubtitles} onChange={setCanUseAiSubtitles} />
        )}
        <RequestError>{error}</RequestError>
      </DialogForm>
    </Dialog>
  );
}
