import {
  useGetManagedProfilesQuery,
  useGetProfileActivityInfiniteQuery,
} from '@features/profiles/api/managed-profiles.api';
import { ProfileAvatar } from '@features/profiles/avatar/ProfileAvatar';
import type { ManagedProfileListItem } from '@miauwatch/backend';
import {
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
import { selectCurrentSessionId, selectCurrentUser } from '@store/slices/auth';
import { type ReactNode, useMemo, useState } from 'react';

import { ACTION_KEYS, profileName, profileState, sortProfiles } from './profiles/managedProfile';
import { CreateAccountDialog, ProfileDialog, type ProfileView } from './profiles/ProfileDialogs';
import * as styles from './manageProfilesPage.css';
import { SettingsLayout } from './SettingsLayout';

import PlusIcon from '~icons/mdi/plus';

type OpenDialog = { type: 'create' } | { type: 'profile'; id: string; view: ProfileView };

/** Administrators' page for every account on the server: who has one, and what it may do. */
export default function ManageProfilesPage({ onDismiss }: { onDismiss: () => void }) {
  const t = useT();
  const session = useAppSelector(selectCurrentSessionId) ?? '';
  const ownId = useAppSelector(selectCurrentUser)?.id;
  const { data, error, isLoading, refetch } = useGetManagedProfilesQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const profiles = useMemo(() => (data ? sortProfiles(data, ownId) : []), [data, ownId]);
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

  return (
    <SettingsLayout
      title={t('manageProfiles.title')}
      description={t('manageProfiles.description')}
      onBack={onDismiss}
      backLabel={t('common.backToHome')}
      overlay={
        <>
          {dialog?.type === 'create' && <CreateAccountDialog onDone={done} onClose={close} />}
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
          <Button
            navId="manage-profiles-create"
            icon={<PlusIcon />}
            onClick={() => open({ type: 'create' })}
          >
            {t('manageProfiles.create')}
          </Button>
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
                    <ProfileAvatar user={profile} session={session} />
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
      <Activity />
    </SettingsLayout>
  );
}

function ProfileFacts({
  profile,
  children,
}: {
  profile: ManagedProfileListItem;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <span className={styles.details}>
      {profile.displayName && <span>{profile.email}</span>}
      <span>
        {profile.lastActiveAt
          ? t('manageProfiles.lastActive', { when: formatRelativeTime(profile.lastActiveAt) })
          : t('manageProfiles.neverActive')}
      </span>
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
    <div className={styles.activity}>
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
                title={t(ACTION_KEYS[entry.action], {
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
