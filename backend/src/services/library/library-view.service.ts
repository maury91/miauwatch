import { In } from 'typeorm';

import type { Database } from '@database/database';
import { Movie } from '@entities/movie.entity';
import type { ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { TVShow } from '@entities/tvshow.entity';
import { User } from '@entities/user.entity';
import type {
  LibraryItem,
  LibraryOrigin,
  LibraryPage,
  LibraryShow,
  LibrarySuggestion,
  LibrarySummary,
  LibraryTotal,
} from '@mytypes/library.types';
import { playableFromKey, type PlayableRef } from '@mytypes/playable.types';
import type { ProfileLibraryRepository } from '@repositories/profile-library.repository';

import { clientState } from './profile-library.service';
import type { StorageRequestsService } from './storage-requests.service';
import type { Hold, StorageHoldings, UserStorageService } from './user-storage.service';

/** A title not added or watched for this long is suggested for removal. */
const UNUSED_AFTER_MS = 60 * 24 * 60 * 60 * 1000;
const MAX_SUGGESTIONS = 5;

export interface LibraryQuery {
  kind?: 'episode' | 'movie';
  showMediaId?: number;
  seasonNumber?: number;
  watched?: boolean;
  sort: 'added' | 'lastWatched' | 'size';
  order: 'asc' | 'desc';
  offset: number;
  limit: number;
}

export interface LibraryViewServiceOptions {
  db: Pick<Database, 'getRepository'>;
  library: Pick<ProfileLibraryRepository, 'findByUser'>;
  storage: Pick<UserStorageService, 'available' | 'holdings' | 'sharedSpace'>;
  requests: Pick<StorageRequestsService, 'open'>;
  now?: () => number;
}

/** A fixed order for equal ones: episodes added together come in the order they air. */
const compareTitles = ({ playable: left }: Entry, { playable: right }: Entry): number =>
  titleOrder(left).reduce(
    (result, part, index) => result || part - (titleOrder(right)[index] ?? 0),
    0
  );
const titleOrder = (playable: PlayableRef): number[] =>
  playable.kind === 'movie'
    ? [0, playable.mediaId, 0, 0]
    : [1, playable.showMediaId, playable.seasonNumber, playable.episodeNumber];

/** A title with everything held for the profile because of it. */
interface Entry {
  key: string;
  playable: PlayableRef;
  /** Empty while it waits, or failed. */
  holds: Hold[];
  /** Its watchlist download, if it has one. */
  item: ProfileLibraryItem | null;
  origin: LibraryOrigin;
  addedAt: Date;
  watchedAt: Date | null;
  watched: boolean;
  /** When it was watched to the end, if that was after it was last added. */
  finishedAt: Date | null;
}

interface Kept {
  entries: Entry[];
  holdings: StorageHoldings;
}

/** Strongest first: a title may be there for several reasons. */
const ORIGINS: readonly LibraryOrigin[] = ['watchlist', 'watched', 'next'];

const isHeld = ({ holds }: Entry): boolean => holds.length > 0;

/** What is on the server for a profile, with titles and progress, for My storage. */
export class LibraryViewService {
  constructor(private readonly options: LibraryViewServiceOptions) {}

  async summary(userId: string): Promise<LibrarySummary | null> {
    const user = await this.options.db.getRepository(User).findOneBy({ id: userId });
    if (!user) return null;
    const { storage, requests } = this.options;
    const [{ entries, holdings }, request, shared] = await Promise.all([
      this.kept(userId),
      requests.open(userId),
      storage.sharedSpace(userId),
    ]);
    const held = entries.filter(isHeld);
    const totalOf = (of: Entry[]) => total(of, holdings, userId);
    const byShow = new Map<number, Entry[]>();
    for (const entry of entries) {
      if (entry.playable.kind !== 'episode') continue;
      const { showMediaId } = entry.playable;
      byShow.set(showMediaId, [...(byShow.get(showMediaId) ?? []), entry]);
    }
    const names = await this.shows([...byShow.keys()]);
    const shows = [...byShow].map(
      ([mediaId, episodes]): LibraryShow => ({
        mediaId,
        title: names.get(mediaId)?.name ?? `#${mediaId}`,
        episodes: episodes.length,
        bytes: totalOf(episodes).bytes,
        seasons: [
          ...new Set(
            episodes.map(({ playable }) =>
              playable.kind === 'episode' ? playable.seasonNumber : 0
            )
          ),
        ].sort((left, right) => left - right),
      })
    );
    return {
      usedBytes: holdings.usage(userId),
      shared,
      canDownload: user.canDownload ?? true,
      autoDownloadWatchlist: user.autoDownloadWatchlist ?? false,
      available: storage.available() && holdings.known,
      movies: totalOf(held.filter(({ playable }) => playable.kind === 'movie')),
      episodes: totalOf(held.filter(({ playable }) => playable.kind === 'episode')),
      downloading: held.filter(entry => stateOf(entry).state !== 'ready').length,
      waiting: entries.filter(entry => stateOf(entry).state === 'awaiting_storage').length,
      watched: totalOf(held.filter(entry => entry.watched)),
      shows: shows.sort((left, right) => left.title.localeCompare(right.title)),
      suggestions: await this.suggestions(held, holdings, userId),
      request,
    };
  }

  /** What the profile finished at least this long ago and is still there, with names. */
  async finishedBefore(
    userId: string,
    before: Date
  ): Promise<Array<{ key: string; playable: PlayableRef; title: string }>> {
    const entries = (await this.kept(userId)).entries.filter(
      ({ finishedAt }) => finishedAt !== null && finishedAt <= before
    );
    const [movies, shows] = await this.titlesOf(entries);
    return entries.sort(compareTitles).map(({ key, playable }) => ({
      key,
      playable,
      title:
        (playable.kind === 'movie'
          ? movies.get(playable.mediaId)?.title
          : shows.get(playable.showMediaId)?.name) ?? '',
    }));
  }

  /** The movies, and the shows as a whole, that were watched or lie unused; the largest first. */
  private async suggestions(
    held: Entry[],
    holdings: StorageHoldings,
    userId: string
  ): Promise<LibrarySuggestion[]> {
    const unusedBefore = (this.options.now ?? Date.now)() - UNUSED_AFTER_MS;
    const groups = new Map<string, Entry[]>();
    for (const entry of held) {
      const { playable } = entry;
      const key = playable.kind === 'movie' ? `m:${playable.mediaId}` : `s:${playable.showMediaId}`;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    const reasonOf = (entries: Entry[]): LibrarySuggestion['reason'] | null => {
      if (entries.some(entry => stateOf(entry).state !== 'ready')) return null;
      if (entries.every(({ finishedAt }) => finishedAt)) return 'watched';
      return entries.every(entry => touchedAt(entry) < unusedBefore) ? 'unused' : null;
    };
    const found = [...groups.values()]
      .flatMap(entries => {
        const reason = reasonOf(entries);
        return reason ? [{ entries, reason, bytes: total(entries, holdings, userId).bytes }] : [];
      })
      // What a higher pool has too takes none of the profile's space
      .filter(({ bytes }) => bytes > 0)
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, MAX_SUGGESTIONS);
    const [movies, shows] = await this.titlesOf(found.flatMap(({ entries }) => entries));
    return found.map(({ entries, reason, bytes }) => {
      const { playable } = entries[0];
      const ids = entries.map(({ key }) => key);
      if (playable.kind === 'movie') {
        const movie = movies.get(playable.mediaId);
        return {
          kind: 'movie',
          mediaId: playable.mediaId,
          title: movie?.title ?? `#${playable.mediaId}`,
          poster: movie?.poster || null,
          reason,
          ids,
          bytes,
        };
      }
      const show = shows.get(playable.showMediaId);
      return {
        kind: 'show',
        mediaId: playable.showMediaId,
        title: show?.name ?? `#${playable.showMediaId}`,
        poster: show?.poster || null,
        reason,
        ids,
        bytes,
      };
    });
  }

  async list(userId: string, query: LibraryQuery): Promise<LibraryPage> {
    const { entries, holdings } = await this.kept(userId);
    const matching = entries.filter(
      ({ playable, watched }) =>
        (query.kind === undefined || playable.kind === query.kind) &&
        (query.showMediaId === undefined ||
          (playable.kind === 'episode' && playable.showMediaId === query.showMediaId)) &&
        (query.seasonNumber === undefined ||
          (playable.kind === 'episode' && playable.seasonNumber === query.seasonNumber)) &&
        (query.watched === undefined || watched === query.watched)
    );
    const value = (entry: Entry): number =>
      query.sort === 'size'
        ? sizeOf(entry, holdings, userId)
        : query.sort === 'lastWatched'
          ? (entry.watchedAt?.getTime() ?? 0)
          : entry.addedAt.getTime();
    const direction = query.order === 'asc' ? 1 : -1;
    // What was never watched has no place in that order: last, either way
    const unplaced = ({ watchedAt }: Entry) => (query.sort === 'lastWatched' && !watchedAt ? 1 : 0);
    matching.sort(
      (left, right) =>
        unplaced(left) - unplaced(right) ||
        direction * (value(left) - value(right)) ||
        compareTitles(left, right)
    );
    const page = matching.slice(query.offset, query.offset + query.limit);
    const end = query.offset + page.length;
    return {
      items: await this.describe(page, holdings, userId),
      total: matching.length,
      totalBytes: total(matching, holdings, userId).bytes,
      nextOffset: end < matching.length ? end : null,
    };
  }

  private async kept(userId: string): Promise<Kept> {
    const { db, library, storage } = this.options;
    const [holdings, rows, progress] = await Promise.all([
      storage.holdings(),
      library.findByUser(userId),
      db.getRepository(Progress).find({
        select: { id: true, playableKey: true, state: true, updatedAt: true },
        where: { userId },
      }),
    ]);
    const items = new Map(
      rows.filter(row => clientState(row.state)).map(row => [row.playableKey, row])
    );
    const holds = new Map<string, Hold[]>();
    for (const hold of holdings.ofUser(userId)) {
      // Let go since the holdings were read
      if (hold.origin === 'watchlist' && !items.has(hold.playableKey)) continue;
      holds.set(hold.playableKey, [...(holds.get(hold.playableKey) ?? []), hold]);
    }
    const seen = new Map(progress.map(row => [row.playableKey, row]));
    const entries = [...new Set([...items.keys(), ...holds.keys()])].flatMap((key): Entry[] => {
      const playable = playableFromKey(key);
      if (!playable) return [];
      const item = items.get(key) ?? null;
      const own = holds.get(key) ?? [];
      const last = seen.get(key);
      const added = [...own.map(hold => hold.createdAt), ...(item ? [item.createdAt] : [])];
      const addedAt = new Date(Math.max(...added.map(date => date.getTime())));
      const watched = last?.state === 'completed';
      return [
        {
          key,
          playable,
          holds: own,
          item,
          origin: item
            ? 'watchlist'
            : ORIGINS.find(origin => own.some(hold => hold.origin === origin))!,
          addedAt,
          watched,
          watchedAt: last?.updatedAt ?? null,
          finishedAt: watched && last.updatedAt >= addedAt ? last.updatedAt : null,
        },
      ];
    });
    return { entries, holdings };
  }

  private async describe(
    entries: Entry[],
    holdings: StorageHoldings,
    userId: string
  ): Promise<LibraryItem[]> {
    const showIds = entries.flatMap(({ playable }) =>
      playable.kind === 'episode' ? [playable.showMediaId] : []
    );
    const [[movies, shows], names] = await Promise.all([
      this.titlesOf(entries),
      this.episodeNames(showIds),
    ]);
    return entries.map(entry => {
      const { playable, watched, watchedAt } = entry;
      const movie = playable.kind === 'movie' ? movies.get(playable.mediaId) : undefined;
      const show = playable.kind === 'episode' ? shows.get(playable.showMediaId) : undefined;
      return {
        id: entry.key,
        playable,
        title: movie?.title ?? show?.name ?? '',
        episodeName:
          playable.kind === 'episode'
            ? (names.get(
                `${playable.showMediaId}:${playable.seasonNumber}:${playable.episodeNumber}`
              ) ?? null)
            : null,
        year: movie?.releaseDate?.slice(0, 4) || null,
        poster: movie?.poster || show?.poster || null,
        ...stateOf(entry),
        origin: entry.origin,
        bytes: sizeOf(entry, holdings, userId),
        watched,
        lastWatchedAt: watchedAt?.toISOString() ?? null,
        createdAt: entry.addedAt.toISOString(),
      };
    });
  }

  private titlesOf(entries: Entry[]): Promise<[Map<number, Movie>, Map<number, TVShow>]> {
    const ids = (kind: PlayableRef['kind']) =>
      entries.flatMap(({ playable }) =>
        playable.kind !== kind
          ? []
          : [playable.kind === 'movie' ? playable.mediaId : playable.showMediaId]
      );
    return Promise.all([this.movies(ids('movie')), this.shows(ids('episode'))]);
  }

  private async movies(mediaIds: number[]): Promise<Map<number, Movie>> {
    if (!mediaIds.length) return new Map();
    const movies = await this.options.db.getRepository(Movie).find({
      select: { id: true, mediaId: true, title: true, poster: true, releaseDate: true },
      where: { mediaId: In([...new Set(mediaIds)]) },
    });
    return new Map(movies.map(movie => [movie.mediaId, movie]));
  }

  private async shows(mediaIds: number[]): Promise<Map<number, TVShow>> {
    if (!mediaIds.length) return new Map();
    const shows = await this.options.db.getRepository(TVShow).find({
      select: { id: true, mediaId: true, name: true, poster: true },
      where: { mediaId: In([...new Set(mediaIds)]) },
    });
    return new Map(shows.map(show => [show.mediaId, show]));
  }

  private async episodeNames(showMediaIds: number[]): Promise<Map<string, string>> {
    if (!showMediaIds.length) return new Map();
    const rows: Array<{ show: number; season: number; episode: number; name: string }> =
      await this.options.db.getRepository(TVShow).query(
        `SELECT t.tmdbId AS show, s.seasonNumber AS season, e.episodeNumber AS episode, e.name AS name
         FROM tv_show t JOIN season s ON s.tvShowId = t.id JOIN episode e ON e.seasonId = s.id
         WHERE t.tmdbId IN (SELECT value FROM json_each(?))`,
        [JSON.stringify([...new Set(showMediaIds)])]
      );
    return new Map(
      rows.flatMap(row =>
        row.name ? [[`${row.show}:${row.season}:${row.episode}`, row.name] as const] : []
      )
    );
  }
}

/** How a title stands: what is there says so before what was recorded of its download. */
function stateOf({
  holds,
  item,
}: Entry): Pick<LibraryItem, 'progressPercent' | 'reason' | 'state'> {
  const claimed = holds.filter(hold => hold.ownerKey !== null);
  if (claimed.some(hold => hold.complete) && claimed.every(hold => hold.complete))
    return { state: 'ready', progressPercent: 100, reason: null };
  if (claimed.length) {
    const sum = (bytes: (hold: Hold) => number) =>
      claimed.reduce((result, hold) => result + bytes(hold), 0);
    const size = sum(hold => hold.bytes);
    return {
      state: 'downloading',
      progressPercent: size ? Math.floor((sum(hold => hold.storedBytes) / size) * 100) : null,
      reason: null,
    };
  }
  const state = (item && clientState(item.state)) ?? 'downloading';
  return {
    state,
    progressPercent: state === 'ready' ? 100 : null,
    reason: item?.stateReason ?? null,
  };
}

/** What a title counts for, or its size while nothing is there yet. */
const sizeOf = (entry: Entry, holdings: StorageHoldings, userId: string): number =>
  isHeld(entry) ? holdings.shareOf(userId, entry.holds) : (entry.item?.chargedBytes ?? 0);

const touchedAt = ({ addedAt, item, watchedAt }: Entry): number =>
  Math.max(addedAt.getTime(), item?.completedAt?.getTime() ?? 0, watchedAt?.getTime() ?? 0);

const total = (entries: Entry[], holdings: StorageHoldings, userId: string): LibraryTotal => ({
  count: entries.length,
  bytes: holdings.shareOf(
    userId,
    entries.flatMap(({ holds }) => holds)
  ),
});
