import { MoreThan, type Repository } from 'typeorm';

import type { Database } from '@database/database';
import { RefreshToken } from '@entities/refresh-token.entity';
import { User, type UserStatus } from '@entities/user.entity';
import { hashToken, verifyToken } from '@utils/token-hash.util';

export class RefreshTokenRepository {
  private readonly repository: Repository<RefreshToken>;

  constructor(private readonly database: Database) {
    this.repository = database.getRepository(RefreshToken);
  }

  async findById(id: string): Promise<RefreshToken | null> {
    return this.repository.findOne({
      where: { id },
      relations: { user: true },
    });
  }

  async findByToken(token: string, session: string): Promise<RefreshToken | null> {
    // Get the stored token by session (should be unique per userId+session)
    const storedTokens = await this.repository.find({
      where: { session },
      relations: { user: true },
    });

    // There can be only one token per session
    if (storedTokens.length !== 1) {
      return null;
    }

    const isValid = verifyToken(token, storedTokens[0].tokenHash);
    if (isValid) {
      return storedTokens[0];
    }

    return null;
  }

  /** The session whose token was `token` before its last rotation, if any. */
  async findByPreviousToken(token: string, session: string): Promise<RefreshToken | null> {
    const stored = await this.repository.findOne({ where: { session }, relations: { user: true } });
    if (!stored?.previousTokenHash) return null;
    return verifyToken(token, stored.previousTokenHash) ? stored : null;
  }

  async findByUser(user: User): Promise<RefreshToken[]> {
    return this.repository.find({
      where: { userId: user.id },
      relations: { user: true },
    });
  }

  /**
   * Store a new session, ending the least recently used one when there are `maxSessions` already.
   * The profile's status is read in the same transaction, so a session can't start after a block
   * or deletion ended the others: for an inactive profile (null: a missing one) nothing is stored.
   * Neither is it when `passwordHash`, which the sign-in was checked against, has been replaced.
   */
  async startSession(
    { token, ...session }: Partial<RefreshToken> & { token: string; userId: string },
    passwordHash: string,
    maxSessions: number
  ): Promise<{ status: UserStatus | 'password_changed' | null; evicted: string | null }> {
    const { userId } = session;
    return this.database.transaction(async em => {
      const user = await em.findOneBy(User, { id: userId });
      if (user?.status !== 'active') return { status: user?.status ?? null, evicted: null };
      if (user.passwordHash !== passwordHash) return { status: 'password_changed', evicted: null };
      let evicted: string | null = null;
      if ((await em.countBy(RefreshToken, { userId })) >= maxSessions) {
        const oldest = await em.findOne(RefreshToken, {
          where: { userId },
          order: { lastAccessedAt: 'ASC' },
        });
        if (oldest) {
          await em.delete(RefreshToken, oldest.id);
          evicted = oldest.session;
        }
      }
      await em.save(em.create(RefreshToken, { ...session, tokenHash: hashToken(token) }));
      await em.update(User, userId, { lastActiveAt: new Date() });
      return { status: user.status, evicted };
    });
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.repository.delete(id);
    return result.affected ? result.affected > 0 : false;
  }

  async deleteByUser(userId: string): Promise<boolean> {
    const result = await this.repository.delete({ userId });
    return result.affected ? result.affected > 0 : false;
  }

  async deleteExpired(): Promise<number> {
    const now = new Date();
    const result = await this.database.write(() =>
      this.repository.createQueryBuilder().delete().where('expiresAt < :now', { now }).execute()
    );

    return result.affected || 0;
  }

  async updateToken(
    oldToken: string,
    newToken: string,
    userId: string,
    session: string,
    expiresAt: Date,
    lastIpAddress: string,
    userAgent?: string
  ): Promise<boolean> {
    // First verify the old token exists and is valid
    const existingToken = await this.findByToken(oldToken, session);
    if (!existingToken || existingToken.userId !== userId) {
      return false;
    }

    const newTokenHash = hashToken(newToken);
    const updateFields: Partial<RefreshToken> = {
      tokenHash: newTokenHash,
      previousTokenHash: existingToken.tokenHash,
      rotatedAt: new Date(),
      expiresAt,
      lastIpAddress,
      lastAccessedAt: new Date(),
      updatedAt: new Date(),
    };

    if (userAgent) {
      updateFields.userAgent = userAgent;
    }

    return this.renew(existingToken, updateFields);
  }

  /**
   * Replaces the session's current token with `newToken`, for a client that lost the response of
   * the last rotation and presents the token before it again: the token it never received is
   * dropped, and the previous token and rotation time stay as they were, so the grace for racing
   * refreshes isn't extended. False if the session's token changed meanwhile.
   */
  async replaceRotatedToken(
    existingToken: RefreshToken,
    newToken: string,
    expiresAt: Date,
    lastIpAddress: string,
    userAgent?: string
  ): Promise<boolean> {
    const updateFields: Partial<RefreshToken> = {
      tokenHash: hashToken(newToken),
      expiresAt,
      lastIpAddress,
      lastAccessedAt: new Date(),
      updatedAt: new Date(),
    };
    if (userAgent) updateFields.userAgent = userAgent;

    return this.renew(existingToken, updateFields);
  }

  /** Change a session's token unless it changed meanwhile, and note that its profile was here. */
  private async renew(
    { tokenHash, userId, session }: RefreshToken,
    fields: Partial<RefreshToken>
  ): Promise<boolean> {
    return this.database.transaction(async em => {
      const result = await em
        .createQueryBuilder()
        .update(RefreshToken)
        .set({ ...fields, accessCount: () => 'accessCount + 1' })
        .where('tokenHash = :tokenHash AND userId = :userId AND session = :session', {
          tokenHash,
          userId,
          session,
        })
        .execute();
      if (!result.affected) return false;
      await em.update(User, userId, { lastActiveAt: new Date() });
      return true;
    });
  }

  async isChainExpired(userId: string, session: string, maxRefreshDays: number): Promise<boolean> {
    const token = await this.repository.findOne({
      where: { userId, session },
      select: ['createdAt'],
    });

    if (!token) return true;

    const maxAge = new Date();
    maxAge.setDate(maxAge.getDate() - maxRefreshDays);

    return token.createdAt < maxAge;
  }

  async saveRefreshToken(refreshToken: RefreshToken): Promise<RefreshToken> {
    return this.repository.save(refreshToken);
  }

  async findByUserAndSession(userId: string, session: string): Promise<RefreshToken | null> {
    return this.repository.findOne({
      where: { userId, session },
      relations: { user: true },
    });
  }

  /** The user's sessions that can still be renewed, last used first. */
  async findActiveByUser(userId: string): Promise<RefreshToken[]> {
    return this.repository.find({
      where: { userId, expiresAt: MoreThan(new Date()) },
      order: { lastAccessedAt: 'DESC' },
    });
  }

  /** The user's own token row, by its id. */
  async findByIdForUser(id: string, userId: string): Promise<RefreshToken | null> {
    return this.repository.findOneBy({ id, userId });
  }

  async deleteByUserAndSession(userId: string, session: string): Promise<boolean> {
    const result = await this.repository.delete({ userId, session });
    return result.affected ? result.affected > 0 : false;
  }
}
