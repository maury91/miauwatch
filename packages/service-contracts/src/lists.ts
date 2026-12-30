import { call, contract } from '@miauwatch/contract';

export type ListScope = 'public' | 'personal';

export interface ListServiceDefinition {
  id: string;
  slug: string;
  name: string;
  description: string;
  provider: string;
  scope: ListScope;
  requiresConnection: boolean;
  rank?: number;
}

export interface ListServiceDefinitionsPage {
  results: ListServiceDefinition[];
  page: number;
  pageSize: number;
  totalPages: number;
  totalItems: number;
}

/** At least one id is present. */
export interface ExternalMediaIds {
  trakt?: number;
  tmdb?: number;
  imdb?: string;
}

export interface ExternalMediaRef {
  mediaType: 'movie' | 'tv';
  ids: ExternalMediaIds;
}

export interface ListItem {
  key: string;
  rank: number;
  media: ExternalMediaRef;
}

export interface ListServicePage {
  listId: string;
  page: number;
  totalPages: number;
  totalItems: number;
  items: ListItem[];
}

export interface ProviderAuthorization {
  authorizationId: string;
  verificationUrl: string;
  userCode: string;
  /** ISO date-time. */
  expiresAt: string;
  interval: number;
}

export interface ProviderAssociation {
  connected: boolean;
  provider: string;
  accountId: string | null;
  username: string | null;
  /** Absent before 2.2, as are the fields below. */
  state?: ProviderConnectionState;
  /** When something was last exchanged with the provider, as an ISO date-time; null if never. */
  lastSuccessAt?: string | null;
  /** Only while connected. */
  settings?: TraktSettings;
}

/**
 * How a connection does. `error`: the provider has been failing for a while, and is tried again.
 * `needs_reconnect`: it refuses the tokens, and isn't asked any more. `moved`: another user took
 * the account over, so this one is not connected; `username` still names the account.
 */
export type ProviderConnectionState = 'error' | 'moved' | 'needs_reconnect' | 'ok';

/** What a connected user exchanges with Trakt. */
export interface TraktSettings {
  /** Send what the user watches. */
  scrobble: boolean;
  /** Import the watched history and paused titles. */
  syncHistory: boolean;
  /** Exchange watchlist changes. */
  syncWatchlist: boolean;
}

/** A connection as the backend looks after it. */
export interface TraktConnectionSummary {
  subjectId: string;
  /** Since when the user has to connect again, as an ISO date-time; null while that isn't so. */
  lostAt: string | null;
  syncWatchlist: boolean;
  /** Whether `traktPlays` has any. */
  hasPlays: boolean;
  /** Whether the history is about to be read from Trakt, or is being read. */
  importing: boolean;
}

/** A play in the user's Trakt history. */
export interface TraktPlay {
  /** Its number, by which it is acknowledged; later ones are higher. */
  seq: number;
  /** Trakt's history id. */
  id: string;
  playable: PlaybackRef;
  /** ISO date-time. For a play sent from here, when it was reported here. */
  watchedAt: string;
  /** Whether it was sent from here, rather than found in the history. */
  sent: boolean;
}

export interface WatchlistRef {
  mediaType: 'movie' | 'tv';
  mediaId: number;
}

export type ConnectionResult =
  | { state: 'pending' }
  | { state: 'connected'; association: ProviderAssociation }
  /** Another user has this account: `moveTraktConnection` decides, within ten minutes. Since 2.2. */
  | { state: 'in_use'; username: string }
  | { state: 'denied' | 'expired' | 'invalid' };

export interface ListStatusDetails {
  provider: string;
  connectedAccounts: number;
  cachedLists: number;
}

export type PlaybackRef =
  | { kind: 'movie'; mediaId: number }
  | { kind: 'episode'; showMediaId: number; seasonNumber: number; episodeNumber: number };

/** `positionSeconds` never exceeds `durationSeconds`. */
export interface PlaybackProgress {
  playable: PlaybackRef;
  positionSeconds: number;
  durationSeconds: number;
  state: 'playing' | 'paused' | 'completed';
}

export interface PlaybackEntry extends PlaybackProgress {
  /** ISO date-time with offset. */
  updatedAt: string;
  nextEpisode?: true;
}

/** `nothing_to_sync`: the user only sends, and nothing is waiting. */
export type TraktSyncAnswer = 'not_connected' | 'nothing_to_sync' | 'started' | 'too_soon';

/** Most definitions a popular-lists page returns. */
export const MAX_POPULAR_PAGE_SIZE = 20;

export const lists = contract('lists', '2.2', {
  definitions: call<{ subjectId?: string }, ListServiceDefinition[]>(),
  popularDefinitions: call<
    { page: number; limit: number },
    ListServiceDefinitionsPage,
    'bad_request'
  >(),
  /** `background`: nobody waits for this page, so requests someone waits for go first. */
  page: call<
    { listId: string; page: number; subjectId?: string; background?: boolean },
    ListServicePage,
    'not_found'
  >(),

  beginTraktConnection: call<{ subjectId: string }, ProviderAuthorization>(),
  /**
   * `settings`: the caller knows the user's settings and can answer `in_use` (since 2.2). For one
   * that doesn't say so it is as before: an account another user has is taken over at once, and
   * everything is exchanged.
   */
  checkTraktConnection: call<
    { subjectId: string; authorizationId: string; settings?: boolean },
    ConnectionResult
  >(),
  traktAssociation: call<{ subjectId: string }, ProviderAssociation>(),
  disconnectTrakt: call<{ subjectId: string }, void>(),
  /** Answers `in_use`: takes the account over from the other user, or drops the new sign-in. */
  moveTraktConnection: call<
    { subjectId: string; authorizationId: string; accept: boolean },
    ConnectionResult
  >({ since: 2 }),
  /** Changes the settings given; without a connection nothing changes. */
  updateTraktSettings: call<
    { subjectId: string; settings: Partial<TraktSettings> },
    ProviderAssociation
  >({ since: 2 }),
  /** Import and export at once, instead of when it is next due; at most once a minute. */
  syncTrakt: call<{ subjectId: string }, TraktSyncAnswer>({ since: 2 }),

  /** Every connection but those of suspended users, and the users who lost theirs. */
  traktConnections: call<void, TraktConnectionSummary[]>({ since: 2 }),
  /** The oldest plays not acknowledged yet, of those numbered above `after`. */
  traktPlays: call<{ subjectId: string; after: number; limit: number }, TraktPlay[]>({ since: 2 }),
  /** These plays are recorded, and not returned again. */
  acknowledgeTraktPlays: call<{ subjectId: string; seqs: number[] }, void>({ since: 2 }),
  /**
   * The user's whole Trakt watchlist, read now, and what it held when last acknowledged (null if
   * never). Null when it isn't to be synchronized, or changed while it was read.
   */
  traktWatchlist: call<
    { subjectId: string },
    { items: WatchlistRef[]; previous: WatchlistRef[] | null; revision: string } | null
  >({ since: 2 }),
  /**
   * To call right before taking over the items of that revision, with the titles about to be
   * removed. Should the rest fail, they are still in the next `previous`, except one Trakt has
   * again by then, which is new. False when the revision no longer stands, and nothing of it may be taken over.
   */
  claimTraktWatchlist: call<
    { subjectId: string; revision: string; removing: WatchlistRef[] },
    boolean
  >({ since: 2 }),
  /** The items of that revision were taken over; ignored when something was changed since. */
  acknowledgeTraktWatchlist: call<{ subjectId: string; revision: string }, void>({ since: 2 }),

  /**
   * The users nothing is exchanged with the provider for (blocked profiles); replaces the
   * previous list. Their connections and pending exports are kept. Since 2.1.
   */
  setSuspendedSubjects: call<{ subjectIds: string[] }, void>({ since: 1, ungated: true }),

  /**
   * Erases everything kept for a user, their provider tokens included. The provider is also asked to
   * revoke those tokens, as a best effort: this succeeds even when it refuses or is unavailable.
   * Works before the service is configured, and is safe to repeat. Since 2.1.
   */
  purgeSubject: call<{ subjectId: string }, void>({ since: 1, ungated: true }),

  /** Queues the update for export; resolves whether an account is connected and wants it. */
  syncPlayback: call<{ subjectId: string; progress: PlaybackProgress }, boolean>(),
  playback: call<{ subjectId: string }, PlaybackEntry[]>(),
  /**
   * Resolves false when the user has no connected account or keeps the watchlists apart. Also when
   * the change can't be sent now (a refused connection, a suspended user): it is kept until it can.
   */
  syncWatchlist: call<
    { subjectId: string; mediaType: 'movie' | 'tv'; mediaId: number; operation: 'add' | 'remove' },
    boolean
  >(),
});

export type Lists = typeof lists;
