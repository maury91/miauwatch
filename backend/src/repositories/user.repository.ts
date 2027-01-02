import { type EntityManager, IsNull, LessThanOrEqual, Not, type Repository } from 'typeorm';

import type { Database } from '@database/database';
import { PasswordReset } from '@entities/password-reset.entity';
import { RefreshToken } from '@entities/refresh-token.entity';
import { StoragePool } from '@entities/storage-pool.entity';
import { User, UserRole } from '@entities/user.entity';
import type { LanguagePreferences } from '@mytypes/language-preferences.types';
import { sqliteTime } from '@utils/sqlite-time.util';

export class UserRepository {
  private readonly repository: Repository<User>;

  constructor(private readonly database: Database) {
    this.repository = database.getRepository(User);
  }

  async findById(id: string): Promise<User | null> {
    return this.repository.findOne({
      where: { id },
      relations: { refreshTokens: true },
    });
  }

  async findAudioPreference(id: string) {
    const user = await this.repository.findOne({
      select: { languagePreferences: true },
      where: { id },
    });
    return user?.languagePreferences?.audio;
  }

  /** Whether the profile may play, and only once, for the session-creation path (no relations loaded). */
  async findPlaybackAccess(id: string): Promise<Pick<User, 'status' | 'watchOnce'> | null> {
    return this.repository.findOne({ select: { status: true, watchOnce: true }, where: { id } });
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.repository.findOne({
      where: { email },
      relations: { refreshTokens: true },
    });
  }

  /** Without a storage pool it joins the default one; an administrator, the highest. */
  async create(user: Partial<User>): Promise<User> {
    const [pool] = user.storagePoolId
      ? []
      : await this.database.getRepository(StoragePool).find({
          order: user.role === UserRole.ADMIN ? { position: 'ASC' } : { isDefault: 'DESC' },
          take: 1,
        });
    return this.repository.save(
      this.repository.create({ ...user, storagePoolId: user.storagePoolId ?? pool?.id ?? null })
    );
  }

  async update(id: string, user: Partial<User>): Promise<User | null> {
    await this.repository.update(id, user);
    return this.findById(id);
  }

  /** Change a profile by what it is now, with no other change in between. */
  async updateFrom(id: string, changesOf: (user: User) => Partial<User>): Promise<User | null> {
    await this.database.transaction(async em => {
      const user = await em.findOneBy(User, { id });
      if (user) await em.update(User, id, changesOf(user));
    });
    return this.findById(id);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.repository.delete(id);
    return result.affected ? result.affected > 0 : false;
  }

  /** The profiles nothing may run for: blocked ones and those waiting to be deleted. */
  async findInactiveIds(): Promise<string[]> {
    const users = await this.repository.find({
      select: { id: true },
      where: { status: Not('active') },
    });
    return users.map(user => user.id);
  }

  /** The profiles whose time to be erased has come. */
  async findDueForPurge(now = new Date()): Promise<Pick<User, 'id'>[]> {
    return this.repository.find({
      select: { id: true },
      where: { status: 'pending_deletion', purgeAfter: LessThanOrEqual(now) },
    });
  }

  /** Every profile, oldest first. */
  async findAll(): Promise<User[]> {
    return this.repository.find({ order: { createdAt: 'ASC', id: 'ASC' } });
  }

  /**
   * When each profile last used the server, as epoch ms: its last sign-in or session
   * refresh, or its latest progress. Profiles that never did are left out.
   */
  async findLastActive(): Promise<Map<string, number>> {
    const rows: Array<{ userId: string; at: string }> = await this.repository.query(
      `SELECT userId, MAX(at) AS at FROM (
         SELECT id AS userId, lastActiveAt AS at FROM users
         UNION ALL SELECT userId, MAX(updatedAt) AS at FROM progress GROUP BY userId
       ) WHERE at IS NOT NULL GROUP BY userId`
    );
    return new Map(rows.map(({ userId, at }) => [userId, sqliteTime(at)]));
  }

  /** How much a profile holds, as counts only: never which titles. */
  async countData(
    id: string
  ): Promise<{ devices: number; watchlist: number; progress: number; ratings: number }> {
    const [row] = await this.repository.query(
      `SELECT
         (SELECT COUNT(*) FROM refresh_tokens WHERE userId = ?1 AND expiresAt > ?2) AS devices,
         (SELECT COUNT(DISTINCT i.mediaType || i.tmdbId) FROM media_list l
            JOIN media_list_item i ON i.listId = l.id
            WHERE l.ownerKey = ?1 AND l.slug = 'my-watchlist' AND i.generation = 'local') AS watchlist,
         (SELECT COUNT(*) FROM progress WHERE userId = ?1) AS progress,
         (SELECT COUNT(*) FROM media_ratings WHERE userId = ?1) AS ratings`,
      [id, new Date().toISOString().replace('T', ' ').replace('Z', '')]
    );
    return row;
  }

  /**
   * Save a new password and end every session of the user but `keepSession`, together; returns the
   * sessions that ended. Null, changing nothing, when `verifiedHash` (what the current password was
   * checked against) was replaced or `keepSession` ended meanwhile.
   */
  async replacePassword(
    userId: string,
    verifiedHash: string,
    passwordHash: string,
    keepSession: string
  ): Promise<string[] | null> {
    return this.database.transaction(async em => {
      if (
        !(await em.existsBy(User, { id: userId, passwordHash: verifiedHash })) ||
        !(await em.existsBy(RefreshToken, { userId, session: keepSession }))
      )
        return null;
      await em.update(User, userId, { passwordHash });
      // An unused reset link would undo this change
      await em.delete(PasswordReset, { userId });
      const others = { userId, session: Not(keepSession) };
      const tokens = await em.find(RefreshToken, { where: others });
      await em.delete(RefreshToken, others);
      return tokens.map(token => token.session);
    });
  }

  /** Accounts that never had a Plushie look (created before profiles). */
  async findWithoutAvatar(): Promise<Pick<User, 'id'>[]> {
    return this.repository.find({ select: { id: true }, where: { avatar: IsNull() } });
  }

  /** Every profile's stored language preferences (profiles that never set any are left out). */
  async findLanguagePreferences(): Promise<LanguagePreferences[]> {
    const users = await this.repository.find({
      select: { id: true, languagePreferences: true },
      where: { languagePreferences: Not(IsNull()) },
    });
    return users.flatMap(user => (user.languagePreferences ? [user.languagePreferences] : []));
  }

  async findByRole(role: UserRole): Promise<User[]> {
    return this.repository.find({ where: { role } });
  }

  async saveUser(user: User): Promise<User> {
    return this.repository.save(user);
  }

  /**
   * Creates the given user as admin only when no admin exists yet.
   * The check and insert run in the same transaction, preventing a race where
   * two concurrent requests both pass the "no admin" check and both insert.
   * Returns the new User, or null if an admin already existed.
   */
  async createAdminIfNone(user: Partial<User>): Promise<User | null> {
    return this.database.transaction(async (em: EntityManager) => {
      const existing = await em.findOne(User, { where: { role: user.role } });
      if (existing) {
        return null;
      }
      const newUser = em.create(User, user);
      return em.save(User, newUser);
    });
  }
}
