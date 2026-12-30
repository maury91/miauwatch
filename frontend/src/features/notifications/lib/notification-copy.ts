import type {
  NotificationItem,
  StorageNotificationType,
} from '@features/notifications/api/notifications.api';
import type { PlayableRef } from '@miauwatch/backend';
import { type MessageKey, t } from '@shared/i18n';
import { qualityLabel, sourceLabel } from '@shared/lib/source-quality';

/** Those that say something, rather than announce something to watch. */
type NoticeType = StorageNotificationType | 'trakt_reconnect';

const NOTICE_COPY: Record<NoticeType, { heading: MessageKey; text: MessageKey }> = {
  library_cleaned: {
    heading: 'notifications.libraryCleaned',
    text: 'notifications.libraryCleanedText',
  },
  library_removed: {
    heading: 'notifications.libraryRemoved',
    text: 'notifications.libraryRemovedText',
  },
  library_too_large: {
    heading: 'notifications.libraryTooLarge',
    text: 'notifications.libraryTooLargeText',
  },
  library_waiting: {
    heading: 'notifications.libraryWaiting',
    text: 'notifications.libraryWaitingText',
  },
  storage_almost_full: {
    heading: 'notifications.storageAlmostFull',
    text: 'notifications.storageAlmostFullText',
  },
  storage_request: {
    heading: 'notifications.storageRequest',
    text: 'notifications.storageRequestText',
  },
  storage_request_approved: {
    heading: 'notifications.storageApproved',
    text: 'notifications.storageApprovedText',
  },
  storage_request_declined: {
    heading: 'notifications.storageDeclined',
    text: 'notifications.storageDeclinedText',
  },
  trakt_reconnect: {
    heading: 'notifications.traktReconnect',
    text: 'notifications.traktReconnectText',
  },
};

const isNotice = (
  notification: NotificationItem
): notification is NotificationItem & { type: NoticeType } => notification.type in NOTICE_COPY;

/** Whether it is about the profile's storage. */
export const isStorageNotification = (
  notification: NotificationItem
): notification is NotificationItem & { type: StorageNotificationType } =>
  isNotice(notification) && notification.type !== 'trakt_reconnect';

export interface NotificationCopy {
  heading: string;
  /** The title the notification is about, said before the sentence; null when there is none. */
  title: string | null;
  /** Sentence before the quality badge, e.g. "S1 E6 is now available to watch in". */
  text: string;
  /** Resolution shown on the badge, when known. */
  qualityLabel: string | null;
  /** Release type after the badge, e.g. "Blu-ray (was CAM)". */
  release: string | null;
}

function episodeLabel({ seasonNumber, episodeNumber }: NotificationItem): string | null {
  return seasonNumber != null && episodeNumber != null
    ? `S${seasonNumber} E${episodeNumber}`
    : null;
}

function storageTitle(notification: NotificationItem): string {
  const { title, seasonNumber } = notification;
  const season = seasonNumber != null ? `S${seasonNumber}` : null;
  return [title, episodeLabel(notification) ?? season].filter(Boolean).join(' ');
}

/** How many titles a notification names before counting the others. */
const NAMED_TITLES = 5;

function titleNames({ titles }: NotificationItem): string {
  const names = (titles ?? []).map(({ title, seasonNumber, episodes }) =>
    seasonNumber === null
      ? title
      : t('notifications.cleanedSeason', { title, season: seasonNumber, count: episodes ?? 0 })
  );
  const named = names.slice(0, NAMED_TITLES).join(', ');
  const more = names.length - NAMED_TITLES;
  return more > 0 ? t('notifications.andMore', { titles: named, count: more }) : named;
}

function readyText(notification: NotificationItem): string {
  const { seasonNumber: season, episodeNumber: episode, titles } = notification;
  if (season == null) return t('notifications.readyMovie');
  if (episode != null) return t('notifications.readyEpisode', { season, episode });
  return t('notifications.readySeason', { season, count: titles?.[0]?.episodes ?? 0 });
}

/** Heading and sentence for a notification, from its type rather than its stored message. */
export function notificationCopy(notification: NotificationItem): NotificationCopy {
  if (isNotice(notification)) {
    const { heading, text } = NOTICE_COPY[notification.type];
    return {
      heading: t(heading),
      title: notification.mediaId === null ? null : storageTitle(notification),
      text: t(text, { name: notification.title, titles: titleNames(notification) }),
      qualityLabel: null,
      release: null,
    };
  }
  const { title } = notification;
  if (notification.type === 'library_ready')
    return {
      heading: t('notifications.ready'),
      title,
      text: readyText(notification),
      qualityLabel: null,
      release: null,
    };
  const label = qualityLabel(notification.quality);
  const release = sourceLabel(notification.sourceType);
  const withQuality = (sentence: string) =>
    t(label ? 'notifications.withQuality' : 'notifications.sentence', { sentence });

  if (notification.type === 'movie_quality_upgrade') {
    // Notifications stored before quality was recorded keep their original sentence.
    if (!label && !release)
      return {
        heading: t('notifications.betterQuality'),
        title,
        text: notification.message,
        qualityLabel: null,
        release: null,
      };
    const previous = sourceLabel(notification.previousSourceType);
    const upgrade = [release, previous && t('notifications.was', { previous })]
      .filter(Boolean)
      .join(' ');
    return {
      heading: t('notifications.betterQuality'),
      title,
      // The row puts the title before the sentence: the sentence doesn't repeat it
      text: label ? t('notifications.availableIn') : t('notifications.availableAs'),
      qualityLabel: label,
      release: upgrade || null,
    };
  }

  const episode = notification.mediaType === 'tv' ? episodeLabel(notification) : null;
  if (notification.mediaType === 'tv')
    return {
      heading: t('notifications.newEpisode'),
      title,
      text: withQuality(
        t('notifications.episodeAvailable', { episode: episode ?? t('notifications.aNewEpisode') })
      ),
      qualityLabel: label,
      release: label ? release : null,
    };

  return {
    heading: t('notifications.justAdded'),
    title,
    text: withQuality(t('notifications.nowAvailable')),
    qualityLabel: label,
    release: label ? release : null,
  };
}

/** What a notification plays when opened; null when it names no single episode. */
export function notificationPlayable(notification: NotificationItem): PlayableRef | null {
  if (isNotice(notification) || notification.mediaId === null) return null;
  if (notification.mediaType === 'movie') return { kind: 'movie', mediaId: notification.mediaId };
  if (notification.seasonNumber == null || notification.episodeNumber == null) return null;
  return {
    kind: 'episode',
    showMediaId: notification.mediaId,
    seasonNumber: notification.seasonNumber,
    episodeNumber: notification.episodeNumber,
  };
}
