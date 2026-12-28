import { authApi, sessionListSettled } from '@features/auth/api/auth.api';
import type { PasswordResetCheck } from '@miauwatch/backend';
import { request } from '@shared/api/authenticated-request';
import { backendClient } from '@shared/api/backend-client';
import { CardPage, CheckingCard, OutcomeCard, PageCard } from '@shared/components';
import { ActionGroup, Button, FormSection, Message, PasswordField } from '@shared/design-system';
import { t as translate, useT } from '@shared/i18n';
import { useNavigation } from '@shared/navigation';
import { useAppDispatch } from '@store/hooks';
import { useState } from 'react';

import { LinkCheckFailed, LinkEnded } from './LinkProblem';
import { linkEnded, useLinkCheck } from './useLinkCheck';

import CheckIcon from '~icons/mdi/check-circle-outline';

const NAV = { password: 'reset-password', confirm: 'reset-confirm' } as const;
const MIN_PASSWORD_LENGTH = 8;

const checkReset = (token: string) =>
  request<PasswordResetCheck>(
    () => backendClient.api.auth['password-reset'].check.$post({ json: { token } }),
    translate('links.checkFailed')
  );

/** Where a password reset link leads: a new password, once. */
export default function PasswordResetPage({
  token,
  onLeave,
}: {
  token: string | null;
  onLeave: () => void;
}) {
  const t = useT();
  const dispatch = useAppDispatch();
  const { phase, recheck } = useLinkCheck(token, checkReset);
  const [done, setDone] = useState(false);
  const finish = async () => {
    setDone(true);
    // The profile was signed out everywhere, maybe on this device too
    await dispatch(sessionListSettled());
    dispatch(authApi.endpoints.listSessions.initiate(undefined, { forceRefetch: true }));
  };
  return (
    <CardPage label={t('links.resetTitle')} screenKey={done ? 'done' : phase.kind}>
      {done ? (
        <OutcomeCard
          icon={<CheckIcon />}
          tone="success"
          title={t('links.resetDone')}
          description={t('links.resetDoneBody')}
        >
          <ActionGroup layout="column">
            <Button navId="reset-continue" fullWidth onClick={onLeave}>
              {t('links.openMiauwatch')}
            </Button>
          </ActionGroup>
        </OutcomeCard>
      ) : (
        <>
          {phase.kind === 'checking' && <CheckingCard label={t('links.checking')} />}
          {phase.kind === 'failed' && (
            <LinkCheckFailed message={phase.message} onRetry={() => void recheck()} />
          )}
          {phase.kind === 'ended' && <LinkEnded end={phase.end} onLeave={onLeave} />}
          {phase.kind === 'ready' && token && (
            <PageCard>
              <NewPasswordForm
                token={token}
                onDone={() => void finish()}
                onEnded={() => void recheck()}
              />
            </PageCard>
          )}
        </>
      )}
    </CardPage>
  );
}

function NewPasswordForm({
  token,
  onDone,
  onEnded,
}: {
  token: string;
  onDone: () => void;
  onEnded: () => void;
}) {
  const t = useT();
  const navigation = useNavigation();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [invalid, setInvalid] = useState<{ field: keyof typeof NAV; message: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refuse = (field: keyof typeof NAV, message: string) => {
    setInvalid({ field, message });
    navigation.focus(NAV[field]);
  };
  const errorFor = (field: keyof typeof NAV) =>
    invalid?.field === field ? invalid.message : undefined;

  const save = async () => {
    if (busy) return;
    setError('');
    setInvalid(null);
    if (password.length < MIN_PASSWORD_LENGTH)
      return refuse('password', t('auth.passwordTooShort', { count: MIN_PASSWORD_LENGTH }));
    if (password !== confirm) return refuse('confirm', t('auth.passwordsDiffer'));
    setBusy(true);
    const result = await request<{ success: true }>(
      () => backendClient.api.auth['password-reset'].$post({ json: { token, password } }),
      t('links.resetFailed')
    );
    setBusy(false);
    if (!('error' in result)) onDone();
    else if (linkEnded(result.error.status)) onEnded();
    else setError(result.error.data);
  };

  return (
    <FormSection
      title={t('links.resetTitle')}
      description={t('links.resetIntro')}
      onSubmit={() => void save()}
      busy={busy}
      message={
        error ? (
          <Message tone="danger" toneLabel={t('common.error')} live="assertive">
            {error}
          </Message>
        ) : undefined
      }
      actions={
        <Button navId="reset-save" type="submit" fullWidth loading={busy}>
          {t('links.savePassword')}
        </Button>
      }
    >
      <PasswordField
        navId={NAV.password}
        label={t('links.newPassword')}
        showLabel={t('auth.showPassword')}
        hideLabel={t('auth.hidePassword')}
        description={t('auth.atLeast', { count: MIN_PASSWORD_LENGTH })}
        value={password}
        autoComplete="new-password"
        error={errorFor('password')}
        onChange={event => setPassword(event.target.value)}
      />
      <PasswordField
        navId={NAV.confirm}
        label={t('auth.confirmPassword')}
        showLabel={t('auth.showConfirmation')}
        hideLabel={t('auth.hideConfirmation')}
        value={confirm}
        autoComplete="new-password"
        error={errorFor('confirm')}
        onChange={event => setConfirm(event.target.value)}
      />
    </FormSection>
  );
}
