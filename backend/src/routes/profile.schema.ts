import { z } from 'zod';

import { LIBRARY_CLEANUP_DAYS } from '@mytypes/library.types';
import { NOTIFICATION_TOPICS } from '@mytypes/notification.types';
import { MAX_VIDEO_QUALITIES } from '@services/playback/source-filters';

const MAX_AVATAR_OPTIONS = 40;

/**
 * A Plushie look. Only the shape is checked (short option names and values), so new `@miauwatch/plushies`
 * options keep working without a backend change.
 */
export const avatarLookSchema = z
  .record(
    z.string().regex(/^[a-zA-Z]{1,32}$/),
    z.union([
      z.boolean(),
      z.number().finite().min(-1000).max(1000),
      z
        .string()
        .max(32)
        .regex(/^[#a-zA-Z0-9]*$/),
    ])
  )
  .refine(look => Object.keys(look).length <= MAX_AVATAR_OPTIONS, {
    message: `At most ${MAX_AVATAR_OPTIONS} avatar options`,
  });

/** Bytes a profile may keep on the server; 0 keeps nothing. */
export const storageQuotaSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const displayNameSchema = z.string().trim().min(1).max(40);

export const watchOnceSchema = z.object({ watchOnce: z.boolean() }).strict();

export const showSourceStatsSchema = z.object({ showSourceStats: z.boolean() }).strict();
export const dualSourceOfferSchema = z.object({ dualSourceOffer: z.boolean() }).strict();
/** The viewer's playback limits; null removes one. */
export const playbackLimitsSchema = z
  .object({
    maxVideoQuality: z.enum(MAX_VIDEO_QUALITIES).nullable(),
    maxBitrateKbps: z.number().int().min(500).max(1_000_000).nullable(),
  })
  .partial()
  .strict();

/** Any of the playback preferences; those left out stay as they are. */
export const playbackPreferencesSchema = playbackLimitsSchema
  .extend({
    autoDownloadWatchlist: z.boolean().optional(),
    autoplayNext: z.boolean().optional(),
    dualSourceOffer: z.boolean().optional(),
    /** Stop keeping what was watched, this many days later; null keeps it. */
    libraryCleanupDays: z.literal(LIBRARY_CLEANUP_DAYS).nullable().optional(),
    /** The topics given; the others stay as they are. */
    notifications: z.partialRecord(z.enum(NOTIFICATION_TOPICS), z.boolean()).optional(),
    showSourceStats: z.boolean().optional(),
    watchOnce: z.boolean().optional(),
  })
  .strict();

export const updateProfileSchema = z.object({
  displayName: displayNameSchema.optional(),
  // Not null: every profile keeps a look (generated when it had none).
  avatar: avatarLookSchema.optional(),
});

const languageCode = z.string().regex(/^[a-z]{2,3}$/);
const audioLanguage = z.union([languageCode, z.literal('original')]);

/** A profile's languages; null follows the device (anime: the movies and TV shows choice). */
export const languagePreferencesSchema = z
  .object({
    interface: languageCode.nullable(),
    audio: z
      .object({ default: audioLanguage.nullable(), anime: audioLanguage.nullable() })
      .strict(),
    subtitles: z
      .object({ default: languageCode.nullable(), anime: languageCode.nullable() })
      .strict(),
    // Optional: clients from before the setting leave it out, keeping the stored choice
    autoSubtitles: z.boolean().optional(),
  })
  .strict();
