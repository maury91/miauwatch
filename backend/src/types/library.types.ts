import type {
  LibraryOrigin,
  LibraryState,
  LibraryStateReason,
} from '@entities/profile-library.entity';

import type { PlayableRef } from './playable.types';

export type { LibraryOrigin, LibraryState, LibraryStateReason };

/** After how many days what a profile watched may stop being kept. */
export const LIBRARY_CLEANUP_DAYS = [7, 14, 30] as const;
export type LibraryCleanupDays = (typeof LIBRARY_CLEANUP_DAYS)[number];

/** What a client sees of a copy's state; the others are the server's own. */
export type LibraryItemState = Extract<
  LibraryState,
  'awaiting_storage' | 'downloading' | 'failed' | 'ready'
>;

/** One movie or episode the profile keeps, or is waiting to. */
export interface LibraryItem {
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
  /** What it takes from the quota; what it would take while it waits. */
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
  requestedBytes: number;
  message: string | null;
  createdAt: string;
}

/** A kept movie or show the profile may not need any more. */
export interface LibrarySuggestion {
  kind: 'movie' | 'show';
  mediaId: number;
  title: string;
  poster: string | null;
  /** Everything kept of it was watched, or none of it was touched for a long time. */
  reason: 'unused' | 'watched';
  /** The copies to remove: one, or a show's episodes. */
  ids: string[];
  bytes: number;
}

export interface LibrarySummary {
  usedBytes: number;
  /** Null is unlimited. */
  quotaBytes: number | null;
  /** Whether an administrator lets the profile keep titles. */
  canDownload: boolean;
  autoDownloadWatchlist: boolean;
  /** False while the download service can't keep titles (it is older, or unreachable). */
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

/** What to keep: a title, or every aired episode of a season or show. */
export type LibraryTarget =
  | PlayableRef
  | { kind: 'season'; showMediaId: number; seasonNumber: number }
  | { kind: 'show'; showMediaId: number };

export type SaveRefusal =
  | 'no_room'
  | 'no_source'
  | 'permission'
  | 'quota'
  | 'size_unknown'
  | 'unavailable';

/**
 * - `saved`: that many titles are now kept, `alreadySaved` ones included;
 * - `confirm`: several episodes, nothing saved yet; ask before saving the ones that fit;
 * - `refused`: nothing was saved. `missingBytes` is how much space it lacks (`quota`).
 */
export type SaveResult =
  | {
      status: 'confirm';
      /** Aired episodes. */
      total: number;
      alreadySaved: number;
      /** Those the watchlist downloaded, which saving keeps for good. */
      automatic: number;
      /** Episodes without a source to download. */
      unavailable: number;
      /** Episodes that can be saved, and what they add to the usage. */
      fits: number;
      fitsBytes: number;
      /** What every episode found would add. */
      bytes: number;
      missingBytes: number;
    }
  | { status: 'refused'; reason: SaveRefusal; missingBytes: number | null }
  | { status: 'saved'; saved: number };

/** What removing titles does, or did. */
export interface LibraryRemoval {
  items: number;
  /** What the profile's usage goes down by. */
  recoveredBytes: number;
  /** For administrators: what no other profile keeps, and can be deleted when room is needed. */
  reclaimableBytes?: number;
}

/** How the titles of a movie or show stand, for its page. */
export interface LibraryStatus {
  available: boolean;
  canDownload: boolean;
  items: Array<
    Pick<LibraryItem, 'id' | 'origin' | 'playable' | 'progressPercent' | 'reason' | 'state'>
  >;
}
