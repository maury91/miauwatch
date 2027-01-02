import { logger } from '@logger';
import type { ClaimRecord } from '@miauwatch/service-contracts';

import { CHARGED_STATES, type ProfileLibraryItem } from '@entities/profile-library.entity';
import type { LibraryOrigin, LibrarySummary } from '@mytypes/library.types';
import type {
  ProfileLibraryRepository,
  ReservationRequest,
} from '@repositories/profile-library.repository';
import type { PoolLayout, StoragePoolRepository } from '@repositories/storage-pool.repository';
import type { MediaLoadClientService } from '@services/media-load/media-load-client.service';

/** What is held is asked again at most this often, whoever looks. */
const HOLDINGS_TTL_MS = 5_000;
const SPACE_TTL_MS = 10 * 60 * 1000;

/**
 * Owner keys of what users hold: `user:` watched, `next:` the next episode, `library:` the
 * watchlist. The user follows; then the title, or the library row that names it.
 */
const USER_CLAIM = /^(user|next|library):([^:]+):(.+)$/;
const ORIGINS: Record<string, LibraryOrigin> = {
  user: 'watched',
  next: 'next',
  library: 'watchlist',
};

/** One file held for a user, for one title. */
export interface Hold {
  userId: string;
  playableKey: string;
  origin: LibraryOrigin;
  sourceId: number;
  filePath: string;
  /** Of the claim; null for a watchlist download that is still to be claimed. */
  ownerKey: string | null;
  bytes: number;
  storedBytes: number;
  complete: boolean;
  createdAt: Date;
}

export type HeldFile = Pick<Hold, 'filePath' | 'sourceId'>;
const fileKey = ({ sourceId, filePath }: HeldFile): string => `${sourceId}|${filePath}`;

/** What a file, or several, would add. */
export interface StorageCost {
  /** To what counts for the user. */
  own: number;
  /** To what counts for their pool. */
  pool: number;
  /** To what is held for anyone. */
  total: number;
}

/** A file counts for the highest of its holders' pools, in equal parts for those in it. */
interface CountedFile {
  bytes: number;
  pool: number;
  /** Those it counts for. */
  users: Set<string>;
  holders: Set<string>;
}

/** What every user holds at one time, as media-load reckons it. */
export class StorageHoldings {
  private readonly files = new Map<string, CountedFile>();
  private readonly byUser = new Map<string, Hold[]>();
  private readonly used = new Map<string, number>();
  private readonly poolUsed = new Map<number, number>();

  constructor(
    private readonly holds: Hold[],
    /** False when media-load could not say: only what the watchlists download is known. */
    readonly known: boolean,
    readonly layout: PoolLayout
  ) {
    for (const hold of holds) {
      const key = fileKey(hold);
      const pool = layout.indexOf(hold.userId);
      const file = this.files.get(key) ?? {
        bytes: 0,
        pool,
        users: new Set<string>(),
        holders: new Set<string>(),
      };
      file.bytes = Math.max(file.bytes, hold.bytes);
      file.holders.add(hold.userId);
      if (pool < file.pool) {
        file.pool = pool;
        file.users.clear();
      }
      if (pool === file.pool) file.users.add(hold.userId);
      this.files.set(key, file);
      const own = this.byUser.get(hold.userId);
      if (own) own.push(hold);
      else this.byUser.set(hold.userId, [hold]);
    }
    for (const { bytes, pool, users } of this.files.values()) {
      this.poolUsed.set(pool, (this.poolUsed.get(pool) ?? 0) + bytes);
      for (const user of users)
        this.used.set(user, (this.used.get(user) ?? 0) + bytes / users.size);
    }
  }

  /** The same with watchlist downloads recorded since. */
  with(rows: ProfileLibraryItem[]): StorageHoldings {
    const held = new Set(this.holds.map(hold => `${hold.userId}|${fileKey(hold)}`));
    const added = rows
      .flatMap(unclaimed)
      .filter(hold => !held.has(`${hold.userId}|${fileKey(hold)}`));
    return added.length
      ? new StorageHoldings([...this.holds, ...added], this.known, this.layout)
      : this;
  }

  ofUser(userId: string): Hold[] {
    return this.byUser.get(userId) ?? [];
  }

  users(): Iterable<string> {
    return this.byUser.keys();
  }

  /** What counts for a user, in whole bytes. */
  usage(userId: string): number {
    return Math.round(this.used.get(userId) ?? 0);
  }

  /** What the pool at this place holds. */
  poolUsage(index: number): number {
    return this.poolUsed.get(index) ?? 0;
  }

  /** What a user's pool holds. */
  poolUsageOf(userId: string): number {
    return this.poolUsage(this.layout.indexOf(userId));
  }

  /** What these files, each given once, would add if the user held them too. */
  costOf(userId: string, files: Iterable<HeldFile & { bytes: number }>): StorageCost {
    const index = this.layout.indexOf(userId);
    const cost: StorageCost = { own: 0, pool: 0, total: 0 };
    for (const file of files) {
      const held = this.files.get(fileKey(file));
      if (!held) cost.total += file.bytes;
      if (!held || index < held.pool) {
        cost.pool += file.bytes;
        cost.own += file.bytes;
      } else if (index === held.pool && !held.users.has(userId))
        cost.own += file.bytes / (held.users.size + 1);
    }
    return cost;
  }

  /** A user's part of these files, each counted once. */
  shareOf(userId: string, holds: Iterable<HeldFile>): number {
    let share = 0;
    for (const key of new Set([...holds].map(fileKey))) {
      const file = this.files.get(key);
      if (file?.users.has(userId)) share += file.bytes / file.users.size;
    }
    return Math.round(share);
  }

  /** What letting titles go takes off a user's usage, and what of it nobody else holds. */
  freedBy(userId: string, playableKeys: ReadonlySet<string>): { bytes: number; soleBytes: number } {
    const own = this.ofUser(userId);
    const staying = new Set(own.filter(hold => !playableKeys.has(hold.playableKey)).map(fileKey));
    const going = own.filter(
      hold => playableKeys.has(hold.playableKey) && !staying.has(fileKey(hold))
    );
    return {
      bytes: this.shareOf(userId, going),
      soleBytes: this.shareOf(
        userId,
        going.filter(hold => this.files.get(fileKey(hold))!.holders.size === 1)
      ),
    };
  }

  /** How many users hold something of each source. */
  countUsersBySource(): Map<number, number> {
    const users = new Map<number, Set<string>>();
    for (const { sourceId, userId } of this.holds)
      users.set(sourceId, (users.get(sourceId) ?? new Set<string>()).add(userId));
    return new Map([...users].map(([sourceId, found]) => [sourceId, found.size]));
  }

  /** What users hold together, and the same files counted once. */
  totals(): { keptBytes: number; distinctBytes: number } {
    let keptBytes = 0;
    let distinctBytes = 0;
    for (const { bytes, holders } of this.files.values()) {
      keptBytes += bytes * holders.size;
      distinctBytes += bytes;
    }
    return { keptBytes, distinctBytes };
  }
}

/** What downloads may take, and what they settle at. */
export interface DownloadSpace {
  limitBytes: number;
  targetBytes: number;
}

export interface UserStorageServiceOptions {
  pools: Pick<StoragePoolRepository, 'layout'>;
  library: Pick<ProfileLibraryRepository, 'findByStates'>;
  mediaLoad: Pick<
    MediaLoadClientService,
    'getInventory' | 'listClaims' | 'listsClaims' | 'setStoragePools'
  >;
  now?: () => number;
}

/**
 * How much of the server each user and pool holds, and may hold. What counts is what media-load
 * keeps files for: titles they watched, next episodes and their watchlist's downloads. media-load
 * is told the pools, and makes room by them.
 */
export class UserStorageService {
  private cached: { at: number; holdings: Promise<StorageHoldings> } | null = null;
  private known: { at: number; space: DownloadSpace } | null = null;
  private readonly now: () => number;

  constructor(private readonly options: UserStorageServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Whether media-load can say what users hold. */
  available(): boolean {
    return this.options.mediaLoad.listsClaims();
  }

  holdings(): Promise<StorageHoldings> {
    if (!this.cached || this.now() - this.cached.at > HOLDINGS_TTL_MS) {
      const holdings = this.read();
      this.cached = { at: this.now(), holdings };
      holdings.catch(() => {
        if (this.cached?.holdings === holdings) this.cached = null;
      });
    }
    return this.cached.holdings;
  }

  /** Something was claimed or let go, or pools changed: the next look asks again. */
  changed(): void {
    this.cached = null;
  }

  private async read(): Promise<StorageHoldings> {
    const { library, pools } = this.options;
    const claims = await this.claims();
    // Read after the claims: a row is recorded before it is claimed
    const rows = await library.findByStates(CHARGED_STATES);
    const rowsById = new Map(rows.map(row => [row.id, row]));
    const claimed = new Set<string>();
    const holds: Hold[] = [];
    for (const claim of claims ?? []) {
      const [, kind, userId, name] = USER_CLAIM.exec(claim.ownerKey) ?? [];
      if (!kind || !userId || !name) continue;
      const row = kind === 'library' ? rowsById.get(name) : undefined;
      const playableKey = kind === 'library' ? row?.playableKey : name;
      if (!playableKey) continue;
      if (row && row.sourceId === claim.sourceId && row.filePath === claim.filePath)
        claimed.add(row.id);
      holds.push({
        userId,
        playableKey,
        origin: ORIGINS[kind]!,
        sourceId: claim.sourceId,
        filePath: claim.filePath,
        ownerKey: claim.ownerKey,
        bytes: claim.bytes ?? 0,
        storedBytes: claim.storedBytes,
        complete: claim.complete,
        createdAt: new Date(claim.createdAt),
      });
    }
    for (const row of rows) if (!claimed.has(row.id)) holds.push(...unclaimed(row));
    return new StorageHoldings(holds, claims !== null, await pools.layout());
  }

  /** Null when media-load can't say. */
  private async claims(): Promise<ClaimRecord[] | null> {
    if (!this.available()) return null;
    try {
      return await this.options.mediaLoad.listClaims(['watched', 'prefetch', 'watchlist']);
    } catch (error) {
      logger.debug('UserStorage', 'Could not read what users hold', error);
      return null;
    }
  }

  /** What a watchlist download has to fit, for `ProfileLibraryRepository.reserve`. */
  async roomOf(userId: string): Promise<Pick<ReservationRequest, 'maxBytes' | 'target'>> {
    const [space, holdings] = await Promise.all([this.space(), this.holdings()]);
    const { layout } = holdings;
    const active = layout.users.filter(({ status }) => status === 'active');
    const users = new Set([...active.map(({ id }) => id), ...holdings.users()]);
    return {
      maxBytes: layout.poolOf(userId)?.maxBytes ?? null,
      target: space && {
        bytes: space.targetBytes,
        equalShare: Math.floor(space.targetBytes / Math.max(1, users.size)),
      },
    };
  }

  /** The limited space a user shares with the others of their pool; null without a maximum. */
  async sharedSpace(userId: string): Promise<LibrarySummary['shared']> {
    const holdings = await this.holdings();
    const maxBytes = holdings.layout.poolOf(userId)?.maxBytes ?? null;
    return maxBytes === null ? null : { usedBytes: holdings.poolUsageOf(userId), maxBytes };
  }

  /** Null while it isn't known. */
  async space(): Promise<DownloadSpace | null> {
    if (this.known && this.now() - this.known.at <= SPACE_TTL_MS) return this.known.space;
    try {
      const { storageBudgetBytes, storageTargetBytes } =
        await this.options.mediaLoad.getInventory();
      const space = {
        limitBytes: storageBudgetBytes,
        targetBytes: storageTargetBytes ?? storageBudgetBytes,
      };
      this.known = { at: this.now(), space };
    } catch (error) {
      logger.debug('UserStorage', 'Could not read the space for downloads', error);
    }
    return this.known?.space ?? null;
  }

  /** Tell media-load the pools. It remembers them, also across restarts. */
  async pushPools(): Promise<void> {
    const layout = await this.options.pools.layout();
    await this.options.mediaLoad.setStoragePools(
      layout.pools.map(({ maxBytes, guaranteedBytes }, index) => ({
        userIds: layout.membersOf(index),
        maxBytes,
        guaranteedBytes,
      }))
    );
  }
}

function unclaimed({
  userId,
  playableKey,
  sourceId,
  filePath,
  chargedBytes,
  createdAt,
}: ProfileLibraryItem): Hold[] {
  if (sourceId === null || filePath === null) return [];
  return [
    {
      userId,
      playableKey,
      origin: 'watchlist',
      sourceId,
      filePath,
      ownerKey: null,
      bytes: chargedBytes,
      storedBytes: 0,
      complete: false,
      createdAt,
    },
  ];
}
