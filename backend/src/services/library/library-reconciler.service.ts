import { logger } from '@logger';
import type { ClaimRecord } from '@miauwatch/service-contracts';
import { In } from 'typeorm';

import type { Database } from '@database/database';
import { CHARGED_STATES, type ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { User } from '@entities/user.entity';
import { playableFromKey } from '@mytypes/playable.types';
import {
  DISK_RETRY_MS,
  isCharged,
  isListed,
  type ProfileLibraryRepository,
} from '@repositories/profile-library.repository';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

import {
  LIBRARY_CLAIM_PREFIX,
  libraryClaimKey,
  type ProfileLibraryService,
} from './profile-library.service';
import type { StorageNoticesService } from './storage-notices.service';
import type { UserStorageService } from './user-storage.service';

/** A claim nobody recorded is left this long, so one being started isn't undone. */
const ORPHAN_AFTER_MS = 60 * 60 * 1000;
/** A copy just reserved is still being started by whoever reserved it. */
const STARTING_MS = 5 * 60 * 1000;
/** Owner keys of watchlist downloads from before profiles had libraries. */
const LEGACY_MOVIE_CLAIM = /^watchlist:movie:(\d+)$/;
/** The owner key of a copy's claim from before it named the profile. */
const formerClaimKey = ({ id }: ProfileLibraryItem) => `${LIBRARY_CLAIM_PREFIX}${id}`;

export interface LibraryReconcilerOptions {
  db: Pick<Database, 'getRepository'>;
  library: ProfileLibraryRepository;
  service: Pick<
    ProfileLibraryService,
    | 'automaticProfiles'
    | 'release'
    | 'removeItems'
    | 'reserve'
    | 'restart'
    | 'start'
    | 'storedTarget'
  >;
  storage: Pick<UserStorageService, 'available' | 'changed' | 'pushPools'>;
  mediaLoad: Pick<MediaLoadClientService, 'isFileComplete' | 'listClaims' | 'releaseClaims'>;
  notices: Pick<StorageNoticesService, 'usageChanged'>;
  /** The profiles with a movie on their watchlist, and a request to download it for them. */
  watchlists: {
    movieOwners(mediaId: number): Promise<string[]>;
    downloadMovie(mediaId: number): void;
  };
  /** Ask the job queue for a run, after one that failed. */
  retryLater: () => void;
  now?: () => number;
}

/**
 * Brings what watchlists download and what media-load claims back together: after a crash between the
 * two, an eviction, or a time either was unreachable. Nothing is decided without media-load's
 * answer: no answer is not "no claims".
 */
export class LibraryReconciler {
  private running: Promise<void> | null = null;
  private again = false;
  private readonly now: () => number;

  constructor(private readonly options: LibraryReconcilerOptions) {
    this.now = options.now ?? Date.now;
  }

  /** One run at a time; asked for during one, another follows. */
  reconcile(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.run();
      } while (this.again);
    })().finally(() => (this.running = null));
    return this.running;
  }

  /**
   * Without the job queue, which drops a request while the job runs or after it gave up: a run
   * under way may have looked at the copies already. The queue only tries a failed one again.
   */
  reconcileSoon(): void {
    this.reconcile().catch(error => {
      logger.warn('LibraryReconciler', 'Could not settle the libraries; trying again later', error);
      this.options.retryLater();
    });
  }

  private async run(): Promise<void> {
    const { library, mediaLoad, storage } = this.options;
    // First: making room for what this run starts goes by them
    await this.quietly('the storage pools', () => storage.pushPools());
    // An older media-load can't list its claims: only finished downloads can be told
    if (!storage.available()) return this.noteFinished();
    await this.finishRemovals();
    await this.dropUnlisted();
    await this.dropWatched();
    // The copies first: one recorded after media-load answered would seem to have no claim
    const items = await library.findByStates(CHARGED_STATES);
    const claims = await mediaLoad.listClaims(['watchlist']);
    const byOwner = new Map<string, ClaimRecord[]>();
    for (const claim of claims)
      byOwner.set(claim.ownerKey, [...(byOwner.get(claim.ownerKey) ?? []), claim]);
    const allowed = await this.allowedProfiles();
    for (const item of items)
      await this.quietly(item.id, async () => {
        // What a blocked profile's watchlist was still downloading stops, until it is back
        if (item.state !== 'ready' && !allowed.has(item.userId)) {
          await library.transition(item.id, ['reserved', 'downloading'], 'awaiting_storage', {
            stateReason: 'permission',
          });
          await this.options.service.release(item);
        } else
          await this.reconcileItem(
            item,
            byOwner.get(libraryClaimKey(item)) ?? [],
            byOwner.get(formerClaimKey(item)) ?? []
          );
      });
    await this.releaseOrphans(claims);
    storage.changed();
    await this.startWaiting();
  }

  /** The active profiles that may download their watchlist. */
  private async allowedProfiles(): Promise<Set<string>> {
    const users = await this.options.db
      .getRepository(User)
      .find({ select: { id: true }, where: { status: 'active', canDownload: true } });
    return new Set(users.map(user => user.id));
  }

  private async noteFinished(): Promise<void> {
    for (const item of await this.options.library.findByStates(['downloading']))
      await this.quietly(item.id, async () => {
        if (await this.options.mediaLoad.isFileComplete(item.sourceId!, item.filePath!))
          await this.options.library.transition(item.id, ['downloading'], 'ready', {
            completedAt: new Date(this.now()),
          });
      });
  }

  /** Removals whose release never reached media-load. */
  private async finishRemovals(): Promise<void> {
    const { library, service } = this.options;
    for (const item of await library.findByStates(['removing']))
      await this.quietly(item.id, async () => {
        await service.release(item);
        await library.deleteRemoved(item.id);
      });
  }

  /** What the watchlist brought goes with its entry, also when that was removed unnoticed. */
  private async dropUnlisted(): Promise<void> {
    const { library, service } = this.options;
    const items = await library.findByStates([
      ...CHARGED_STATES,
      'awaiting_storage',
      'failed',
      'declined',
    ]);
    if (!items.length) return;
    // Read after the copies: a title is on a watchlist before it is downloaded for it
    const watchlists = await library.findWatchlistKeys();
    await service.removeItems(
      items.filter(item => !isListed(item, watchlists)),
      { automatic: true }
    );
  }

  /** An episode the watchlist downloaded has done its work once watched. */
  private async dropWatched(): Promise<void> {
    const items = (await this.options.library.findByStates(['ready', 'awaiting_storage'])).filter(
      item => item.playableKind === 'episode'
    );
    if (!items.length) return;
    const watched = await this.options.db.getRepository(Progress).find({
      select: { id: true, userId: true, playableKey: true },
      where: {
        state: 'completed',
        userId: In([...new Set(items.map(item => item.userId))]),
        playableKind: 'episode',
      },
    });
    const keys = new Set(watched.map(row => `${row.userId}|${row.playableKey}`));
    await this.options.service.removeItems(
      items.filter(item => keys.has(`${item.userId}|${item.playableKey}`)),
      { automatic: true }
    );
  }

  private async reconcileItem(
    item: ProfileLibraryItem,
    claims: ClaimRecord[],
    former: ClaimRecord[]
  ): Promise<void> {
    const { library, mediaLoad, service, notices } = this.options;
    const starting =
      item.state === 'reserved' && this.now() - item.stateChangedAt.getTime() < STARTING_MS;
    const ofItem = ({ sourceId, filePath }: ClaimRecord) =>
      sourceId === item.sourceId && filePath === item.filePath;
    const claim = claims.find(ofItem);
    if (!claim) {
      if (former.some(ofItem)) {
        // Claimed again with its profile's name before the old claim goes, so the file stays
        await service.restart(item);
        await mediaLoad.releaseClaims(item.sourceId!, formerClaimKey(item));
        return;
      }
      if (starting) return;
      if (item.state === 'reserved') {
        await service.restart(item);
        return;
      }
      // Evicted to make room: its space is no longer used
      await library.transition(item.id, ['downloading', 'ready'], 'awaiting_storage', {
        stateReason: 'disk',
      });
      await notices.usageChanged(item.userId);
      return;
    }
    if (claim.bytes && claim.bytes !== item.chargedBytes) {
      await library.recharge(item.id, claim.bytes);
      await notices.usageChanged(item.userId);
    }
    // Claimed while the network was cut off, or its start was cut short: nothing downloads it
    if (item.state === 'reserved' && !claim.complete) {
      if (!starting) await service.restart(item);
      return;
    }
    const state = claim.complete ? 'ready' : 'downloading';
    if (item.state !== state)
      await library.transition(item.id, CHARGED_STATES, state, {
        completedAt: claim.complete ? new Date(this.now()) : null,
      });
  }

  /** Claims without a copy that is charged for them, and those from before libraries. */
  private async releaseOrphans(claims: ClaimRecord[]): Promise<void> {
    const { library, mediaLoad, service, watchlists } = this.options;
    const checked = new Set<string>();
    for (const { ownerKey, sourceId, createdAt } of claims) {
      const key = `${sourceId}|${ownerKey}`;
      if (checked.has(key) || this.now() - Date.parse(createdAt) < ORPHAN_AFTER_MS) continue;
      checked.add(key);
      await this.quietly(ownerKey, async () => {
        if (ownerKey.startsWith(LIBRARY_CLAIM_PREFIX)) {
          const item = await library.findById(ownerKey.slice(ownerKey.lastIndexOf(':') + 1));
          if (!item || !isCharged(item) || item.sourceId !== sourceId)
            await mediaLoad.releaseClaims(sourceId, ownerKey);
          return;
        }
        const movie = LEGACY_MOVIE_CLAIM.exec(ownerKey);
        if (!movie) return;
        const mediaId = Number(movie[1]);
        const owners = await service.automaticProfiles(await watchlists.movieOwners(mediaId));
        const playable = { kind: 'movie' as const, mediaId };
        const adopted = (await library.findByPlayable(playable, owners)).length > 0;
        // Its profiles' own copies take over; without a profile it is cache like any other
        if (owners.length && !adopted) watchlists.downloadMovie(mediaId);
        else await mediaLoad.releaseClaims(sourceId, ownerKey);
      });
    }
  }

  /** Start the copies that fit by now: the oldest first, one profile after the other. */
  private async startWaiting(): Promise<void> {
    const { db, library } = this.options;
    const waiting = await library.findByStates(['awaiting_storage']);
    if (!waiting.length) return;
    const users = await db.getRepository(User).find({
      select: { id: true },
      where: {
        id: In([...new Set(waiting.map(item => item.userId))]),
        status: 'active',
        autoDownloadWatchlist: true,
      },
    });
    const automatic = new Set(users.map(user => user.id));
    const queues = new Map<string, ProfileLibraryItem[]>();
    for (const item of waiting) {
      if (!automatic.has(item.userId)) continue;
      queues.set(item.userId, [...(queues.get(item.userId) ?? []), item]);
    }
    while (queues.size)
      for (const [userId, queue] of [...queues]) {
        const item = queue.shift();
        if (!item) queues.delete(userId);
        else await this.quietly(item.id, () => this.startItem(item));
      }
  }

  private async startItem(item: ProfileLibraryItem): Promise<void> {
    const { library, service, mediaLoad, notices } = this.options;
    const playable = playableFromKey(item.playableKey);
    if (!playable) return;
    if (item.stateReason === 'disk' && this.now() - item.stateChangedAt.getTime() < DISK_RETRY_MS)
      return;
    const target = await service.storedTarget(item);
    if (!target) {
      await library.transition(item.id, ['awaiting_storage'], 'failed', {
        stateReason: 'no_source',
      });
      return;
    }
    const reservation = await service.reserve({
      userId: item.userId,
      playable,
      file: {
        sourceId: target.source.id,
        filePath: target.filePath,
        bytes: item.chargedBytes,
        complete: await mediaLoad.isFileComplete(target.source.id, target.filePath),
      },
      // Removed meanwhile: that stands
      retryOf: item.id,
    });
    if (reservation.status !== 'reserved') return;
    await service.start(reservation.item, target);
    await notices.usageChanged(item.userId);
  }

  /** One copy's failure leaves the others to be looked at. */
  private async quietly(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      logger.warn('LibraryReconciler', `Could not settle ${what}; trying again later`, error);
    }
  }
}
