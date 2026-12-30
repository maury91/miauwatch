import { type EntityManager, In, IsNull, Not, type Repository } from 'typeorm';

import type { Database } from '@database/database';
import {
  CHARGED_STATES,
  type LibraryNotice,
  type LibraryOrigin,
  type LibraryState,
  type LibraryStateReason,
  ProfileLibraryItem,
} from '@entities/profile-library.entity';
import { User } from '@entities/user.entity';
import { playableFromKey, playableKey, type PlayableRef } from '@mytypes/playable.types';

/** Automatic downloads a profile may have unfinished at once; the others wait their turn. */
export const MAX_UNFINISHED_AUTOMATIC = 5;

/** How long an automatic download that lost its place waits before it is tried again. */
export const DISK_RETRY_MS = 24 * 60 * 60 * 1000;

const CHARGED = CHARGED_STATES.map(state => `'${state}'`).join(', ');

/** One file is charged once to a profile, whatever it holds (a file of two episodes). */
const FILES = `SELECT userId, sourceId, f, MAX(chargedBytes) AS bytes FROM profile_library
   WHERE state IN (${CHARGED}) GROUP BY userId, sourceId, f`;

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
  origin: LibraryOrigin;
  /** The waiting copy this starts: refused (`gone`) once that is no longer waiting. */
  retryOf?: string;
}

/**
 * - `reserved`: charged; the file is to be claimed;
 * - `kept`: it was kept already (`promoted` when saving turned an automatic download into one
 *   that stays, whose claim changes);
 * - `waiting`: recorded, not charged;
 * - `refused`: nothing changed.
 */
export type Reservation =
  | { status: 'kept'; item: ProfileLibraryItem; promoted: boolean }
  | { status: 'refused'; reason: 'declined' | 'gone' | 'permission' }
  | { status: 'refused'; reason: 'quota'; missingBytes: number }
  | { status: 'reserved' | 'waiting'; item: ProfileLibraryItem };

/** Of copies about to be removed, those that still should be, by what is stored right then. */
export type StillGoing = (
  items: ProfileLibraryItem[],
  em: EntityManager
) => ProfileLibraryItem[] | Promise<ProfileLibraryItem[]>;

export const isCharged = ({ state }: Pick<ProfileLibraryItem, 'state'>): boolean =>
  (CHARGED_STATES as readonly LibraryState[]).includes(state);

/** Whether a copy, or the memory of one, is there because of the profile's watchlist. */
export const isFromWatchlist = ({
  origin,
  state,
}: Pick<ProfileLibraryItem, 'origin' | 'state'>): boolean =>
  origin === 'watchlist' || state === 'declined';

/** Whether a copy's title is on its profile's watchlist (see `findWatchlistKeys`). */
export function isListed(
  { userId, playableKey: key }: Pick<ProfileLibraryItem, 'playableKey' | 'userId'>,
  watchlists: Map<string, Set<string>>
): boolean {
  const playable = playableFromKey(key);
  const listed = playable?.kind === 'episode' ? `e:${playable.showMediaId}:` : key;
  return watchlists.get(userId)?.has(listed) ?? false;
}

/** What a set of a profile's copies takes from its quota. */
export function chargeOf(
  items: Array<Pick<ProfileLibraryItem, 'chargedBytes' | 'filePath' | 'sourceId'>>
): number {
  const files = new Map<string, number>();
  for (const { sourceId, filePath, chargedBytes } of items) {
    const file = `${sourceId}|${filePath}`;
    files.set(file, Math.max(files.get(file) ?? 0, chargedBytes));
  }
  return [...files.values()].reduce((total, bytes) => total + bytes, 0);
}

/** What profiles keep. Reservations run one at a time, so they can't share the last space. */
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

  async usage(userId: string, em?: EntityManager): Promise<number> {
    const [row] = await (em ?? this.repository).query(
      `SELECT COALESCE(SUM(bytes), 0) AS bytes FROM (${FILES}) WHERE userId = ?`,
      [userId]
    );
    return Number(row.bytes);
  }

  async usages(): Promise<Map<string, number>> {
    const rows: Array<{ userId: string; bytes: number }> = await this.repository.query(
      `SELECT userId, SUM(bytes) AS bytes FROM (${FILES}) GROUP BY userId`
    );
    return new Map(rows.map(row => [row.userId, Number(row.bytes)]));
  }

  /** What profiles keep together, and the same files counted once. */
  async totals(): Promise<{ keptBytes: number; distinctBytes: number }> {
    const [row] = await this.repository.query(
      `SELECT COALESCE(SUM(total), 0) AS kept, COALESCE(SUM(once), 0) AS distinctBytes
       FROM (SELECT SUM(bytes) AS total, MAX(bytes) AS once FROM (${FILES}) GROUP BY sourceId, f)`
    );
    return { keptBytes: Number(row.kept), distinctBytes: Number(row.distinctBytes) };
  }

  /** The storage given to active profiles together; null while none has a limit. */
  async totalQuota(): Promise<number | null> {
    const row = await this.database
      .getRepository(User)
      .createQueryBuilder('user')
      .select('SUM(user.storageQuotaBytes)', 'bytes')
      .where("user.status = 'active'")
      .getRawOne<{ bytes: number | null }>();
    return row?.bytes === null || row?.bytes === undefined ? null : Number(row.bytes);
  }

  /** Check a copy against its profile's permission and quota, and charge it. */
  reserve(
    { userId, playable, file, origin, retryOf }: ReservationRequest,
    now = new Date()
  ): Promise<Reservation> {
    const automatic = origin === 'watchlist';
    return this.database.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (!user || user.status !== 'active' || user.canDownload === false)
        return { status: 'refused', reason: 'permission' };
      const key = playableKey(playable);
      const found = await em.findOneBy(ProfileLibraryItem, { userId, playableKey: key });
      if (retryOf && (found?.id !== retryOf || found.state !== 'awaiting_storage'))
        return { status: 'refused', reason: 'gone' };
      // Its claims may still be being released under its id: this copy is a new one
      const replaced = found?.state === 'removing' || (found?.state === 'declined' && !automatic);
      const existing = replaced ? null : found;
      if (existing && isCharged(existing)) {
        const promoted = !automatic && existing.origin === 'watchlist';
        const changes = automatic ? {} : { origin, savedAt: now };
        if (!automatic) await em.update(ProfileLibraryItem, existing.id, changes);
        return {
          status: 'kept',
          item: Object.assign(existing, changes),
          promoted,
        };
      }
      if (automatic && existing?.state === 'declined')
        return { status: 'refused', reason: 'declined' };
      if (
        automatic &&
        existing?.stateReason === 'disk' &&
        now.getTime() - existing.stateChangedAt.getTime() < DISK_RETRY_MS
      )
        return { status: 'waiting', item: existing };

      const kept = await em.findBy(ProfileLibraryItem, {
        userId,
        state: In([...CHARGED_STATES]),
      });
      const wanted = {
        sourceId: file.sourceId,
        filePath: file.filePath,
        chargedBytes: file.bytes,
      };
      const usage = chargeOf([...kept, wanted]);
      const missingBytes =
        user.storageQuotaBytes === null || user.storageQuotaBytes === undefined
          ? 0
          : usage - user.storageQuotaBytes;
      if (missingBytes > 0 && !automatic)
        return { status: 'refused', reason: 'quota', missingBytes };
      const unfinished = kept.filter(
        item => item.origin === 'watchlist' && item.state !== 'ready'
      ).length;
      const reason: LibraryStateReason | null =
        missingBytes > 0
          ? 'quota'
          : automatic && !file.complete && unfinished >= MAX_UNFINISHED_AUTOMATIC
            ? 'queue'
            : null;
      const state: LibraryState = reason ? 'awaiting_storage' : 'reserved';
      const unchanged = existing?.state === state && existing.stateReason === reason;
      if (found && replaced) await em.delete(ProfileLibraryItem, found.id);
      const item = await em.save(
        em.create(ProfileLibraryItem, {
          ...existing,
          ...wanted,
          userId,
          playableKind: playable.kind,
          playableKey: key,
          // What was asked for by hand stays so while it waits
          origin: existing?.origin === 'manual' ? 'manual' : origin,
          state,
          stateReason: reason,
          stateChangedAt: unchanged && existing ? existing.stateChangedAt : now,
          completedAt: null,
          // The watchlist, or trying again what waits, is not the profile asking for it again
          savedAt: existing && (automatic || retryOf) ? existing.savedAt : now,
        })
      );
      return { status: reason ? 'waiting' : 'reserved', item };
    });
  }

  /** Change a copy while it is in one of `from`; null when it is not, or is gone. */
  transition(
    id: string,
    from: readonly LibraryState[],
    state: LibraryState,
    changes: Partial<
      Pick<ProfileLibraryItem, 'chargedBytes' | 'completedAt' | 'notice' | 'stateReason'>
    > = {},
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

  /** The copies whose profile is still to be told something. */
  findWithNotice(): Promise<ProfileLibraryItem[]> {
    return this.repository.find({
      where: { notice: Not(IsNull()) },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  /** The profile was told; a newer notice stays. */
  async clearNotice(ids: string[], notice: LibraryNotice): Promise<void> {
    await this.repository.update({ id: In(ids), notice }, { notice: null });
  }

  /** Charge a file's real size, unless the profile has no room for it (false). */
  recharge(id: string, bytes: number): Promise<boolean> {
    return this.database.transaction(async em => {
      const item = await em.findOneBy(ProfileLibraryItem, { id });
      if (!item || !isCharged(item)) return true;
      const user = await em.findOneByOrFail(User, { id: item.userId });
      const kept = await em.findBy(ProfileLibraryItem, {
        userId: item.userId,
        state: In([...CHARGED_STATES]),
      });
      const before = chargeOf(kept);
      const after = chargeOf(
        kept.map(other => (other.id === id ? { ...other, chargedBytes: bytes } : other))
      );
      if (
        user.storageQuotaBytes !== null &&
        user.storageQuotaBytes !== undefined &&
        after > before &&
        after > user.storageQuotaBytes
      )
        return false;
      await em.update(ProfileLibraryItem, id, { chargedBytes: bytes });
      return true;
    });
  }

  /**
   * Stop charging these copies at once: `declined` ones are remembered, the others wait to be
   * deleted until media-load let their files go. `stillGoing` leaves out those that are to stay
   * after all. Returns the ones marked, as they were.
   */
  async markRemoved(
    ids: string[],
    state: Extract<LibraryState, 'declined' | 'removing'>,
    stillGoing: StillGoing = items => items
  ): Promise<ProfileLibraryItem[]> {
    if (!ids.length) return [];
    return this.database.transaction(async em => {
      const items = await stillGoing(await em.findBy(ProfileLibraryItem, { id: In(ids) }), em);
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
