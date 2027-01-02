import { logger } from '@logger';
import { type EntityManager, In } from 'typeorm';

import type { Database } from '@database/database';
import type { ContentSource } from '@entities/content-source.entity';
import type { ProfileLibraryItem } from '@entities/profile-library.entity';
import { CHARGED_STATES, type LibraryState } from '@entities/profile-library.entity';
import { User, UserRole } from '@entities/user.entity';
import { HttpError } from '@errors/http.error';
import type { LibraryItemState, LibraryRemoval } from '@mytypes/library.types';
import { playableFromKey, type PlayableRef } from '@mytypes/playable.types';
import type { ContentSourceRepository } from '@repositories/content-source.repository';
import {
  isCharged,
  isListed,
  type LibraryFile,
  type ProfileLibraryRepository,
  type Reservation,
  type ReservationRequest,
} from '@repositories/profile-library.repository';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';
import type { PlaybackTarget } from '@services/playback/playback-target';

import type { StorageNoticesService } from './storage-notices.service';
import type { UserStorageService } from './user-storage.service';

/** Owner keys of watchlist downloads' claims start with this; the profile and the copy follow. */
export const LIBRARY_CLAIM_PREFIX = 'library:';
export const libraryClaimKey = ({ id, userId }: Pick<ProfileLibraryItem, 'id' | 'userId'>) =>
  `${LIBRARY_CLAIM_PREFIX}${userId}:${id}`;

export interface ProfileLibraryServiceOptions {
  db: Pick<Database, 'getRepository'>;
  library: ProfileLibraryRepository;
  storage: Pick<UserStorageService, 'available' | 'changed' | 'holdings' | 'roomOf'>;
  sources: Pick<ContentSourceRepository, 'findById'>;
  mediaLoad: Pick<
    MediaLoadClientService,
    'isFileComplete' | 'predownload' | 'releaseClaims' | 'resolveLayout'
  >;
  notices: Pick<StorageNoticesService, 'removedByAdministrator' | 'usageChanged'>;
  /** Space was freed or granted: copies that wait may start. */
  onRoom: () => void;
  /** Asks for the background download of a movie on a watchlist. */
  downloadMovie: (mediaId: number) => void;
  now?: () => number;
}

/** media-load has no room for the file, or for one more it can't evict. */
export const isNoRoom = (error: unknown): boolean =>
  error instanceof Error && /insufficient .* capacity/i.test(error.message);

/** The source turned out not to hold the file: asking again changes nothing. */
const isFileGone = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === 'source_file_unavailable';

/** What came of claiming a copy's file. */
type StartOutcome = 'no_room' | 'no_source' | 'paused' | 'removed' | 'started';

/** Whether a title is still to be downloaded for a profile; see `automaticNeed`. */
type AutomaticNeed = 'downloading' | 'kept' | 'waiting' | 'wanted';

function needOf(state: LibraryState | undefined): AutomaticNeed {
  switch (state) {
    case undefined:
    case 'failed':
    // Being let go: a new copy takes its place
    case 'removing':
      return 'wanted';
    case 'reserved':
    case 'downloading':
      return 'downloading';
    case 'awaiting_storage':
      return 'waiting';
    default:
      return 'kept';
  }
}

/** The states a client is told of; the rest are the server's own. */
export function clientState(state: LibraryState): LibraryItemState | null {
  if (state === 'reserved') return 'downloading';
  return state === 'removing' || state === 'declined' ? null : state;
}

/**
 * What each profile's watchlist downloads, and letting go of anything held for a profile. A
 * download is recorded and charged here first, then claimed in media-load; `LibraryReconciler`
 * finishes what a crash or an unreachable service left between the two.
 */
export class ProfileLibraryService {
  private readonly now: () => number;

  constructor(private readonly options: ProfileLibraryServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** What keeping a target charges; null when its size isn't known. */
  async fileOf({ source, filePath }: PlaybackTarget): Promise<LibraryFile | null> {
    const layout = await this.options.mediaLoad.resolveLayout(source);
    const bytes = layout.files.find(file => file.path === filePath)?.length ?? 0;
    return bytes > 0 ? { sourceId: source.id, filePath, bytes } : null;
  }

  /** Charge a download to its profile, if there is room for it. */
  async reserve(
    request: Omit<ReservationRequest, 'holdings' | 'maxBytes' | 'target'>
  ): Promise<Reservation> {
    const { library, storage } = this.options;
    const [holdings, room] = await Promise.all([
      storage.holdings(),
      storage.roomOf(request.userId),
    ]);
    return library.reserve({ ...request, holdings, ...room }, new Date(this.now()));
  }

  /* ---------- claims ---------- */

  /**
   * Claim a reserved copy's file, which downloads it. No room puts the copy back to waiting; any
   * other failure is thrown, leaving it reserved for the reconciler. So is a copy claimed while
   * the network is cut off (`paused`): nothing would download it once the network is back.
   */
  async start(item: ProfileLibraryItem, target: PlaybackTarget): Promise<StartOutcome> {
    try {
      return await this.claim(item, target);
    } finally {
      this.options.storage.changed();
    }
  }

  private async claim(item: ProfileLibraryItem, target: PlaybackTarget): Promise<StartOutcome> {
    const { library, mediaLoad } = this.options;
    const ownerKey = libraryClaimKey(item);
    try {
      if (!(await mediaLoad.predownload(target, { kind: 'watchlist', ownerKey, ttlMs: null }))) {
        if (await library.transition(item.id, CHARGED_STATES, 'reserved')) return 'paused';
        // Removed meanwhile, as below
        await mediaLoad.releaseClaims(target.source.id, ownerKey);
        return 'removed';
      }
    } catch (error) {
      const noRoom = isNoRoom(error);
      if (!noRoom && !isFileGone(error)) throw error;
      await library.transition(item.id, CHARGED_STATES, noRoom ? 'awaiting_storage' : 'failed', {
        stateReason: noRoom ? 'disk' : 'no_source',
      });
      // Admission may have recorded the claim before it was refused
      await mediaLoad.releaseClaims(target.source.id, ownerKey);
      return noRoom ? 'no_room' : 'no_source';
    }
    const complete = await mediaLoad
      .isFileComplete(target.source.id, target.filePath)
      .catch(() => false);
    const started = await library.transition(
      item.id,
      CHARGED_STATES,
      complete ? 'ready' : 'downloading',
      { completedAt: complete ? (item.completedAt ?? new Date(this.now())) : null }
    );
    // Removed meanwhile: that release may have come before this claim
    if (!started) {
      await mediaLoad.releaseClaims(target.source.id, ownerKey);
      return 'removed';
    }
    return 'started';
  }

  /** `start` for a stored copy, whose source is read back; a missing one fails it. */
  async restart(item: ProfileLibraryItem): Promise<StartOutcome> {
    const target = await this.storedTarget(item);
    if (target) return this.start(item, target);
    await this.options.library.transition(item.id, CHARGED_STATES, 'failed', {
      stateReason: 'no_source',
    });
    return 'no_source';
  }

  async storedTarget(item: ProfileLibraryItem): Promise<PlaybackTarget | null> {
    if (item.sourceId === null || item.filePath === null) return null;
    const source: ContentSource | null = await this.options.sources.findById(item.sourceId);
    if (!source || source.hasVideo === false) return null;
    return {
      source,
      filePath: item.filePath,
      matchKind: item.playableKind === 'movie' ? 'movie' : 'single',
    };
  }

  /* ---------- watchlist downloads ---------- */

  /** Of the profiles with a title on their watchlist, those it downloads by itself for. */
  async automaticProfiles(userIds: string[]): Promise<string[]> {
    if (!userIds.length) return [];
    const users = await this.options.db.getRepository(User).find({
      select: { id: true },
      where: {
        id: In(userIds),
        status: 'active',
        canDownload: true,
        autoDownloadWatchlist: true,
      },
    });
    return users.map(user => user.id);
  }

  /**
   * Whether a title is still to be downloaded for any of these profiles: `kept` when each has it
   * (or turned it down), `downloading` when one is on its way, `waiting` when they wait for room.
   */
  async automaticNeed(playable: PlayableRef, userIds: string[]): Promise<AutomaticNeed> {
    const needs = new Set((await this.automaticNeeds(playable, userIds)).values());
    return (['wanted', 'downloading', 'waiting'] as const).find(need => needs.has(need)) ?? 'kept';
  }

  /** The same for each of these profiles. */
  async automaticNeeds(
    playable: PlayableRef,
    userIds: string[]
  ): Promise<Map<string, AutomaticNeed>> {
    const items = await this.options.library.findByPlayable(playable, userIds);
    const states = new Map(items.map(item => [item.userId, item.state]));
    return new Map(userIds.map(userId => [userId, needOf(states.get(userId))]));
  }

  /** Download a title once for the profiles that want it, charging each. */
  async keepAutomatically(
    playable: PlayableRef,
    userIds: string[],
    target: PlaybackTarget,
    complete: boolean
  ): Promise<Exclude<StartOutcome, 'removed'> | 'size_unknown' | 'waiting'> {
    const file = await this.fileOf(target);
    if (!file) return 'size_unknown';
    let outcome: Exclude<StartOutcome, 'removed'> | 'waiting' = 'waiting';
    for (const userId of userIds) {
      const reservation = await this.reserve({ userId, playable, file: { ...file, complete } });
      if (reservation.status !== 'reserved') continue;
      const start = await this.start(reservation.item, target);
      if (start !== 'removed' && outcome !== 'started') outcome = start;
      await this.options.notices.usageChanged(userId);
    }
    return outcome;
  }

  /** A title left a profile's watchlist: what the watchlist downloaded goes with it. */
  async watchlistRemoved(
    userId: string,
    mediaType: 'movie' | 'tv',
    mediaId: number
  ): Promise<void> {
    const prefix = mediaType === 'movie' ? `m:${mediaId}` : `e:${mediaId}:`;
    const items = (await this.options.library.findByUser(userId)).filter(item =>
      mediaType === 'movie' ? item.playableKey === prefix : item.playableKey.startsWith(prefix)
    );
    await this.removeItems(items, { automatic: true });
  }

  /**
   * Automatic downloads were turned on or off, or allowed again. On, the watchlist's movies are
   * looked for (shows are scanned anyway); off, the downloads still waiting are forgotten.
   */
  async automaticChanged(userId: string): Promise<void> {
    if ((await this.automaticProfiles([userId])).length) {
      const keys = (await this.options.library.findWatchlistKeys()).get(userId) ?? [];
      for (const key of keys) {
        const playable = playableFromKey(key);
        if (playable?.kind === 'movie') this.options.downloadMovie(playable.mediaId);
      }
      this.options.onRoom();
      return;
    }
    const user = await this.options.db.getRepository(User).findOneBy({ id: userId });
    if (user?.autoDownloadWatchlist) return;
    const items = (await this.options.library.findByUser(userId)).filter(
      ({ state }) => state === 'awaiting_storage'
    );
    await this.removeItems(items, { automatic: true });
  }

  /* ---------- removing ---------- */

  /**
   * Stop holding titles for a profile, whatever they were held for; `dryRun` only says what that
   * would do. The files stay while someone else holds them.
   */
  async remove(
    userId: string,
    playableKeys: string[],
    { dryRun = false, role = UserRole.USER }: { dryRun?: boolean; role?: UserRole } = {}
  ): Promise<LibraryRemoval> {
    const { library, storage } = this.options;
    const chosen = new Set(playableKeys);
    const [holdings, rows] = await Promise.all([storage.holdings(), library.findByUser(userId)]);
    const found = new Set(
      [...holdings.ofUser(userId), ...rows.filter(row => clientState(row.state))]
        .map(({ playableKey: key }) => key)
        .filter(key => chosen.has(key))
    );
    // Not "nothing to remove": what is held for it can't be told, or let go
    if (!holdings.known && found.size < chosen.size)
      throw new HttpError(503, 'The download service does not answer');
    const { bytes, soleBytes } = holdings.freedBy(userId, found);
    if (!dryRun) await this.stopKeeping(userId, [...found]);
    return {
      items: found.size,
      recoveredBytes: bytes,
      // Only administrators: it tells whether someone else holds the title
      ...(role === UserRole.ADMIN ? { reclaimableBytes: soleBytes } : {}),
    };
  }

  /**
   * Let titles go; those still on the profile's watchlist are remembered as declined. `stillGoing`
   * is asked last, as they go, for those that still should. Returns the titles let go.
   */
  async stopKeeping(
    userId: string,
    playableKeys: string[],
    stillGoing?: (keys: string[], em: EntityManager) => Promise<string[]>
  ): Promise<string[]> {
    if (!playableKeys.length) return [];
    const { library, mediaLoad, storage, notices, onRoom } = this.options;
    const keys = [...new Set(playableKeys)];
    const [holdings, watchlists] = await Promise.all([
      storage.holdings(),
      library.findWatchlistKeys(),
    ]);
    const listed = keys.filter(key => isListed({ userId, playableKey: key }, watchlists));
    const gone = await library.letGo(
      userId,
      keys,
      new Set(listed),
      stillGoing,
      new Date(this.now())
    );
    if (!gone.keys.length) return [];
    const chosen = new Set(gone.keys);
    await this.releaseItems(gone.items);
    try {
      const claims = new Map(
        holdings
          .ofUser(userId)
          .filter(hold => chosen.has(hold.playableKey) && hold.origin !== 'watchlist')
          .map(({ sourceId, ownerKey }) => [`${sourceId}|${ownerKey}`, { sourceId, ownerKey }])
      );
      for (const { sourceId, ownerKey } of claims.values())
        if (ownerKey) await mediaLoad.releaseClaims(sourceId, ownerKey);
    } finally {
      storage.changed();
    }
    await notices.usageChanged(userId);
    onRoom();
    return gone.keys;
  }

  /**
   * Free the profile's space at once, then let media-load's files go. What the watchlist would
   * download again is remembered as declined, unless this clears up after the watchlist
   * (`automatic`).
   */
  async removeItems(
    items: ProfileLibraryItem[],
    { automatic = false }: { automatic?: boolean } = {}
  ): Promise<void> {
    if (!items.length) return;
    const { library, storage } = this.options;
    const ids = (list: ProfileLibraryItem[]) => list.map(item => item.id);
    const watchlists = automatic
      ? new Map<string, Set<string>>()
      : await library.findWatchlistKeys();
    const going = [
      ...(await library.markRemoved(
        ids(items.filter(item => isListed(item, watchlists))),
        'declined'
      )),
      ...(await library.markRemoved(
        ids(items.filter(item => !isListed(item, watchlists))),
        'removing'
      )),
    ];
    await this.releaseItems(going);
    storage.changed();
    for (const userId of new Set(going.map(item => item.userId)))
      await this.options.notices.usageChanged(userId);
    if (going.some(isCharged)) this.options.onRoom();
  }

  /** Let the files of copies go that are no longer charged; the reconciler finishes the others. */
  private async releaseItems(items: ProfileLibraryItem[]): Promise<void> {
    for (const item of items) {
      try {
        await this.release(item);
        await this.options.library.deleteRemoved(item.id);
      } catch (error) {
        logger.warn('Library', `Could not let ${item.id} go yet; trying again later`, error);
      }
    }
  }

  async release(item: Pick<ProfileLibraryItem, 'id' | 'sourceId' | 'userId'>): Promise<void> {
    if (item.sourceId !== null)
      await this.options.mediaLoad.releaseClaims(item.sourceId, libraryClaimKey(item));
  }

  /** Release everything held for a profile, before it is erased. */
  async releaseAll(userId: string): Promise<void> {
    const { library, mediaLoad, storage } = this.options;
    for (const item of await library.findByUser(userId)) await this.release(item);
    storage.changed();
    const holdings = await storage.holdings();
    if (!holdings.known && storage.available())
      throw new Error('media-load could not say what the profile holds');
    for (const { sourceId, ownerKey } of holdings.ofUser(userId))
      if (ownerKey) await mediaLoad.releaseClaims(sourceId, ownerKey);
    storage.changed();
  }

  /** An administrator deleted a source's files: no watchlist has them any more, and is told. */
  async sourceRemoved(sourceId: number): Promise<number> {
    const items = await this.options.library.findBySource(sourceId);
    await this.removeItems(items);
    this.options.storage.changed();
    for (const item of items) await this.options.notices.removedByAdministrator(item);
    return new Set(items.map(item => item.userId)).size;
  }
}
