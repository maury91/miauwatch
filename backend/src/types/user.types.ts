import type { UserRole, UserStatus } from '@entities/user.entity';
import type { MaxVideoQuality } from '@services/playback/source-filters';

import type { AvatarLook } from './avatar.types';
import type { LanguagePreferences, LanguagePreferencesUpdate } from './language-preferences.types';
import type { LibraryCleanupDays } from './library.types';
import type { NotificationChoices } from './notification.types';

export type {
  AvatarLook,
  LanguagePreferences,
  LanguagePreferencesUpdate,
  MaxVideoQuality,
  UserRole,
  UserStatus,
};

/** The playback preferences saved one by one; the languages are saved together. */
export type PlaybackPreferences = Pick<
  UserDto,
  | 'autoDownloadWatchlist'
  | 'autoplayNext'
  | 'dualSourceOffer'
  | 'libraryCleanupDays'
  | 'maxBitrateKbps'
  | 'maxVideoQuality'
  | 'showSourceStats'
  | 'watchOnce'
>;

/** What a client changes: any of the preferences, and any of the notification choices. */
export type PreferenceChanges = Partial<PlaybackPreferences> & {
  notifications?: Partial<NotificationChoices>;
};

/** A user as the API and the services see it; never carries credentials. */
export interface UserDto {
  id: string;
  email: string;
  displayName: string | null;
  role: UserRole;
  avatar: AvatarLook | null;
  /**
   * Changes whenever a new avatar image is saved; null when the profile has no image. For TV apps
   * from before devices drew the pictures themselves.
   */
  avatarVersion: number | null;
  languagePreferences: LanguagePreferences;
  watchOnce: boolean;
  /** Show the playing source's live peers and speeds in the player; off unless turned on. */
  showSourceStats: boolean;
  /** Offer a better picture from another release with this one's audio, synced; on by default. */
  dualSourceOffer: boolean;
  /** Play the next episode by itself when one ends, after its countdown; on by default. */
  autoplayNext: boolean;
  /** Download what is on the watchlist by itself, within the profile's storage. */
  autoDownloadWatchlist: boolean;
  /** Stop keeping what was watched, this many days later; null keeps it. */
  libraryCleanupDays: LibraryCleanupDays | null;
  /** What the profile is told about. */
  notifications: NotificationChoices;
  /** The highest picture class sources are chosen within; null for any. */
  maxVideoQuality: MaxVideoQuality | null;
  /** The highest average bitrate sources are chosen within; null keeps the device's own. */
  maxBitrateKbps: number | null;
}
