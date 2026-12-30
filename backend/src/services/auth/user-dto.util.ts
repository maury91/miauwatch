import type { User } from '@entities/user.entity';
import { withDefaultLanguagePreferences } from '@mytypes/language-preferences.types';
import { NOTIFICATION_TOPICS, type NotificationChoices } from '@mytypes/notification.types';
import type { UserDto } from '@mytypes/user.types';

/** The user fields a client may see. */
export function toUserDto(
  user: Partial<
    Pick<
      User,
      | 'autoDownloadWatchlist'
      | 'autoplayNext'
      | 'dualSourceOffer'
      | 'languagePreferences'
      | 'libraryCleanupDays'
      | 'maxBitrateKbps'
      | 'maxVideoQuality'
      | 'mutedNotifications'
      | 'showSourceStats'
      | 'watchOnce'
    >
  > &
    Pick<User, 'avatar' | 'avatarRenderedAt' | 'displayName' | 'email' | 'id' | 'role'>
): UserDto {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    avatar: user.avatar ?? null,
    avatarVersion: user.avatarRenderedAt ? new Date(user.avatarRenderedAt).getTime() : null,
    languagePreferences: withDefaultLanguagePreferences(user.languagePreferences),
    watchOnce: user.watchOnce ?? false,
    showSourceStats: user.showSourceStats ?? false,
    dualSourceOffer: user.dualSourceOffer ?? true,
    autoplayNext: user.autoplayNext ?? true,
    autoDownloadWatchlist: user.autoDownloadWatchlist ?? false,
    libraryCleanupDays: user.libraryCleanupDays ?? null,
    notifications: Object.fromEntries(
      NOTIFICATION_TOPICS.map(topic => [topic, !user.mutedNotifications?.includes(topic)])
    ) as NotificationChoices,
    maxVideoQuality: user.maxVideoQuality ?? null,
    maxBitrateKbps: user.maxBitrateKbps ?? null,
  };
}
