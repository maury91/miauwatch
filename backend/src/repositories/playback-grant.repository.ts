import type { Repository } from 'typeorm';

import type { Database } from '@database/database';
import { PlaybackGrant } from '@entities/playback-grant.entity';
import { sqliteTime } from '@utils/sqlite-time.util';

/** Same batch size in the repository query and the sweep loop. */
export const WATCH_ONCE_SWEEP_BATCH = 500;

export class PlaybackGrantRepository {
  private readonly repository: Repository<PlaybackGrant>;

  constructor(db: Database) {
    this.repository = db.getRepository(PlaybackGrant);
  }

  async create(
    grant: Partial<Pick<PlaybackGrant, 'matchKind' | 'watchOnce'>> &
      Pick<
        PlaybackGrant,
        'expiresAt' | 'keyHash' | 'playableKey' | 'playableKind' | 'sourceId' | 'userId'
      >
  ): Promise<PlaybackGrant> {
    // Set here, not by the column default, which keeps whole seconds: grants created within the
    // same second still order by creation.
    return this.repository.save(this.repository.create({ createdAt: new Date(), ...grant }));
  }

  async findActiveByHash(keyHash: string, now = new Date()): Promise<PlaybackGrant | null> {
    return this.repository
      .createQueryBuilder('grant')
      .where('grant.keyHash = :keyHash', { keyHash })
      .andWhere('grant.expiresAt > :now', { now })
      .getOne();
  }

  /**
   * The newest watch-once grant for a playable, used to release storage on completion. Expired
   * ones count: a viewer may finish a title after its grant ran out.
   */
  async findWatchOnceForCompletion(
    userId: string,
    playableKind: PlaybackGrant['playableKind'],
    playableKey: string
  ): Promise<PlaybackGrant | null> {
    return this.repository
      .createQueryBuilder('grant')
      .where('grant.userId = :userId', { userId })
      .andWhere('grant.playableKind = :playableKind', { playableKind })
      .andWhere('grant.playableKey = :playableKey', { playableKey })
      .andWhere('grant.watchOnce = :watchOnce', { watchOnce: true })
      .orderBy('grant.createdAt', 'DESC')
      .addOrderBy('grant.id', 'DESC')
      .getOne();
  }

  /** Active grants of a user for a playable on one source, so stale grants on other files survive. */
  async findActiveForCompletion(
    userId: string,
    playableKind: PlaybackGrant['playableKind'],
    playableKey: string,
    sourceId: number,
    now: Date
  ): Promise<PlaybackGrant[]> {
    return this.repository
      .createQueryBuilder('grant')
      .where('grant.userId = :userId', { userId })
      .andWhere('grant.playableKind = :playableKind', { playableKind })
      .andWhere('grant.playableKey = :playableKey', { playableKey })
      .andWhere('grant.sourceId = :sourceId', { sourceId })
      .andWhere('grant.expiresAt > :now', { now })
      .getMany();
  }

  /** All grants for a source, regardless of watch-once flag or expiry: storage is shared. */
  async findAllForSource(sourceId: number): Promise<PlaybackGrant[]> {
    return this.repository
      .createQueryBuilder('grant')
      .where('grant.sourceId = :sourceId', { sourceId })
      .getMany();
  }

  /** When each source was last granted for playback, as epoch ms; sources never granted are left out. */
  async findLatestBySource(sourceIds: number[]): Promise<Map<number, number>> {
    const rows: Array<{ sourceId: number; at: string }> = await this.repository.query(
      `SELECT sourceId, MAX(createdAt) AS at FROM playback_grant
       WHERE sourceId IN (SELECT value FROM json_each(?)) GROUP BY sourceId`,
      [JSON.stringify(sourceIds)]
    );
    return new Map(rows.map(({ sourceId, at }) => [sourceId, sqliteTime(at)]));
  }

  /** Watch-once grants, including expired ones, in id order so the sweep can page through them. */
  async findWatchOnceGrants(afterId = 0, limit = WATCH_ONCE_SWEEP_BATCH): Promise<PlaybackGrant[]> {
    return this.repository
      .createQueryBuilder('grant')
      .where('grant.watchOnce = :watchOnce', { watchOnce: true })
      .andWhere('grant.id > :afterId', { afterId })
      .orderBy('grant.id', 'ASC')
      .take(limit)
      .getMany();
  }

  async deleteByIds(ids: number[]): Promise<void> {
    if (!ids.length) return;
    await this.repository.delete(ids);
  }

  async deleteById(id: number): Promise<void> {
    await this.repository.delete(id);
  }
}
