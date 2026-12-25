import { z } from 'zod';

export const subtitleSearchRequestSchema = z
  .object({
    streamingKey: z.string().min(10).max(256),
    language: z.string().regex(/^[a-z]{2,3}$/i),
    /** Ignored: searches list SDH tracks with the others. Accepted from older clients. */
    hearingImpaired: z.boolean().optional(),
    refresh: z.boolean().default(false),
    localOnly: z.boolean().optional(),
  })
  .strict();

export type SubtitleSearchRequest = z.infer<typeof subtitleSearchRequestSchema>;

export const subtitleTranslationRequestSchema = z
  .object({
    streamingKey: z.string().min(10).max(256),
    candidateId: z.string().regex(/^ai_[a-z]{2}_[A-Za-z0-9_-]{8,128}$/),
    /** The playhead, in seconds. */
    position: z
      .number()
      .min(0)
      .max(7 * 24 * 3600),
    /** The viewer chose this track: translate what is missing. Stored text only otherwise. */
    generate: z.boolean().default(false),
  })
  .strict();

export type SubtitleTranslationRequest = z.infer<typeof subtitleTranslationRequestSchema>;

/** An AI track around a position: its translated cues, and how far each stretch is. */
export interface SubtitleTranslationResponse {
  cues: Array<{ start: number; end: number; text: string }>;
  /** Stretches with dialogue. `idle` ones are translated only once asked for. */
  ranges: Array<{ start: number; end: number; status: 'failed' | 'idle' | 'pending' | 'ready' }>;
  /**
   * Why nothing new is translated although it was asked for: the OpenRouter account, the monthly
   * spending limit, or the provider being unavailable.
   */
  paused: 'account' | 'budget' | 'unavailable' | null;
}

export interface SubtitleCandidateDto {
  id: string;
  /** `ai`: a machine translation, read from `translations` as it is made. */
  provider: 'ai' | 'embedded' | 'http-source' | 'opensubtitles' | 'torrent';
  fileId: number | string;
  language: string;
  languageLabel: string;
  release: string;
  hearingImpaired: boolean;
  trusted: boolean;
  match: 'file' | 'release' | 'title';
  /** Filename similarity from 0 to 100, or null when the video filename is unavailable. */
  filenameSimilarity: number | null;
  /** The release carries fonts for this track; its dialogue font may be fetched. */
  embeddedFonts?: boolean;
  /** ASS/SSA: `?format=ass` returns the track as-is for a full renderer. */
  styled?: boolean;
}

/** Fonts attached to a styled track; each is fetched from `fonts/:id`. */
export interface SubtitleFontListResponse {
  fonts: Array<{ id: number; names: string[] }>;
}

export interface SubtitleSearchResponse {
  configured: boolean;
  available: boolean;
  /** OpenSubtitles answered for the language: only then can it be said to have nothing. */
  searchedOnline: boolean;
  candidates: SubtitleCandidateDto[];
}
