import {
  traktDataChanged,
  useDisconnectTraktMutation,
  useGetTraktConnectionQuery,
  useSyncTraktMutation,
  useUpdateTraktSettingsMutation,
} from '@features/integrations/api/trakt-connection.api';
import type { ProviderAssociation, TraktSettings } from '@miauwatch/service-contracts';
import type { ApiRequestError } from '@shared/api/authenticated-request';
import {
  ActionGroup,
  Button,
  List,
  Message,
  ProgressSpinner,
  Section,
  SettingRow,
} from '@shared/design-system';
import { type MessageKey, type Translate, useT } from '@shared/i18n';
import { formatRelativeTime } from '@shared/lib/relative-time';
import { useAppDispatch } from '@store/hooks';
import { useEffect, useRef, useState } from 'react';

import { ConfirmDialog } from '../settings/profiles/dialogParts';
import * as styles from './myProfilePage.css';
import { SaveResult } from './SaveResult';
import { useChoice, useSaveQueue } from './useChoices';

const SETTINGS = [
  ['scrobble', 'trakt.scrobble', 'trakt.scrobbleDescription'],
  ['syncHistory', 'trakt.history', 'trakt.historyDescription'],
  ['syncWatchlist', 'trakt.watchlist', 'trakt.watchlistDescription'],
] as const satisfies ReadonlyArray<readonly [keyof TraktSettings, MessageKey, MessageKey]>;

/** How long a sync that was asked for is waited for, and how often it is looked at. */
const SYNC_WAIT_MS = 45_000;
const SYNC_CHECK_MS = 3_000;

interface TraktSectionProps {
  session: string;
  /** What was just done to the connection in a dialog. */
  notice?: string;
  onConnect: () => void;
  onDisconnect: () => void;
}

/**
 * The profile's Trakt connection, how it does and what it exchanges. Nothing on a server without
 * Trakt. A server from before the settings only connects and disconnects.
 */
export function TraktSection({ session, notice, onConnect, onDisconnect }: TraktSectionProps) {
  const t = useT();
  const dispatch = useAppDispatch();
  /** `since`: when `accountId` had last synchronized as the user asked for another. */
  const [syncing, setSyncing] = useState<{
    since: string | null;
    accountId: string | null;
  } | null>(null);
  /** What became of the last thing done here; a dialog's notice shows until then. */
  const [result, setResult] = useState<{ notice?: string; failed?: boolean } | null>(null);
  /** The sync request whose answer is waited for; a dialog or another account makes it moot. */
  const asked = useRef<object | null>(null);
  // What a dialog did since is newer
  useEffect(() => {
    if (!notice) return;
    asked.current = null;
    setResult(null);
  }, [notice]);
  const { data, error, isLoading, refetch } = useGetTraktConnectionQuery(session, {
    refetchOnMountOrArgChange: true,
    pollingInterval: syncing ? SYNC_CHECK_MS : 0,
  });
  const [saveSettings] = useUpdateTraktSettingsMutation();
  const [sync, { isLoading: asking }] = useSyncTraktMutation();
  const settings = useChoice<Partial<TraktSettings>>(useSaveQueue(), value =>
    saveSettings({ session, settings: value }).unwrap()
  );
  const { reset: resetSettings } = settings;
  const accountId = data?.accountId ?? null;
  // Choices and requests were for the connection they were made on
  useEffect(() => {
    asked.current = null;
    resetSettings();
  }, [accountId, resetSettings]);

  const lastSuccess = data?.lastSuccessAt ?? null;
  // One kind of exchange can succeed while another keeps failing
  const synced =
    syncing !== null &&
    lastSuccess !== null &&
    lastSuccess !== syncing.since &&
    data?.state !== 'error';
  const reconnect = data?.state === 'needs_reconnect';
  /** Disconnected, connected to another account or refused by Trakt: that sync won't end. */
  const syncLost = syncing !== null && (reconnect || accountId !== syncing.accountId);
  useEffect(() => {
    if (!syncing) return;
    if (syncLost) {
      setSyncing(null);
      setResult(null);
      return;
    }
    if (synced) {
      setSyncing(null);
      setResult({ notice: t('trakt.synced') });
      traktDataChanged(dispatch);
      return;
    }
    const timer = setTimeout(() => {
      setSyncing(null);
      setResult({ notice: t('trakt.syncSlow') });
    }, SYNC_WAIT_MS);
    return () => clearTimeout(timer);
  }, [syncing, syncLost, synced, t, dispatch]);

  if (error && (error as ApiRequestError).details?.code === 'service_not_configured') return null;

  const syncNow = async () => {
    const request = (asked.current = {});
    setResult({ notice: t('trakt.syncing') });
    const answer = await sync(session);
    if (asked.current !== request) return;
    if ('error' in answer) return setResult({ notice: t('trakt.syncFailed'), failed: true });
    switch (answer.data.state) {
      case 'started':
        return setSyncing({ since: lastSuccess, accountId });
      case 'nothing_to_sync':
        return setResult({ notice: t('trakt.nothingToSync') });
      case 'too_soon':
        return setResult({ notice: t('trakt.tooSoon') });
      case 'not_connected':
        setResult(null);
        return void refetch();
    }
  };

  const connected = data?.connected ?? false;
  const said = result ? result.notice : notice;
  // A save that failed is said next to anything else: its choice still shows
  const saves = settings.state === 'failed' || (result && !said) ? settings.state : null;
  return (
    <Section title={t('trakt.title')} description={t('trakt.description')}>
      {isLoading && <ProgressSpinner label={t('trakt.loading')} />}
      {!isLoading && error && !data && (
        <Message
          tone="danger"
          toneLabel={t('common.error')}
          actions={
            <Button navId="my-profile-trakt-retry" onClick={() => void refetch()}>
              {t('common.tryAgain')}
            </Button>
          }
        >
          {t('api.unableToLoadTraktAssociation')}
        </Message>
      )}
      {data && (
        <List>
          <SettingRow
            title={t('trakt.account')}
            description={connectionStatus(t, data)}
            value={connected && data.username ? `@${data.username}` : undefined}
            control={
              !connected || reconnect
                ? props => (
                    <Button {...props} navId="my-profile-trakt-connect" onClick={onConnect}>
                      {t(reconnect ? 'trakt.reconnect' : 'trakt.connect')}
                    </Button>
                  )
                : undefined
            }
          />
          {connected &&
            data.settings &&
            SETTINGS.map(([name, title, description]) => (
              <SettingRow
                key={name}
                title={t(title)}
                description={t(description)}
                toggle={{
                  navId: `my-profile-trakt-${name}`,
                  checked: settings.draft?.[name] ?? data.settings![name],
                  onCheckedChange: value => {
                    setResult({});
                    // Unsaved choices go along: only the newest save is sent
                    settings.choose({ ...settings.draft, [name]: value });
                  },
                }}
              />
            ))}
        </List>
      )}
      {connected && (
        <div className={styles.result}>
          <ActionGroup>
            {data?.settings && !reconnect && (
              <Button
                navId="my-profile-trakt-sync"
                loading={asking || syncing !== null}
                onClick={() => void syncNow()}
              >
                {t('trakt.syncNow')}
              </Button>
            )}
            <Button navId="my-profile-trakt-disconnect" onClick={onDisconnect}>
              {t('trakt.disconnect')}
            </Button>
          </ActionGroup>
        </div>
      )}
      {said &&
        (result?.failed ? (
          <div className={styles.result}>
            <Message tone="danger" toneLabel={t('common.error')} live="assertive">
              {said}
            </Message>
          </div>
        ) : (
          <SaveResult notice={said} saves={null} />
        ))}
      {saves && <SaveResult saves={saves} />}
    </Section>
  );
}

function connectionStatus(t: Translate, connection: ProviderAssociation): string {
  if (connection.state === 'moved')
    return t('trakt.moved', { name: `@${connection.username ?? ''}` });
  if (!connection.connected) return t('trakt.notConnected');
  if (connection.state === 'needs_reconnect') return t('trakt.needsReconnect');
  if (connection.state === undefined) return t('trakt.connected');
  const synced = connection.lastSuccessAt
    ? t('trakt.lastSynced', { when: formatRelativeTime(connection.lastSuccessAt) })
    : t('trakt.neverSynced');
  return connection.state === 'error' ? `${t('trakt.failing')} ${synced}` : synced;
}

export function DisconnectTraktDialog({
  session,
  onDone,
  onClose,
}: {
  session: string;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [disconnect] = useDisconnectTraktMutation();
  return (
    <ConfirmDialog
      title={t('trakt.disconnectTitle')}
      description={t('trakt.disconnectDescription')}
      label={t('trakt.disconnect')}
      onCancel={onClose}
      request={async () => {
        await disconnect(session).unwrap();
        onDone(t('trakt.disconnected'));
      }}
    />
  );
}
