import { raceSizeOf, type StoragePool, userOfClaim } from '@miauwatch/service-contracts';

import { CLAIM_RANK, type ClaimKind } from './types';

/** One live claim on a file, with the file's length. */
export interface ClaimedFile {
  storageId: number;
  path: string;
  kind: ClaimKind;
  ownerKey: string;
  bytes: number;
}

/** The claim room is being made for, and how much its file adds. */
export interface RoomRequest {
  storageId: number | null;
  path: string;
  kind: ClaimKind;
  ownerKey: string;
  bytes: number;
}

/** Added to the rank of files only watching may evict. */
const FOR_WATCHING = 10;
/** Added to the rank of files that belong to what their pool is guaranteed. */
const GUARANTEED = 15;

/** What a download nobody waits for may evict. */
export const SPECULATIVE_EVICTION_RANK = CLAIM_RANK.prefetch;
/** Watching may evict anything that isn't being watched, or guaranteed to another pool. */
export const RETAINED_EVICTION_RANK = FOR_WATCHING + CLAIM_RANK.prefetch;
/** Only the limit itself goes before a guarantee: when it was lowered below what is there. */
export const OVER_LIMIT_EVICTION_RANK = GUARANTEED + CLAIM_RANK.prefetch;

/** Why files go when nobody asks for room: pools over their maximum, or all over the target. */
export type TrimReason = 'maximum' | 'target';

/** A claimed file counts for the highest of its holders' pools, in equal parts for those in it. */
interface HeldFile {
  pool: number;
  users: Set<string>;
  bytes: number;
}

/** When files go: these tiers in this order, and within one by the rest of `order`. */
const TIER = {
  unclaimed: 0,
  warmup: 1,
  first: 2,
  lower: 3,
  next: 4,
  last: 5,
  nobodys: 6,
  guaranteed: 7,
};

const fileKey = (storageId: number, path: string) => `${storageId}|${path}`;

/**
 * How much each pool of users holds, and so how protected each file is from the request or trim
 * it is made for. It also tells how this changes as files go, to plan an eviction: a pool gets
 * closer to its guarantee, and a next episode that replaces what its viewer watched leaves them
 * with less than others. Users in no pool (all of them, until pools are known) share one below the others.
 */
export class StorageStanding {
  private readonly files = new Map<string, HeldFile>();
  private readonly used = new Map<string, number>();
  private readonly poolUsed: number[];
  private readonly poolOf = new Map<string, number>();
  private readonly equalShare: number;
  private readonly request: RoomRequest | null;
  private readonly trim: TrimReason | null;
  private readonly requester: string | null;
  /** The requester's pool; null when the room is for nobody in particular. */
  private readonly own: number | null;

  constructor(
    claims: readonly ClaimedFile[],
    /** The highest first. */
    private readonly pools: readonly StoragePool[],
    budget: number,
    reason?: RoomRequest | TrimReason
  ) {
    this.request = typeof reason === 'object' ? reason : null;
    this.trim = typeof reason === 'string' ? reason : null;
    this.requester = this.request && userOfClaim(this.request.ownerKey);
    pools.forEach((pool, index) => pool.userIds.forEach(user => this.poolOf.set(user, index)));
    this.poolUsed = [...pools.map(() => 0), 0];
    for (const { storageId, path, ownerKey, bytes } of claims)
      this.hold(fileKey(storageId, path), ownerKey, bytes);
    if (this.request) {
      // Counted as held already
      const { storageId, path, ownerKey, bytes } = this.request;
      this.hold(storageId === null ? 'new' : fileKey(storageId, path), ownerKey, bytes);
    }
    for (const file of this.files.values()) this.count(file, 1);
    this.own = this.requester === null ? null : this.poolIndex(this.requester);
    const users = new Set([...this.poolOf.keys(), ...this.used.keys()]);
    this.equalShare = budget / Math.max(1, users.size);
  }

  private poolIndex(user: string): number {
    return this.poolOf.get(user) ?? this.pools.length;
  }

  private hold(key: string, ownerKey: string, bytes: number): void {
    const user = userOfClaim(ownerKey);
    if (!user) return;
    const pool = this.poolIndex(user);
    const file = this.files.get(key) ?? { pool, users: new Set<string>(), bytes };
    file.bytes ||= bytes;
    if (pool < file.pool) {
      file.pool = pool;
      file.users.clear();
    }
    if (pool === file.pool) file.users.add(user);
    this.files.set(key, file);
  }

  private count({ pool, users, bytes }: HeldFile, sign: -1 | 1): void {
    this.poolUsed[pool]! += sign * bytes;
    for (const user of users) this.used.set(user, this.usage(user) + (sign * bytes) / users.size);
  }

  /** Bytes a user holds of what counts for their pool. */
  usage(user: string): number {
    return this.used.get(user) ?? 0;
  }

  /** Bytes the pool at this place holds. */
  poolUsage(pool: number): number {
    return this.poolUsed[pool] ?? 0;
  }

  private isOverMaximum(pool: number): boolean {
    const maximum = this.pools[pool]?.maxBytes ?? null;
    return maximum !== null && this.poolUsage(pool) > maximum;
  }

  private guaranteeOf(pool: number): number {
    return this.pools[pool]?.guaranteedBytes ?? 0;
  }

  /** The files are gone, and count for nobody any more. */
  drop(storageId: number, paths: Iterable<string>): void {
    for (const path of paths) {
      const file = this.files.get(fileKey(storageId, path));
      if (!file) continue;
      this.count(file, -1);
      this.files.delete(fileKey(storageId, path));
    }
  }

  /**
   * How protected a claim keeps its file; a file has the rank of its strongest claim. Claims that
   * are nobody's keep their kind's protection: a race is a viewer waiting for a start.
   */
  rankOf(claim: Pick<ClaimedFile, 'kind' | 'ownerKey' | 'path' | 'storageId'>): number {
    const { kind, ownerKey, storageId, path } = claim;
    if (kind === 'playback') return CLAIM_RANK.playback;
    if (kind === 'warmup')
      return raceSizeOf(ownerKey) === null ? CLAIM_RANK.warmup : FOR_WATCHING + CLAIM_RANK.watched;
    const user = userOfClaim(ownerKey);
    if (!user) return CLAIM_RANK[kind] + (kind === 'watchlist' ? 0 : FOR_WATCHING);
    const file = this.files.get(fileKey(storageId, path));
    // Claimed since this was read
    if (!file) return CLAIM_RANK[kind] + FOR_WATCHING;
    return CLAIM_RANK[kind] + this.protection(file, user, kind);
  }

  private protection(file: HeldFile, user: string, kind: ClaimKind): number {
    const { pool } = file;
    const share = file.bytes / file.users.size;
    if (pool === this.own) {
      // A holder in a lower pool has no say: those in the pool it counts for decide
      if (!file.users.has(user)) return 0;
      // A watchlist would otherwise download its titles over each other, again and again. The next
      // episode may replace what its viewer watched, and nobody takes from who holds less.
      const mayGo =
        user === this.requester
          ? this.request?.kind === 'prefetch' && kind === 'watched'
          : this.usage(user) - share >= this.usage(this.requester!);
      return mayGo ? 0 : FOR_WATCHING;
    }
    if (this.poolUsage(pool) - file.bytes < this.guaranteeOf(pool)) return GUARANTEED;
    if (this.trim === 'target' || this.isOverMaximum(pool)) return 0;
    if (this.trim === 'maximum') return FOR_WATCHING;
    if (this.own !== null) return pool > this.own ? 0 : FOR_WATCHING;
    return file.users.has(user) && this.usage(user) <= this.equalShare ? FOR_WATCHING : 0;
  }

  /** Whether nothing but watching may evict a file of this rank. */
  static isProtected(rank: number): boolean {
    return rank > FOR_WATCHING;
  }

  /** What this request may evict: a watchlist takes nobody's room while its pool is full. */
  maxRank(maxRank: number): number {
    return this.request?.kind === 'watchlist' && this.own !== null && this.isOverMaximum(this.own)
      ? Math.min(maxRank, CLAIM_RANK.warmup)
      : maxRank;
  }

  /**
   * The order files go in, smallest first; equal ones by when they were last used. After what
   * nobody asks for and the pools over their maximum, room is made from the lowest pool up, and
   * then by the requester's own. What a pool lacks to its guarantee comes from the others instead.
   * In a pool, whoever asks makes the room first, then who holds most. The first three parts tell
   * who makes the room, the others only what goes first.
   */
  order(storageId: number, path: string | null, rank: number): number[] {
    if (rank <= 0) return [TIER.unclaimed, 0, 0, 0, 0];
    if (rank <= CLAIM_RANK.warmup) return [TIER.warmup, 0, 0, 0, 0];
    const file = path === null ? undefined : this.files.get(fileKey(storageId, path));
    if (!file)
      return [StorageStanding.isProtected(rank) ? TIER.nobodys : TIER.first, 0, 0, 0, rank];
    const { pool, users } = file;
    const mine = this.requester !== null && users.has(this.requester);
    const most = -Math.min(...[...users].map(user => this.usage(user)));
    if (rank > GUARANTEED) return [TIER.guaranteed, -pool, 0, most, rank];
    if (this.isOverMaximum(pool)) return [TIER.first, -pool, mine ? 0 : 1, most, rank];
    // Longest unused first, whoever holds it
    if (this.trim) return [TIER.lower, 0, 0, 0, 0];
    if (this.own === null || pool > this.own) return [TIER.lower, -pool, 0, most, rank];
    const claiming = this.poolUsage(this.own) <= this.guaranteeOf(this.own);
    return pool === this.own
      ? [claiming ? TIER.last : TIER.next, 0, mine ? 0 : 1, most, rank]
      : [claiming ? TIER.next : TIER.last, -pool, 0, 0, 0];
  }
}
