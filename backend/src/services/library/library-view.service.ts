import { logger } from '@logger';
import type { ClaimRecord } from '@miauwatch/service-contracts';
import { In } from 'typeorm';

import type { Database } from '@database/database';
import { Movie } from '@entities/movie.entity';
import type { ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { TVShow } from '@entities/tvshow.entity';
import { User } from '@entities/user.entity';
import type {
  LibraryItem,
  LibraryPage,
  LibraryShow,
  LibraryStatus,
  LibrarySuggestion,
  LibrarySummary,
  LibraryTotal,
} from '@mytypes/library.types';
import { playableFromKey, type PlayableRef } from '@mytypes/playable.types';
import {
  chargeOf,
  isCharged,
  type ProfileLibraryRepository,
} from '@repositories/profile-library.repository';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

import { clientState, LIBRARY_CLAIM_PREFIX, libraryClaimKey } from './profile-library.service';
import type { StorageRequestsService } from './storage-requests.service';

/** How far downloads are is asked again at most this often, whoever looks. */
const PROGRESS_TTL_MS = 5_000;

/** A title not saved or watched for this long is suggested for removal. */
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
  library: ProfileLibraryRepository;
  mediaLoad: Pick<MediaLoadClientService, 'listClaims' | 'supportsSavedClaims'>;
  requests: Pick<StorageRequestsService, 'open'>;
  now?: () => number;
}

/** A fixed order for equal ones: episodes saved together come in the order they air. */
const compareTitles = ({ playable: left }: Entry, { playable: right }: Entry): number =>
  titleOrder(left).reduce(
    (result, part, index) => result || part - (titleOrder(right)[index] ?? 0),
    0
  );
const titleOrder = (playable: PlayableRef): number[] =>
  playable.kind === 'movie'
    ? [0, playable.mediaId, 0, 0]
    : [1, playable.showMediaId, playable.seasonNumber, playable.episodeNumber];

interface Entry {
  item: ProfileLibraryItem;
  playable: PlayableRef;
  watchedAt: Date | null;
  watched: boolean;
  /** When it was watched to the end, if that was after it was last asked for. */
  finishedAt: Date | null;
}

/** What a profile keeps, with titles and progress, for My storage. */
export class LibraryViewService {
  private progress: { at: number; claims: Promise<Map<string, ClaimRecord>> } | null = null;

  constructor(private readonly options: LibraryViewServiceOptions) {}

  async summary(userId: string): Promise<LibrarySummary | null> {
    const user = await this.options.db.getRepository(User).findOneBy({ id: userId });
    if (!user) return null;
    const [entries, request] = await Promise.all([
      this.entries(userId),
      this.options.requests.open(userId),
    ]);
    const charged = entries.filter(({ item }) => isCharged(item));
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
        bytes: totalOf(episodes.filter(({ item }) => isCharged(item))).bytes,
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
      usedBytes: chargeOf(charged.map(({ item }) => item)),
      quotaBytes: user.storageQuotaBytes ?? null,
      canDownload: user.canDownload ?? true,
      autoDownloadWatchlist: user.autoDownloadWatchlist ?? false,
      available: this.options.mediaLoad.supportsSavedClaims(),
      movies: totalOf(charged.filter(({ playable }) => playable.kind === 'movie')),
      episodes: totalOf(charged.filter(({ playable }) => playable.kind === 'episode')),
      downloading: charged.filter(({ item }) => item.state !== 'ready').length,
      waiting: entries.filter(({ item }) => item.state === 'awaiting_storage').length,
      watched: totalOf(charged.filter(entry => entry.watched)),
      shows: shows.sort((left, right) => left.title.localeCompare(right.title)),
      suggestions: await this.suggestions(charged),
      request,
    };
  }

  /** What the profile finished at least this long ago and still keeps, with names. */
  async finishedBefore(
    userId: string,
    before: Date
  ): Promise<Array<{ item: ProfileLibraryItem; playable: PlayableRef; title: string }>> {
    const entries = (await this.entries(userId)).filter(
      ({ finishedAt }) => finishedAt !== null && finishedAt <= before
    );
    const [movies, shows] = await this.titlesOf(entries);
    return entries.sort(compareTitles).map(({ item, playable }) => ({
      item,
      playable,
      title:
        (playable.kind === 'movie'
          ? movies.get(playable.mediaId)?.title
          : shows.get(playable.showMediaId)?.name) ?? '',
    }));
  }

  /** The movies, and the shows as a whole, that were watched or lie unused; the largest first. */
  private async suggestions(charged: Entry[]): Promise<LibrarySuggestion[]> {
    const unusedBefore = (this.options.now ?? Date.now)() - UNUSED_AFTER_MS;
    const groups = new Map<string, Entry[]>();
    for (const entry of charged) {
      const { playable } = entry;
      const key = playable.kind === 'movie' ? `m:${playable.mediaId}` : `s:${playable.showMediaId}`;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    const reasonOf = (entries: Entry[]): LibrarySuggestion['reason'] | null => {
      if (entries.some(({ item }) => item.state !== 'ready')) return null;
      if (entries.every(({ finishedAt }) => finishedAt)) return 'watched';
      return entries.every(entry => touchedAt(entry) < unusedBefore) ? 'unused' : null;
    };
    const found = [...groups.values()]
      .flatMap(entries => {
        const reason = reasonOf(entries);
        return reason ? [{ entries, reason, bytes: totalOf(entries).bytes }] : [];
      })
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, MAX_SUGGESTIONS);
    const [movies, shows] = await this.titlesOf(found.flatMap(({ entries }) => entries));
    return found.map(({ entries, reason, bytes }) => {
      const { playable } = entries[0];
      const ids = entries.map(({ item }) => item.id);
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
    const matching = (await this.entries(userId)).filter(
      ({ playable, watched }) =>
        (query.kind === undefined || playable.kind === query.kind) &&
        (query.showMediaId === undefined ||
          (playable.kind === 'episode' && playable.showMediaId === query.showMediaId)) &&
        (query.seasonNumber === undefined ||
          (playable.kind === 'episode' && playable.seasonNumber === query.seasonNumber)) &&
        (query.watched === undefined || watched === query.watched)
    );
    const value = ({ item, watchedAt }: Entry): number =>
      query.sort === 'size'
        ? item.chargedBytes
        : query.sort === 'lastWatched'
          ? (watchedAt?.getTime() ?? 0)
          : item.createdAt.getTime();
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
      items: await this.describe(page),
      total: matching.length,
      totalBytes: totalOf(matching.filter(({ item }) => isCharged(item))).bytes,
      nextOffset: end < matching.length ? end : null,
    };
  }

  /** How a movie, or a show's episodes, stand for a profile. */
  async status(
    userId: string,
    title: { kind: 'movie' | 'show'; mediaId: number }
  ): Promise<LibraryStatus> {
    const [user, all] = await Promise.all([
      this.options.db.getRepository(User).findOneBy({ id: userId }),
      this.options.library.findByUser(userId),
    ]);
    const items = all.flatMap(item => {
      const playable = playableFromKey(item.playableKey);
      if (!playable || !clientState(item.state)) return [];
      const matches =
        playable.kind === 'movie'
          ? title.kind === 'movie' && playable.mediaId === title.mediaId
          : title.kind === 'show' && playable.showMediaId === title.mediaId;
      return matches ? [{ item, playable }] : [];
    });
    const progress = await this.progressOf(items);
    return {
      available: this.options.mediaLoad.supportsSavedClaims(),
      canDownload: user?.canDownload ?? false,
      items: items.map(({ item, playable }) => ({
        id: item.id,
        playable,
        origin: item.origin,
        reason: item.stateReason,
        ...stateOf(item, progress),
      })),
    };
  }

  private async progressOf(
    entries: Array<{ item: ProfileLibraryItem }>
  ): Promise<Map<string, ClaimRecord>> {
    return entries.some(({ item }) => item.state === 'downloading') ? this.downloads() : new Map();
  }

  private async entries(userId: string): Promise<Entry[]> {
    const items = (await this.options.library.findByUser(userId)).filter(item =>
      clientState(item.state)
    );
    if (!items.length) return [];
    const progress = await this.options.db.getRepository(Progress).find({
      select: { id: true, playableKey: true, state: true, updatedAt: true },
      where: { userId },
    });
    const byKey = new Map(progress.map(row => [row.playableKey, row]));
    return items.flatMap(item => {
      const playable = playableFromKey(item.playableKey);
      const seen = byKey.get(item.playableKey);
      return playable
        ? [
            {
              item,
              playable,
              watched: seen?.state === 'completed',
              watchedAt: seen?.updatedAt ?? null,
              finishedAt: finishedAt(item, seen),
            },
          ]
        : [];
    });
  }

  private async describe(entries: Entry[]): Promise<LibraryItem[]> {
    const showIds = entries.flatMap(({ playable }) =>
      playable.kind === 'episode' ? [playable.showMediaId] : []
    );
    const [[movies, shows], names, progress] = await Promise.all([
      this.titlesOf(entries),
      this.episodeNames(showIds),
      this.progressOf(entries),
    ]);
    return entries.map(({ item, playable, watched, watchedAt }) => {
      const movie = playable.kind === 'movie' ? movies.get(playable.mediaId) : undefined;
      const show = playable.kind === 'episode' ? shows.get(playable.showMediaId) : undefined;
      return {
        id: item.id,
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
        ...stateOf(item, progress),
        reason: item.stateReason,
        origin: item.origin,
        bytes: item.chargedBytes,
        watched,
        lastWatchedAt: watchedAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
      };
    });
  }

  /** The copies' claims by owner; subtitles repeat a video's, which is the larger file. */
  private downloads(): Promise<Map<string, ClaimRecord>> {
    const { mediaLoad, now = Date.now } = this.options;
    if (!this.progress || now() - this.progress.at > PROGRESS_TTL_MS)
      this.progress = {
        at: now(),
        claims: mediaLoad.listClaims(['saved', 'watchlist'], LIBRARY_CLAIM_PREFIX).then(
          claims => {
            const byOwner = new Map<string, ClaimRecord>();
            for (const claim of claims)
              if ((byOwner.get(claim.ownerKey)?.bytes ?? -1) < (claim.bytes ?? 0))
                byOwner.set(claim.ownerKey, claim);
            return byOwner;
          },
          error => {
            logger.debug('Library', 'Could not read how far downloads are', error);
            return new Map<string, ClaimRecord>();
          }
        ),
      };
    return this.progress.claims;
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

/** A copy as clients are told of it: finished as soon as its claim is, before that is recorded. */
function stateOf(
  item: ProfileLibraryItem,
  progress: Map<string, ClaimRecord>
): Pick<LibraryItem, 'progressPercent' | 'state'> {
  const claim = progress.get(libraryClaimKey(item.id));
  if (item.state === 'ready' || (item.state === 'downloading' && claim?.complete))
    return { state: 'ready', progressPercent: 100 };
  return {
    state: clientState(item.state)!,
    progressPercent:
      item.state === 'downloading' && claim?.bytes
        ? Math.floor((claim.storedBytes / claim.bytes) * 100)
        : null,
  };
}

/** When a copy was watched to the end, if that was after it was last asked for. */
export const finishedAt = (
  { savedAt, createdAt }: Pick<ProfileLibraryItem, 'createdAt' | 'savedAt'>,
  progress: Pick<Progress, 'state' | 'updatedAt'> | undefined
): Date | null =>
  progress?.state === 'completed' && progress.updatedAt >= (savedAt ?? createdAt)
    ? progress.updatedAt
    : null;

const touchedAt = ({ item, watchedAt }: Entry): number =>
  Math.max(
    (item.savedAt ?? item.createdAt).getTime(),
    item.completedAt?.getTime() ?? 0,
    watchedAt?.getTime() ?? 0
  );

const totalOf = (entries: Entry[]): LibraryTotal => ({
  count: entries.length,
  bytes: chargeOf(entries.map(({ item }) => item)),
});
