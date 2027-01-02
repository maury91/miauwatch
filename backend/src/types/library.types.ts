import type { LibraryState, LibraryStateReason } from '@entities/profile-library.entity';

import type { PlayableRef } from './playable.types';

export type { LibraryState, LibraryStateReason };

/** Why a title is there: it was watched, comes next, or is on the watchlist. */
export type LibraryOrigin = 'next' | 'watched' | 'watchlist';

/** After how many days what a profile watched may stop being kept. */
export const LIBRARY_CLEANUP_DAYS = [7, 14, 30] as const;
export type LibraryCleanupDays = (typeof LIBRARY_CLEANUP_DAYS)[number];

/** What a client sees of a copy's state; the others are the server's own. */
export type LibraryItemState = Extract<
  LibraryState,
  'awaiting_storage' | 'downloading' | 'failed' | 'ready'
>;

/** One movie or episode that is there for the profile, or is waiting to be. */
export interface LibraryItem {
  /** The title's playable key. */
  id: string;
  playable: PlayableRef;
  /** The movie's title or the show's name. */
  title: string;
  /** The episode's name; null for a movie, or when it has none. */
  episodeName: string | null;
  /** The movie's year. */
  year: string | null;
  poster: string | null;
  state: LibraryItemState;
  reason: LibraryStateReason | null;
  origin: LibraryOrigin;
  /** What it takes from the limit, the profile's part of a shared file; its size while it waits. */
  bytes: number;
  /** How much of it is downloaded, 0–100; null when that isn't known. */
  progressPercent: number | null;
  watched: boolean;
  lastWatchedAt: string | null;
  createdAt: string;
}

export interface LibraryPage {
  items: LibraryItem[];
  /** Of the items matching the filters. */
  total: number;
  totalBytes: number;
  /** Pass as `offset` for the next page; null on the last. */
  nextOffset: number | null;
}

export interface LibraryShow {
  mediaId: number;
  title: string;
  episodes: number;
  bytes: number;
  seasons: number[];
}

export interface LibraryTotal {
  count: number;
  bytes: number;
}

/** A profile's open request for more storage. */
export interface OpenStorageRequest {
  id: string;
  message: string | null;
  createdAt: string;
}

/** A movie or show the profile may not need any more. */
export interface LibrarySuggestion {
  kind: 'movie' | 'show';
  mediaId: number;
  title: string;
  poster: string | null;
  /** Everything kept of it was watched, or none of it was touched for a long time. */
  reason: 'unused' | 'watched';
  /** The titles to remove: one, or a show's episodes. */
  ids: string[];
  bytes: number;
}

export interface LibrarySummary {
  usedBytes: number;
  /** The limited space the profile shares with others, who aren't named; null without a limit. */
  shared: { usedBytes: number; maxBytes: number } | null;
  /** Whether an administrator lets the profile download its watchlist. */
  canDownload: boolean;
  autoDownloadWatchlist: boolean;
  /** False while the download service can't say what is there (it is older, or unreachable). */
  available: boolean;
  movies: LibraryTotal;
  episodes: LibraryTotal;
  downloading: number;
  waiting: number;
  /** Of what is kept, what the profile finished watching. */
  watched: LibraryTotal;
  shows: LibraryShow[];
  /** What could be removed, the largest first; only the first few. */
  suggestions: LibrarySuggestion[];
  request: OpenStorageRequest | null;
}

/** What removing titles does, or did. */
export interface LibraryRemoval {
  items: number;
  /** What the profile's usage goes down by. */
  recoveredBytes: number;
  /** For administrators: what no other profile keeps, and can be deleted when room is needed. */
  reclaimableBytes?: number;
}
