import type {
  LibraryItem,
  LibraryPage,
  LibrarySuggestion,
  LibrarySummary,
} from '@miauwatch/backend';

const GIB = 1024 ** 3;

const item = (id: number, overrides: Partial<LibraryItem>): LibraryItem => ({
  id: `4f6b5f0e-0000-4000-8000-00000000000${id}`,
  playable: { kind: 'movie', mediaId: id },
  title: 'Example Film',
  episodeName: null,
  year: '2024',
  poster: null,
  state: 'ready',
  reason: null,
  origin: 'manual',
  bytes: 8 * GIB,
  progressPercent: 100,
  watched: false,
  lastWatchedAt: null,
  createdAt: '2026-12-20T10:00:00.000Z',
  ...overrides,
});

/** A title in every state. */
export const libraryItems = (): LibraryItem[] => [
  item(1, { title: 'The Housemaid', watched: true, lastWatchedAt: '2026-12-21T20:00:00.000Z' }),
  item(2, {
    title: 'The End of Oak Street',
    episodeName: 'Pilot',
    year: null,
    playable: { kind: 'episode', showMediaId: 20, seasonNumber: 1, episodeNumber: 1 },
    state: 'downloading',
    progressPercent: 42,
    bytes: 2 * GIB,
  }),
  item(3, {
    title: 'Obsession',
    state: 'awaiting_storage',
    reason: 'quota',
    origin: 'watchlist',
    progressPercent: null,
  }),
  item(4, { title: 'Coyote vs. Acme', state: 'failed', reason: 'no_source' }),
];

export const libraryPage = (items = libraryItems()): LibraryPage => ({
  items,
  total: items.length,
  totalBytes: items.reduce((sum, { bytes }) => sum + bytes, 0),
  nextOffset: null,
});

/** A watched movie, and a show nobody watched for long. */
export const librarySuggestions = (): LibrarySuggestion[] => [
  {
    kind: 'movie',
    mediaId: 1,
    title: 'The Housemaid',
    poster: null,
    reason: 'watched',
    ids: [libraryItems()[0]!.id],
    bytes: 8 * GIB,
  },
  {
    kind: 'show',
    mediaId: 20,
    title: 'The End of Oak Street',
    poster: null,
    reason: 'unused',
    ids: [libraryItems()[1]!.id],
    bytes: 2 * GIB,
  },
];

export const librarySummary = (overrides: Partial<LibrarySummary> = {}): LibrarySummary => ({
  usedBytes: 24 * GIB,
  quotaBytes: 25 * GIB,
  canDownload: true,
  autoDownloadWatchlist: true,
  available: true,
  movies: { count: 2, bytes: 22 * GIB },
  episodes: { count: 1, bytes: 2 * GIB },
  downloading: 1,
  waiting: 1,
  watched: { count: 1, bytes: 8 * GIB },
  shows: [
    { mediaId: 20, title: 'The End of Oak Street', episodes: 1, bytes: 2 * GIB, seasons: [1] },
  ],
  suggestions: [],
  request: null,
  ...overrides,
});
