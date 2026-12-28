import { sessionListSettled } from '@features/auth/api/auth.api';
import type { InvitationCheck, LoginResponse } from '@miauwatch/backend';
import { request } from '@shared/api/authenticated-request';
import { backendClient } from '@shared/api/backend-client';
import { CardPage, CheckingCard, PageCard } from '@shared/components';
import { Button, FormSection, Message, PasswordField, TextField } from '@shared/design-system';
import { t as translate, useT } from '@shared/i18n';
import { useNavigation } from '@shared/navigation';
import { useAppDispatch } from '@store/hooks';
import { addSession } from '@store/slices/auth';
import { useRef, useState } from 'react';

import { LinkCheckFailed, LinkEnded } from './LinkProblem';
import { linkEnded, useLinkCheck } from './useLinkCheck';

const NAV = {
  name: 'invitation-name',
  email: 'invitation-email',
  password: 'invitation-password',
} as const;
const MIN_PASSWORD_LENGTH = 8;

type PendingInvitation = Extract<InvitationCheck, { state: 'pending' }>;
type Invalid = { field: keyof typeof NAV; message: string } | null;

const checkInvitation = (token: string) =>
  request<InvitationCheck>(
    () => backendClient.api.auth.invitations.check.$post({ json: { token } }),
    translate('links.checkFailed')
  );

interface InvitationPageProps {
  token: string | null;
  /** The profile exists and is on this device, maybe after this page was left. */
  onAccepted: (accepted: { session: string; userId: string }) => void;
  onLeave: () => void;
}

/** Where an invitation link leads: whoever has it creates their own profile. */
export default function InvitationPage({ token, onAccepted, onLeave }: InvitationPageProps) {
  const t = useT();
  const { phase, recheck } = useLinkCheck(token, checkInvitation);
  return (
    <CardPage label={t('links.invitation')} screenKey={phase.kind}>
      {phase.kind === 'checking' && <CheckingCard label={t('links.checking')} />}
      {phase.kind === 'failed' && (
        <LinkCheckFailed message={phase.message} onRetry={() => void recheck()} />
      )}
      {phase.kind === 'ended' && <LinkEnded end={phase.end} onLeave={onLeave} />}
      {phase.kind === 'ready' && token && (
        <PageCard>
          <InvitationForm
            token={token}
            invitation={phase.link}
            onAccepted={onAccepted}
            onEnded={() => void recheck()}
          />
        </PageCard>
      )}
    </CardPage>
  );
}

function InvitationForm({
  token,
  invitation,
  onAccepted,
  onEnded,
}: {
  token: string;
  invitation: PendingInvitation;
  onAccepted: InvitationPageProps['onAccepted'];
  onEnded: () => void;
}) {
  const t = useT();
  const dispatch = useAppDispatch();
  const navigation = useNavigation();
  const emailInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(invitation.name ?? '');
  const [email, setEmail] = useState(invitation.email ?? '');
  const [password, setPassword] = useState('');
  const [invalid, setInvalid] = useState<Invalid>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refuse = (field: keyof typeof NAV, message: string) => {
    setInvalid({ field, message });
    navigation.focus(NAV[field]);
  };
  const errorFor = (field: keyof typeof NAV) =>
    invalid?.field === field ? invalid.message : undefined;

  const accept = async () => {
    if (busy) return;
    setError('');
    setInvalid(null);
    if (!name.trim()) return refuse('name', t('profiles.nameRequired'));
    if (!email.trim() || !emailInput.current?.validity.valid)
      return refuse('email', t('auth.invalidEmail'));
    if (password.length < MIN_PASSWORD_LENGTH)
      return refuse('password', t('auth.passwordTooShort', { count: MIN_PASSWORD_LENGTH }));
    setBusy(true);
    const result = await request<LoginResponse>(
      () =>
        backendClient.api.auth.invitations.accept.$post({
          json: { token, displayName: name.trim(), email: email.trim(), password },
        }),
      t('links.acceptFailed')
    );
    if (!('error' in result)) await dispatch(sessionListSettled());
    setBusy(false);
    if (!('error' in result)) {
      const { session, user } = result.data;
      dispatch(addSession({ session, user }));
      onAccepted({ session, userId: user.id });
    } else if (linkEnded(result.error.status)) onEnded();
    else if (result.error.details?.code === 'email_taken') refuse('email', t('links.emailTaken'));
    else setError(result.error.data);
  };

  return (
    <FormSection
      title={t('links.inviteTitle')}
      description={t('links.inviteIntro')}
      onSubmit={() => void accept()}
      busy={busy}
      message={
        error ? (
          <Message tone="danger" toneLabel={t('common.error')} live="assertive">
            {error}
          </Message>
        ) : undefined
      }
      actions={
        <Button navId="invitation-accept" type="submit" fullWidth loading={busy}>
          {t('links.accept')}
        </Button>
      }
    >
      <TextField
        navId={NAV.name}
        label={t('links.yourName')}
        value={name}
        maxLength={40}
        autoComplete="nickname"
        error={errorFor('name')}
        onChange={event => setName(event.target.value)}
      />
      <TextField
        ref={emailInput}
        navId={NAV.email}
        type="email"
        label={t('auth.email')}
        description={t('links.emailHint')}
        value={email}
        autoComplete="username"
        error={errorFor('email')}
        onChange={event => setEmail(event.target.value)}
      />
      <PasswordField
        navId={NAV.password}
        label={t('auth.password')}
        showLabel={t('auth.showPassword')}
        hideLabel={t('auth.hidePassword')}
        description={t('auth.atLeast', { count: MIN_PASSWORD_LENGTH })}
        value={password}
        autoComplete="new-password"
        error={errorFor('password')}
        onChange={event => setPassword(event.target.value)}
      />
    </FormSection>
  );
}
