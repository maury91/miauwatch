import { In, type Repository } from 'typeorm';

import type { Database } from '@database/database';
import {
  CHARGED_STATES,
  type LibraryState,
  type LibraryStateReason,
  ProfileLibraryItem,
} from '@entities/profile-library.entity';
import { User } from '@entities/user.entity';
import { playableFromKey, playableKey, type PlayableRef } from '@mytypes/playable.types';
import type { StorageHoldings } from '@services/library/user-storage.service';

/** Automatic downloads a profile may have unfinished at once; the others wait their turn. */
export const MAX_UNFINISHED_AUTOMATIC = 5;

/** How long an automatic download that lost its place waits before it is tried again. */
export const DISK_RETRY_MS = 24 * 60 * 60 * 1000;

const CHARGED = CHARGED_STATES.map(state => `'${state}'`).join(', ');

/** The file to keep, found before the reservation. */
export interface LibraryFile {
  sourceId: number;
  filePath: string;
  bytes: number;
  /** Already downloaded: it takes no turn among the automatic downloads. */
  complete?: boolean;
}

export interface ReservationRequest {
  userId: string;
  playable: PlayableRef;
  file: LibraryFile;
  /** What users hold, and what the profile's pool may. */
  holdings: StorageHoldings;
  maxBytes: number | null;
  /** What downloads settle at, and an equal part of it; null while it isn't known. */
  target: { bytes: number; equalShare: number } | null;
  /** The waiting copy this starts: refused (`gone`) once that is no longer waiting. */
  retryOf?: string;
}

/**
 * - `reserved`: charged; the file is to be claimed;
 * - `kept`: it was kept already;
 * - `waiting`: recorded, not charged;
 * - `refused`: nothing changed.
 */
export type Reservation =
  | { status: 'kept' | 'reserved' | 'waiting'; item: ProfileLibraryItem }
  | { status: 'refused'; reason: 'declined' | 'gone' | 'permission' };

export const isCharged = ({ state }: Pick<ProfileLibraryItem, 'state'>): boolean =>
  (CHARGED_STATES as readonly LibraryState[]).includes(state);

/** Whether a copy's title is on its profile's watchlist (see `findWatchlistKeys`). */
export function isListed(
  { userId, playableKey: key }: Pick<ProfileLibraryItem, 'playableKey' | 'userId'>,
  watchlists: Map<string, Set<string>>
): boolean {
  const playable = playableFromKey(key);
  const listed = playable?.kind === 'episode' ? `e:${playable.showMediaId}:` : key;
  return watchlists.get(userId)?.has(listed) ?? false;
}

/**
 * What profiles' watchlists download. Reservations run one at a time, so they can't share the last
 * space.
 */
export class ProfileLibraryRepository {
  private readonly repository: Repository<ProfileLibraryItem>;

  constructor(private readonly database: Database) {
    this.repository = database.getRepository(ProfileLibraryItem);
  }

  findByUser(userId: string): Promise<ProfileLibraryItem[]> {
    return this.repository.find({ where: { userId }, order: { createdAt: 'ASC', id: 'ASC' } });
  }

  findById(id: string): Promise<ProfileLibraryItem | null> {
    return this.repository.findOneBy({ id });
  }

  findByPlayable(playable: PlayableRef, userIds: string[]): Promise<ProfileLibraryItem[]> {
    return this.repository.findBy({ playableKey: playableKey(playable), userId: In(userIds) });
  }

  findByStates(states: readonly LibraryState[]): Promise<ProfileLibraryItem[]> {
    return this.repository.find({
      where: { state: In([...states]) },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  /** The copies profiles keep from a source. */
  findBySource(sourceId: number): Promise<ProfileLibraryItem[]> {
    return this.repository.findBy({ sourceId, state: In([...CHARGED_STATES]) });
  }

  /** How many profiles keep something of each source. */
  async countProfilesBySource(): Promise<Map<number, number>> {
    const rows: Array<{ sourceId: number; profiles: number }> = await this.repository.query(
      `SELECT sourceId, COUNT(DISTINCT userId) AS profiles FROM profile_library
       WHERE state IN (${CHARGED}) AND sourceId IS NOT NULL GROUP BY sourceId`
    );
    return new Map(rows.map(row => [Number(row.sourceId), Number(row.profiles)]));
  }

  /**
   * Check a download against its profile's permission and the room there is, and charge it: what
   * its pool may hold, and, once the server holds what downloads settle at, an equal part of that.
   */
  reserve(
    { userId, playable, file, holdings, maxBytes, target, retryOf }: ReservationRequest,
    now = new Date()
  ): Promise<Reservation> {
    return this.database.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user || user.status !== 'active' || user.canDownload === false)
        return { status: 'refused', reason: 'permission' };
      const key = playableKey(playable);
      const found = await em.findOneBy(ProfileLibraryItem, { userId, playableKey: key });
      if (retryOf && (found?.id !== retryOf || found.state !== 'awaiting_storage'))
        return { status: 'refused', reason: 'gone' };
      // Its claims may still be being released under its id: this copy is a new one
      const existing = found?.state === 'removing' ? null : found;
      if (existing && isCharged(existing)) return { status: 'kept', item: existing };
      if (existing?.state === 'declined') return { status: 'refused', reason: 'declined' };
      if (
        existing?.stateReason === 'disk' &&
        now.getTime() - existing.stateChangedAt.getTime() < DISK_RETRY_MS
      )
        return { status: 'waiting', item: existing };

      const kept = await em.findBy(ProfileLibraryItem, {
        userId,
        state: In([...CHARGED_STATES]),
      });
      // Those reserved since the holdings were read count too
      const files = new Map<string, LibraryFile>();
      for (const { sourceId, filePath, chargedBytes } of kept)
        if (sourceId !== null && filePath !== null)
          files.set(`${sourceId}|${filePath}`, { sourceId, filePath, bytes: chargedBytes });
      const added = holdings.costOf(userId, files.values());
      const withFile = holdings.costOf(
        userId,
        files.set(`${file.sourceId}|${file.filePath}`, file).values()
      );
      const unfinished = kept.filter(item => item.state !== 'ready').length;
      // What is there already, for the profile or others, takes no more room
      const poolIsFull =
        maxBytes !== null &&
        withFile.pool > added.pool &&
        holdings.poolUsageOf(userId) + withFile.pool > maxBytes;
      const serverIsFull =
        target !== null &&
        withFile.total > added.total &&
        holdings.totals().distinctBytes + withFile.total > target.bytes &&
        holdings.usage(userId) + withFile.own > target.equalShare;
      const reason: LibraryStateReason | null =
        poolIsFull || serverIsFull
          ? 'quota'
          : !file.complete && unfinished >= MAX_UNFINISHED_AUTOMATIC
            ? 'queue'
            : null;
      const state: LibraryState = reason ? 'awaiting_storage' : 'reserved';
      const unchanged = existing?.state === state && existing.stateReason === reason;
      if (found?.state === 'removing') await em.delete(ProfileLibraryItem, found.id);
      const item = await em.save(
        em.create(ProfileLibraryItem, {
          ...existing,
          sourceId: file.sourceId,
          filePath: file.filePath,
          chargedBytes: file.bytes,
          userId,
          playableKind: playable.kind,
          playableKey: key,
          state,
          stateReason: reason,
          stateChangedAt: unchanged && existing ? existing.stateChangedAt : now,
          completedAt: null,
        })
      );
      return { status: reason ? 'waiting' : 'reserved', item };
    });
  }

  /** Remember that a profile let a title go that its watchlist would download. */
  async decline(userId: string, playable: PlayableRef, now = new Date()): Promise<void> {
    await this.repository
      .createQueryBuilder()
      .insert()
      .values({
        userId,
        playableKind: playable.kind,
        playableKey: playableKey(playable),
        state: 'declined',
        stateChangedAt: now,
      })
      .orIgnore()
      .execute();
  }

  /** Change a copy while it is in one of `from`; null when it is not, or is gone. */
  transition(
    id: string,
    from: readonly LibraryState[],
    state: LibraryState,
    changes: Partial<Pick<ProfileLibraryItem, 'completedAt' | 'stateReason'>> = {},
    now = new Date()
  ): Promise<ProfileLibraryItem | null> {
    return this.database.transaction(async em => {
      const item = await em.findOneBy(ProfileLibraryItem, { id });
      if (!item || !from.includes(item.state)) return null;
      const next = {
        stateReason: null,
        ...changes,
        state,
        ...(item.state === state ? {} : { stateChangedAt: now }),
      };
      await em.update(ProfileLibraryItem, id, next);
      return Object.assign(item, next);
    });
  }

  /** Charge a file's real size. */
  async recharge(id: string, bytes: number): Promise<void> {
    await this.repository.update(id, { chargedBytes: bytes });
  }

  /**
   * Stop charging these copies at once: `declined` ones are remembered, the others wait to be
   * deleted until media-load let their files go. Returns the ones marked, as they were.
   */
  async markRemoved(
    ids: string[],
    state: Extract<LibraryState, 'declined' | 'removing'>
  ): Promise<ProfileLibraryItem[]> {
    if (!ids.length) return [];
    return this.database.transaction(async em => {
      const items = await em.findBy(ProfileLibraryItem, { id: In(ids) });
      await em.update(
        ProfileLibraryItem,
        { id: In(items.map(item => item.id)) },
        { state, stateReason: null, stateChangedAt: new Date(), completedAt: null }
      );
      return items;
    });
  }

  async deleteRemoved(id: string): Promise<void> {
    await this.repository.delete({ id, state: 'removing' });
  }

  /** The media ids of a user's watchlist, as playable key prefixes ("m:1", "e:2:"). */
  async findWatchlistKeys(): Promise<Map<string, Set<string>>> {
    const rows: Array<{ userId: string; key: string }> = await this.repository.query(
      `SELECT l.ownerKey AS userId,
              CASE i.mediaType WHEN 'movie' THEN 'm:' || i.tmdbId ELSE 'e:' || i.tmdbId || ':' END AS key
       FROM media_list l JOIN media_list_item i ON i.listId = l.id AND i.generation = 'local'
       WHERE l.slug = 'my-watchlist' AND l.ownerKey != 'public'`
    );
    const keys = new Map<string, Set<string>>();
    for (const { userId, key } of rows) {
      const own = keys.get(userId) ?? new Set<string>();
      own.add(key);
      keys.set(userId, own);
    }
    return keys;
  }
}
