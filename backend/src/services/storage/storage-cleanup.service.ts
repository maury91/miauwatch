import { logger } from '@logger';
import type { ClaimKind, StorageItem } from '@miauwatch/service-contracts';

import type { ContentSource } from '@entities/content-source.entity';
import type { ConfigService } from '@mytypes/configuration';
import type { ContentSourceRepository } from '@repositories/content-source.repository';
import type { PlaybackGrantRepository } from '@repositories/playback-grant.repository';
import type { ProfileLibraryRepository } from '@repositories/profile-library.repository';
import type {
  TitleDone,
  TitleEngagementRepository,
} from '@repositories/title-engagement.repository';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a duplicate copy waits unused before it is removed, when unset. */
export const DEFAULT_DUPLICATE_DOWNLOAD_GRACE_MS = 3 * DAY_MS;

/** How long a download waits with nobody playing its titles before it is removed, when unset. */
export const DEFAULT_DOWNLOAD_ABANDONED_AFTER_MS = 14 * DAY_MS;

/** How long a download stays once everyone who started it finished it, when unset. */
export const DEFAULT_DOWNLOAD_WATCHED_AFTER_MS = 2 * DAY_MS;

/** How long a download stays once everyone left it barely watched, when unset. */
export const DEFAULT_DOWNLOAD_BARELY_WATCHED_AFTER_MS = 2 * DAY_MS;

/** Over the storage target, a download nobody needs any more waits at most this long unused. */
const OVER_TARGET_UNUSED_MS = DAY_MS;

/** Trimming ends once it frees nothing; this only bounds one that would go on for ever. */
const MAX_TRIM_STEPS = 500;

export interface StorageCleanupServiceOptions {
  contentSources: Pick<ContentSourceRepository, 'findWithMedia'>;
  grants: Pick<PlaybackGrantRepository, 'findLatestBySource'>;
  titleEngagement: Pick<
    TitleEngagementRepository,
    'findDone' | 'findLastPlayed' | 'findWatchlisted'
  >;
  mediaLoadClient: Pick<
    MediaLoadClientService,
    'getInventory' | 'removeStorageWithResult' | 'trimStorage'
  >;
  library: Pick<ProfileLibraryRepository, 'countProfilesBySource'>;
  config: Pick<ConfigService, 'get'>;
}

/** Removals of one cleanup pass. */
export interface CleanupResult {
  removed: number;
  bytes: number;
}

/**
 * When a download's titles were last played, when the download was last granted, and which of
 * its titles are on a watchlist.
 */
export interface DownloadActivity {
  lastPlayed: Map<string, number>;
  lastGranted: Map<number, number>;
  watchlisted: Set<string>;
}

type Copy = { item: StorageItem; source: ContentSource | undefined };

/** The movies and episodes a source holds, keyed `m:<movieId>` / `e:<episodeId>`. */
const titlesOf = (source: ContentSource | undefined): string[] => [
  ...(source?.movies ?? []).map(link => `m:${link.movieId}`),
  ...(source?.episodes ?? []).map(link => `e:${link.episodeId}`),
];

const time = (date: string | null | undefined) => (date ? Date.parse(date) : 0);

/** What a download counts for against the storage limit, as media-load reckons it. */
const chargeOf = (item: StorageItem) => Math.max(item.allocatedBytes, item.reservedBytes);

/**
 * Claims that only ask for the title to be kept (someone watched it, or it is on a watchlist):
 * the copy kept for the title serves them. Any other live claim means the copy is saved, in use
 * or being prepared.
 */
const RETENTION_CLAIMS: readonly ClaimKind[] = ['watched', 'watchlist'];

/**
 * Claims a watched or abandoned download may still have: someone watched it once. A watchlist claim keeps
 * the download, and any other means it is in use or being prepared. A watchlist claim may have
 * gone with a duplicate copy, so the watchlists themselves are read too.
 */
const ABANDONABLE_CLAIMS: readonly ClaimKind[] = ['watched'];

/** Storage media-load can tell is unused: no stream, and no claim outside `allowed`. */
const isIdle = (item: StorageItem, allowed: readonly ClaimKind[]) =>
  // A media-load too old to report how storage is claimed and when it was last used.
  item.claimKinds !== undefined &&
  item.lastActiveAt !== undefined &&
  item.activeStreams === 0 &&
  item.claimKinds.every(kind => allowed.includes(kind));

/**
 * Whether a copy is a complete copy of each title it holds. A complete video of a source holding
 * several titles (a season pack) may not be this title's file, so only a single-title one is.
 */
const coversTitle = (copy: Copy) => copy.item.videoComplete && titlesOf(copy.source).length === 1;

/**
 * The copy of a title to keep, best first: a complete copy of that title alone, then any
 * complete video, then the one played last, then the one used last, then the best ranked.
 */
const byKeeping = (a: Copy, b: Copy): number =>
  Number(coversTitle(b)) - Number(coversTitle(a)) ||
  Number(b.item.videoComplete) - Number(a.item.videoComplete) ||
  (b.source?.lastPlayedOn ?? '').localeCompare(a.source?.lastPlayedOn ?? '') ||
  time(b.item.lastActiveAt) - time(a.item.lastActiveAt) ||
  (b.source?.streamingScore ?? 0) - (a.source?.streamingScore ?? 0) ||
  a.item.sourceId - b.item.sourceId;

/**
 * Removes downloads nobody needs:
 * - duplicates: downloads of a movie or episode that has another, complete, copy. Playback
 *   switching source left each one it tried on disk (one title held five). Each title keeps one
 *   copy, and the others go once nothing has used them for `DUPLICATE_DOWNLOAD_GRACE`.
 * - watched: downloads whose titles everyone who started them finished, `DOWNLOAD_WATCHED_AFTER`
 *   ago.
 * - barely watched: downloads whose titles were tried and left, `DOWNLOAD_BARELY_WATCHED_AFTER`
 *   ago, and that nobody is partway through.
 * - abandoned: downloads whose titles nobody played for `DOWNLOAD_ABANDONED_AFTER`. Watch-once
 *   media has its own, shorter, cleanup.
 * - over the storage target: of the duplicates and those watched, the ones unused for a day, then
 *   what media-load finds least needed (`trimStorage`), only until downloads are back at it.
 * - over a pool's maximum: what media-load finds least needed of that pool.
 */
export class StorageCleanupService {
  private readonly contentSources: StorageCleanupServiceOptions['contentSources'];
  private readonly grants: StorageCleanupServiceOptions['grants'];
  private readonly titleEngagement: StorageCleanupServiceOptions['titleEngagement'];
  private readonly mediaLoadClient: StorageCleanupServiceOptions['mediaLoadClient'];
  private readonly library: StorageCleanupServiceOptions['library'];
  private readonly config: StorageCleanupServiceOptions['config'];

  constructor(options: StorageCleanupServiceOptions) {
    this.contentSources = options.contentSources;
    this.grants = options.grants;
    this.titleEngagement = options.titleEngagement;
    this.mediaLoadClient = options.mediaLoadClient;
    this.library = options.library;
    this.config = options.config;
  }

  /**
   * The sources whose download is a surplus copy, ready to remove: every title they hold has a
   * complete copy kept instead, nothing streams them or claims them beyond keeping the title
   * (`RETENTION_CLAIMS`), and nothing has used them for `graceMs`. Storage from a media-load too
   * old to report its claims and last use is never surplus.
   */
  findSurplusCopies(items: StorageItem[], sources: ContentSource[], graceMs: number, now: number) {
    const sourceById = new Map(sources.map(source => [source.id, source]));
    const copiesByTitle = new Map<string, Copy[]>();
    for (const item of items) {
      const copy = { item, source: sourceById.get(item.sourceId) };
      for (const title of titlesOf(copy.source)) {
        const copies = copiesByTitle.get(title) ?? [];
        copies.push(copy);
        copiesByTitle.set(title, copies);
      }
    }

    const kept = new Set<number>();
    // Titles with a complete copy of their own; the others keep every copy they have.
    const covered = new Set<string>();
    for (const [title, copies] of copiesByTitle) {
      const [keeper] = copies.sort(byKeeping);
      kept.add(keeper!.item.sourceId);
      if (coversTitle(keeper!)) covered.add(title);
    }

    return items
      .filter(item => {
        const titles = titlesOf(sourceById.get(item.sourceId));
        if (!titles.length || kept.has(item.sourceId)) return false;
        if (!titles.every(title => covered.has(title))) return false;
        if (!isIdle(item, RETENTION_CLAIMS)) return false;
        return now - time(item.lastActiveAt) >= graceMs;
      })
      .map(item => item.sourceId);
  }

  /**
   * The sources whose download is abandoned, ready to remove: nobody played any of its titles
   * (any episode of the show, for an episode) or was granted the download for `abandonedMs`,
   * media-load saw no use of it in that time, none of its titles is on a watchlist, and nothing
   * but a past watch claims it.
   */
  findAbandoned(
    items: StorageItem[],
    sources: ContentSource[],
    activity: DownloadActivity,
    abandonedMs: number,
    now: number
  ): number[] {
    const sourceById = new Map(sources.map(source => [source.id, source]));
    const cutoff = now - abandonedMs;
    return items
      .filter(item => {
        const source = sourceById.get(item.sourceId);
        const titles = titlesOf(source);
        if (!titles.length || !isIdle(item, ABANDONABLE_CLAIMS)) return false;
        if (time(item.lastActiveAt) >= cutoff) return false;
        // `lastPlayedOn` is a UTC day: count all of it.
        if (source?.lastPlayedOn && time(source.lastPlayedOn) + DAY_MS >= cutoff) return false;
        if ((activity.lastGranted.get(item.sourceId) ?? 0) >= cutoff) return false;
        if (titles.some(title => activity.watchlisted.has(title))) return false;
        return titles.every(title => (activity.lastPlayed.get(title) ?? 0) < cutoff);
      })
      .map(item => item.sourceId);
  }

  /**
   * The sources whose download viewers are done with (`done`, see `findDone`), ready to remove:
   * every title it holds was finished `watchedMs` ago, and left barely watched `barelyMs` ago if
   * anyone did. Nobody was granted or used the download since, none of its titles is on a
   * watchlist, and nothing but a past watch claims it. A season pack stays until viewers are done
   * with its last episode. `watched` are those everyone finished, `barely` the others.
   */
  findDone(
    items: StorageItem[],
    sources: ContentSource[],
    done: Map<string, TitleDone>,
    { lastGranted, watchlisted }: Pick<DownloadActivity, 'lastGranted' | 'watchlisted'>,
    { watchedMs, barelyMs }: { watchedMs: number; barelyMs: number },
    now: number
  ): { watched: number[]; barely: number[] } {
    const sourceById = new Map(sources.map(source => [source.id, source]));
    const found = { watched: [] as number[], barely: [] as number[] };
    for (const item of items) {
      const titles = titlesOf(sourceById.get(item.sourceId));
      if (!titles.length || !isIdle(item, ABANDONABLE_CLAIMS)) continue;
      if (titles.some(title => watchlisted.has(title) || !done.has(title))) continue;
      const ends = titles.map(title => done.get(title)!);
      const barely = ends.some(({ leftAt }) => leftAt !== null);
      const cutoff = now - (barely ? barelyMs : watchedMs);
      if (time(item.lastActiveAt) >= cutoff) continue;
      if ((lastGranted.get(item.sourceId) ?? 0) >= cutoff) continue;
      const over = ends.every(
        ({ finishedAt, leftAt }) =>
          (finishedAt ?? 0) < now - watchedMs && (leftAt ?? 0) < now - barelyMs
      );
      if (over) found[barely ? 'barely' : 'watched'].push(item.sourceId);
    }
    return found;
  }

  /**
   * Remove surplus copies, then downloads viewers are done with, then abandoned ones; then, while
   * downloads are over the storage target, what is least needed of the rest.
   */
  async cleanup(now = Date.now()): Promise<{
    duplicates: CleanupResult;
    watched: CleanupResult;
    barelyWatched: CleanupResult;
    abandoned: CleanupResult;
    overTarget: CleanupResult;
  }> {
    const none = { removed: 0, bytes: 0 };
    const { items } = await this.mediaLoadClient.getInventory();
    if (!items.length)
      return {
        duplicates: none,
        watched: none,
        barelyWatched: none,
        abandoned: none,
        overTarget: none,
      };
    const sourceIds = items.map(item => item.sourceId);
    const sources = await this.contentSources.findWithMedia(sourceIds);

    const kept = await this.library.countProfilesBySource();

    const graceMs =
      this.config.get('DUPLICATE_DOWNLOAD_GRACE') ?? DEFAULT_DUPLICATE_DOWNLOAD_GRACE_MS;
    const duplicates = await this.remove(
      // A copy a profile keeps may be a surplus one of its title, but it is the one it keeps
      this.findSurplusCopies(items, sources, graceMs, now).filter(id => !kept.has(id)),
      RETENTION_CLAIMS,
      now - graceMs,
      'duplicate'
    );

    const watchedMs =
      this.config.get('DOWNLOAD_WATCHED_AFTER') ?? DEFAULT_DOWNLOAD_WATCHED_AFTER_MS;
    const barelyMs =
      this.config.get('DOWNLOAD_BARELY_WATCHED_AFTER') ?? DEFAULT_DOWNLOAD_BARELY_WATCHED_AFTER_MS;
    const abandonedMs =
      this.config.get('DOWNLOAD_ABANDONED_AFTER') ?? DEFAULT_DOWNLOAD_ABANDONED_AFTER_MS;
    // A copy being kept has no claim until its download starts
    const left = items.filter(
      item => !duplicates.ids.has(item.sourceId) && !kept.has(item.sourceId)
    );
    const titles = [...new Set(sources.flatMap(titlesOf))];
    const [done, lastPlayed, lastGranted, watchlisted] = await Promise.all([
      this.titleEngagement.findDone(titles, now),
      this.titleEngagement.findLastPlayed(titles),
      this.grants.findLatestBySource(sourceIds),
      this.titleEngagement.findWatchlisted(titles),
    ]);
    const over = this.findDone(
      left,
      sources,
      done,
      { lastGranted, watchlisted },
      { watchedMs, barelyMs },
      now
    );
    const watched = await this.remove(over.watched, ABANDONABLE_CLAIMS, now - watchedMs, 'watched');
    const barelyWatched = await this.remove(
      over.barely,
      ABANDONABLE_CLAIMS,
      now - barelyMs,
      'barely watched'
    );
    const abandoned = await this.remove(
      this.findAbandoned(
        left.filter(
          item => !watched.ids.has(item.sourceId) && !barelyWatched.ids.has(item.sourceId)
        ),
        sources,
        { lastPlayed, lastGranted, watchlisted },
        abandonedMs,
        now
      ),
      ABANDONABLE_CLAIMS,
      now - abandonedMs,
      'abandoned'
    );
    const overTarget = await this.trimToTarget(
      over =>
        this.findEarly(
          over.filter(item => !kept.has(item.sourceId)),
          sources,
          done,
          { lastGranted, watchlisted },
          {
            graceMs: Math.min(graceMs, OVER_TARGET_UNUSED_MS),
            watchedMs: Math.min(watchedMs, OVER_TARGET_UNUSED_MS),
            barelyMs: Math.min(barelyMs, OVER_TARGET_UNUSED_MS),
          },
          now
        ),
      now
    );

    return {
      duplicates: { removed: duplicates.removed, bytes: duplicates.bytes },
      watched: { removed: watched.removed, bytes: watched.bytes },
      barelyWatched: { removed: barelyWatched.removed, bytes: barelyWatched.bytes },
      abandoned: { removed: abandoned.removed, bytes: abandoned.bytes },
      overTarget,
    };
  }

  /** Downloads that would go anyway once their wait is over, the one unused longest first. */
  private findEarly(
    items: StorageItem[],
    sources: ContentSource[],
    done: Map<string, TitleDone>,
    activity: Pick<DownloadActivity, 'lastGranted' | 'watchlisted'>,
    waits: { graceMs: number; watchedMs: number; barelyMs: number },
    now: number
  ): StorageItem[] {
    const surplus = new Set(this.findSurplusCopies(items, sources, waits.graceMs, now));
    const over = this.findDone(items, sources, done, activity, waits, now);
    const early = new Set([...surplus, ...over.watched, ...over.barely]);
    return items
      .filter(item => early.has(item.sourceId))
      .sort((a, b) => time(a.lastActiveAt) - time(b.lastActiveAt));
  }

  /**
   * While downloads are over the storage target: `early` ones, then media-load's least needed,
   * which also brings pools over their maximum back to it, whatever room there is.
   */
  private async trimToTarget(
    early: (items: StorageItem[]) => StorageItem[],
    now: number
  ): Promise<CleanupResult> {
    const unusedSince = now - OVER_TARGET_UNUSED_MS;
    // Read again: what went above made room already
    const { items, chargedBytes, storageTargetBytes } = await this.mediaLoadClient.getInventory();
    if (storageTargetBytes === undefined) return { removed: 0, bytes: 0 };

    let missing = chargedBytes - storageTargetBytes;
    const going: number[] = [];
    for (const item of missing > 0 ? early(items) : []) {
      if (missing <= 0) break;
      going.push(item.sourceId);
      missing -= chargeOf(item);
    }
    const { removed, bytes } = await this.remove(
      going,
      // Duplicates may be on a watchlist, as their title's kept copy serves it
      RETENTION_CLAIMS,
      unusedSince,
      'no longer needed'
    );

    let trimmed = 0;
    for (let step = 0; step < MAX_TRIM_STEPS; step++) {
      const freed = await this.mediaLoadClient.trimStorage(new Date(unusedSince));
      if (!freed) break;
      trimmed += freed;
    }
    if (trimmed) {
      logger.info(
        'StorageCleanup',
        `Downloads were over the storage target or a pool's maximum: removed the least needed (${Math.round(trimmed / 1024 ** 2)} MiB)`
      );
    }
    return { removed, bytes: bytes + trimmed };
  }

  /**
   * Remove the sources' storage. The inventory may be old by now: media-load refuses storage
   * that started playing, took a claim outside `allowClaims` or was used after `unusedSince`
   * since.
   */
  private async remove(
    sourceIds: number[],
    allowClaims: readonly ClaimKind[],
    unusedSince: number,
    what: string
  ) {
    const ids = new Set<number>();
    let bytes = 0;
    const since = new Date(unusedSince).toISOString();
    for (const sourceId of sourceIds) {
      const result = await this.mediaLoadClient.removeStorageWithResult(sourceId, {
        allowClaims: [...allowClaims],
        unusedSince: since,
      });
      if (result.status !== 'removed') continue;
      ids.add(sourceId);
      bytes += result.bytes;
    }
    if (ids.size) {
      logger.info(
        'StorageCleanup',
        `Removed ${ids.size} ${what} downloads (${Math.round(bytes / 1024 ** 2)} MiB)`
      );
    }
    return { ids, removed: ids.size, bytes };
  }
}
