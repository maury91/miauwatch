import {
  useGetInvitationsQuery,
  useGetManagedProfilesQuery,
  useGetProfileActivityInfiniteQuery,
  useGetStoragePoolsQuery,
} from '@features/profiles/api/managed-profiles.api';
import { ProfileAvatar } from '@features/profiles/avatar/ProfileAvatar';
import type { Invitation, ManagedProfileListItem } from '@miauwatch/backend';
import {
  ActionGroup,
  Badge,
  Button,
  List,
  ListItem,
  Message,
  ProgressSpinner,
  Section,
  Text,
  useWindowClass,
} from '@shared/design-system';
import { useT } from '@shared/i18n';
import { formatRelativeTime } from '@shared/lib/relative-time';
import { useAppSelector } from '@store/hooks';
import { selectCurrentUser } from '@store/slices/auth';
import { type ReactNode, useMemo, useState } from 'react';

import { InvitationDialog, type InvitationView, InviteDialog } from './profiles/InvitationDialogs';
import {
  activityKey,
  formatDay,
  invitationName,
  openInvitations,
  profileName,
  profileState,
  sortProfiles,
  storageUsage,
  supportsStorage,
} from './profiles/managedProfile';
import { CreateAccountDialog, ProfileDialog, type ProfileView } from './profiles/ProfileDialogs';
import * as styles from './manageProfilesPage.css';
import { SettingsLayout } from './SettingsLayout';

import LinkIcon from '~icons/mdi/link-variant';
import PlusIcon from '~icons/mdi/plus';

type OpenDialog =
  | { type: 'create' }
  | { type: 'invite' }
  | { type: 'invitation'; id: string; view: InvitationView }
  | { type: 'profile'; id: string; view: ProfileView };

/** Administrators' page for every account on the server: who has one, and what it may do. */
export default function ManageProfilesPage({ onDismiss }: { onDismiss: () => void }) {
  const t = useT();
  const ownId = useAppSelector(selectCurrentUser)?.id;
  const { data, error, isLoading, refetch } = useGetManagedProfilesQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const profiles = useMemo(() => (data ? sortProfiles(data, ownId) : []), [data, ownId]);
  // Its dialogs and rows read it too: an administrator may have changed the pools elsewhere
  useGetStoragePoolsQuery(undefined, { refetchOnMountOrArgChange: true });
  const invitations = useGetInvitationsQuery(undefined, { refetchOnMountOrArgChange: true });
  // On a phone the badges would squeeze the name out of its row: they go under it instead
  const compact = useWindowClass() === 'compact';
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [notice, setNotice] = useState('');

  const open = (next: OpenDialog) => {
    setNotice('');
    setDialog(next);
  };
  const close = () => setDialog(null);
  const done = (result: string) => {
    setDialog(null);
    setNotice(result);
  };
  const shown =
    dialog?.type === 'profile' ? profiles.find(({ id }) => id === dialog.id) : undefined;
  const invitation =
    dialog?.type === 'invitation'
      ? invitations.data?.find(({ id }) => id === dialog.id)
      : undefined;

  return (
    <SettingsLayout
      title={t('manageProfiles.title')}
      description={t('manageProfiles.description')}
      onBack={onDismiss}
      backLabel={t('common.backToHome')}
      overlay={
        <>
          {dialog?.type === 'create' && <CreateAccountDialog onDone={done} onClose={close} />}
          {dialog?.type === 'invite' && <InviteDialog onClose={close} />}
          {dialog?.type === 'invitation' && invitation && (
            <InvitationDialog
              key={dialog.view}
              view={dialog.view}
              invitation={invitation}
              onView={view => open({ type: 'invitation', id: invitation.id, view })}
              onDone={done}
              onClose={close}
            />
          )}
          {dialog?.type === 'profile' && shown && (
            <ProfileDialog
              key={dialog.view}
              view={dialog.view}
              profile={shown}
              own={shown.id === ownId}
              onView={view => open({ type: 'profile', id: shown.id, view })}
              onDone={done}
              onClose={close}
            />
          )}
        </>
      }
    >
      <div className={styles.status} role="status" aria-live="polite">
        {notice && <Message tone="success">{notice}</Message>}
      </div>
      <Section
        title={t('manageProfiles.list')}
        actions={
          <ActionGroup>
            <Button
              navId="manage-profiles-invite"
              icon={<LinkIcon />}
              onClick={() => open({ type: 'invite' })}
            >
              {t('manageProfiles.invite')}
            </Button>
            <Button
              navId="manage-profiles-create"
              icon={<PlusIcon />}
              onClick={() => open({ type: 'create' })}
            >
              {t('manageProfiles.create')}
            </Button>
          </ActionGroup>
        }
      >
        {isLoading && <ProgressSpinner label={t('manageProfiles.loading')} />}
        {!isLoading && error && (
          <Message
            tone="danger"
            toneLabel={t('common.error')}
            live="assertive"
            actions={
              <Button navId="manage-profiles-retry" onClick={() => void refetch()}>
                {t('common.tryAgain')}
              </Button>
            }
          >
            {t('manageProfiles.loadFailed')}
          </Message>
        )}
        {data && (
          <List label={t('manageProfiles.list')} divided>
            {profiles.map(profile => (
              <ListItem
                key={profile.id}
                navId={`managed-profile:${profile.id}`}
                leading={
                  <span className={styles.avatar}>
                    <ProfileAvatar user={profile} />
                  </span>
                }
                title={profileName(profile)}
                description={
                  <ProfileFacts profile={profile}>
                    {compact && <ProfileBadges profile={profile} own={profile.id === ownId} />}
                  </ProfileFacts>
                }
                metadata={
                  compact ? undefined : (
                    <ProfileBadges profile={profile} own={profile.id === ownId} />
                  )
                }
                onClick={() => open({ type: 'profile', id: profile.id, view: 'details' })}
              />
            ))}
          </List>
        )}
      </Section>
      <Invitations
        invitations={openInvitations(invitations.data ?? [])}
        failed={Boolean(invitations.error)}
        onRetry={() => void invitations.refetch()}
        onOpen={id => open({ type: 'invitation', id, view: 'details' })}
      />
      <Activity />
    </SettingsLayout>
  );
}

/** The invitations nobody accepted yet; nothing when there are none. */
function Invitations({
  invitations,
  failed,
  onRetry,
  onOpen,
}: {
  invitations: Invitation[];
  failed: boolean;
  onRetry: () => void;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  if (!failed && invitations.length === 0) return null;
  return (
    <div className={styles.nextSection}>
      <Section title={t('manageProfiles.invitations')}>
        {failed ? (
          <Message
            tone="danger"
            toneLabel={t('common.error')}
            actions={
              <Button navId="manage-profiles-invitations-retry" onClick={onRetry}>
                {t('common.tryAgain')}
              </Button>
            }
          >
            {t('manageProfiles.invitationsFailed')}
          </Message>
        ) : (
          <List label={t('manageProfiles.invitations')} divided>
            {invitations.map(invitation => (
              <ListItem
                key={invitation.id}
                navId={`invitation:${invitation.id}`}
                title={invitationName(invitation) ?? t('manageProfiles.anyone')}
                description={t(
                  invitation.state === 'expired'
                    ? 'manageProfiles.expiredOn'
                    : 'manageProfiles.expiresOn',
                  { date: formatDay(invitation.expiresAt) }
                )}
                metadata={
                  invitation.state === 'expired' ? (
                    <Badge tone="warning">{t('manageProfiles.expired')}</Badge>
                  ) : undefined
                }
                onClick={() => onOpen(invitation.id)}
              />
            ))}
          </List>
        )}
      </Section>
    </div>
  );
}

const TRAKT_STATE = {
  connected: 'manageProfiles.traktConnected',
  needs_reconnect: 'manageProfiles.traktNeedsReconnect',
  not_connected: 'manageProfiles.traktNotConnected',
} as const;

function ProfileFacts({
  profile,
  children,
}: {
  profile: ManagedProfileListItem;
  children?: ReactNode;
}) {
  const t = useT();
  const pools = useGetStoragePoolsQuery().data?.pools;
  return (
    <span className={styles.details}>
      {profile.displayName && <span>{profile.email}</span>}
      <span>
        {profile.lastActiveAt
          ? t('manageProfiles.lastActive', { when: formatRelativeTime(profile.lastActiveAt) })
          : t('manageProfiles.neverActive')}
      </span>
      {supportsStorage(profile) && <span>{storageUsage(profile, pools)}</span>}
      {profile.trakt && <span>{t(TRAKT_STATE[profile.trakt])}</span>}
      {children}
    </span>
  );
}

function ProfileBadges({ profile, own }: { profile: ManagedProfileListItem; own: boolean }) {
  const t = useT();
  const state = profileState(profile);
  return (
    <span className={styles.badges}>
      {own && <Badge>{t('manageProfiles.you')}</Badge>}
      {profile.role === 'admin' && <Badge>{t('manageProfiles.administrator')}</Badge>}
      {state.kind === 'active' && profile.storageRequest && (
        <Badge tone="info">{t('manageProfiles.asksStorage')}</Badge>
      )}
      {state.kind === 'blocked' && <Badge tone="warning">{t('manageProfiles.blocked')}</Badge>}
      {state.kind === 'recoverable' && (
        <Badge tone="danger">{t('manageProfiles.deletedIn', { count: state.daysLeft })}</Badge>
      )}
      {state.kind === 'erasing' && <Badge tone="danger">{t('manageProfiles.beingDeleted')}</Badge>}
    </span>
  );
}

/** What administrators changed, latest first. */
function Activity() {
  const t = useT();
  const { data, error, isFetching, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } =
    useGetProfileActivityInfiniteQuery(undefined, { refetchOnMountOrArgChange: true });
  const entries = data?.pages.flatMap(page => page.items) ?? [];
  return (
    <div className={styles.nextSection}>
      <Section
        title={t('manageProfiles.activity')}
        description={t('manageProfiles.activityDescription')}
      >
        {error && !isFetching && (
          <Message
            tone="danger"
            toneLabel={t('common.error')}
            actions={
              <Button navId="manage-profiles-activity-retry" onClick={() => void refetch()}>
                {t('common.tryAgain')}
              </Button>
            }
          >
            {t('manageProfiles.activityFailed')}
          </Message>
        )}
        {data && entries.length === 0 && (
          <Text tone="secondary">{t('manageProfiles.activityEmpty')}</Text>
        )}
        {entries.length > 0 && (
          <List label={t('manageProfiles.activity')} divided>
            {entries.map(entry => (
              <ListItem
                key={entry.id}
                navId={`manage-profiles-activity:${entry.id}`}
                readable
                title={t(activityKey(entry), {
                  actor: entry.actor?.name ?? t('manageProfiles.someone'),
                  target: entry.target?.name ?? t('manageProfiles.deletedProfile'),
                })}
                metadata={formatRelativeTime(entry.at)}
              />
            ))}
          </List>
        )}
        {hasNextPage && (
          <div className={styles.more}>
            <Button
              navId="manage-profiles-more"
              loading={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              {t('manageProfiles.showMore')}
            </Button>
          </div>
        )}
      </Section>
    </div>
  );
}
