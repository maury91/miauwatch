import { useGetTraktConnectionQuery } from '@features/integrations/api/trakt-connection.api';
import { useUpdatePlaybackPreferencesMutation } from '@features/profiles/api/profiles.api';
import type { NotificationChoices, NotificationTopic, UserDto } from '@miauwatch/backend';
import type { ApiRequestError } from '@shared/api/authenticated-request';
import { List, Section, SettingRow } from '@shared/design-system';
import { useT } from '@shared/i18n';

import { SaveResult } from './SaveResult';
import { useChoice, useSaveQueue } from './useChoices';

const TOPICS = [
  'newEpisodes',
  'betterQuality',
  'library',
  'storage',
  'trakt',
  'storageRequests',
] as const satisfies readonly NotificationTopic[];

/** What the profile is told about. A server without Trakt, or a regular user, has fewer topics. */
export function NotificationsSection({ session, user }: { session: string; user: UserDto }) {
  const t = useT();
  const { error } = useGetTraktConnectionQuery(session);
  const withoutTrakt = (error as ApiRequestError | undefined)?.details?.code;
  const [save] = useUpdatePlaybackPreferencesMutation();
  const choices = useChoice<Partial<NotificationChoices>>(useSaveQueue(), notifications =>
    save({ session, preferences: { notifications } }).unwrap()
  );
  const topics = TOPICS.filter(topic => {
    if (topic === 'trakt') return withoutTrakt !== 'service_not_configured';
    return topic !== 'storageRequests' || user.role === 'admin';
  });
  return (
    <Section
      title={t('myProfile.notifications')}
      description={t('myProfile.notificationsDescription')}
    >
      <List>
        {topics.map(topic => (
          <SettingRow
            key={topic}
            title={t(`myProfile.notify.${topic}`)}
            description={t(`myProfile.notify.${topic}Description`)}
            toggle={{
              navId: `my-profile-notify-${topic}`,
              checked: choices.draft?.[topic] ?? user.notifications[topic],
              // Unsaved choices go along: only the newest save is sent
              onCheckedChange: value => choices.choose({ ...choices.draft, [topic]: value }),
            }}
          />
        ))}
      </List>
      {choices.state && <SaveResult saves={choices.state} />}
    </Section>
  );
}
