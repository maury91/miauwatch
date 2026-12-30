/**
 * What a profile can be told about, each turned on or off in My profile. Answers to something the
 * profile asked for, and what became of titles it kept, are always told.
 */
export const NOTIFICATION_TOPICS = [
  'betterQuality',
  'library',
  'newEpisodes',
  'storage',
  'storageRequests',
  'trakt',
] as const;
export type NotificationTopic = (typeof NOTIFICATION_TOPICS)[number];
export type NotificationChoices = Record<NotificationTopic, boolean>;

/** A movie, or episodes of a season, in a notification about several titles. */
export interface NotifiedTitle {
  title: string;
  /** Null for a movie. */
  seasonNumber: number | null;
  /** How many episodes; null for a movie. */
  episodes: number | null;
}
