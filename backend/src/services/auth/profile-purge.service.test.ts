jest.mock('@logger');
jest.unmock('@database/database');

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestDatabase } from '@__test-utils__/database.helpers';

import type { Database } from '@database/database';
import { AuditEventType } from '@entities/audit-log.entity';
import { MediaRating } from '@entities/media-rating.entity';
import { ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { QrLoginRequest } from '@entities/qr-login-request.entity';
import { RecentSearch } from '@entities/recent-search.entity';
import { User, UserRole } from '@entities/user.entity';
import { WatchEvent } from '@entities/watch-event.entity';
import { ProfileLibraryRepository } from '@repositories/profile-library.repository';
import { StoragePoolRepository } from '@repositories/storage-pool.repository';
import { ProfileLibraryService } from '@services/library/profile-library.service';
import { UserStorageService } from '@services/library/user-storage.service';
import { ManagedProfilesService } from '@services/profile/managed-profiles.service';
import { ProfileService } from '@services/profile/profile.service';
import { AuditLogService } from '@services/security/audit-log.service';

import { AccountLifecycleService } from './account-lifecycle.service';
import { ProfileLinksService } from './profile-links.service';
import { ProfilePurgeService } from './profile-purge.service';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe('ProfilePurgeService', () => {
  let helper: ReturnType<typeof createTestDatabase>;
  let database: Database;
  let dataDir: string;

  beforeEach(async () => {
    helper = createTestDatabase();
    database = await helper.setupTestDatabase();
    dataDir = await mkdtemp(join(tmpdir(), 'purge-'));
  });
  afterEach(async () => {
    await helper.cleanup();
    await rm(dataDir, { recursive: true, force: true });
  });

  const query = (sql: string, parameters: unknown[] = []) =>
    database.getRepository(User).query(sql, parameters);

  const setupTest = async () => {
    const config = { get: () => undefined, getOrThrow: () => dataDir } as never;
    const auditLogService = new AuditLogService(database, config);
    const profiles = new ProfileService(database, config);
    const lists = {
      purgeSubject: jest.fn().mockResolvedValue(undefined),
      getTraktAssociation: jest.fn().mockResolvedValue({ connected: true }),
      isReady: jest.fn(() => true),
      getTraktConnections: jest.fn().mockResolvedValue(null),
    };
    const mediaLoad = {
      releaseClaims: jest.fn().mockResolvedValue(undefined),
      listsClaims: jest.fn(() => false),
      listClaims: jest.fn().mockResolvedValue([]),
    };
    const onPurged = jest.fn();
    const libraryRepository = new ProfileLibraryRepository(database);
    const storage = new UserStorageService({
      pools: new StoragePoolRepository(database),
      library: libraryRepository,
      mediaLoad: mediaLoad as never,
    });
    const library = new ProfileLibraryService({
      library: libraryRepository,
      storage,
      mediaLoad,
    } as never);
    const purge = new ProfilePurgeService({
      db: database,
      library,
      lists,
      mediaLoad,
      profiles,
      auditLogService,
      onPurged,
    });
    const lifecycle = new AccountLifecycleService({
      db: database,
      authService: {
        forgetSessionChecks: jest.fn(),
        checkPassword: jest.fn(),
        sessionsRevoked: jest.fn(),
      },
      playback: { endUser: jest.fn() },
      auditLogService,
      onStatusChanged: jest.fn(),
    });
    const users = database.getUserRepository();
    const admin = await users.create({
      email: 'admin@example.com',
      passwordHash: 'x',
      role: UserRole.ADMIN,
      displayName: 'Admin',
    });
    const gone = await users.create({ email: 'gone@example.com', passwordHash: 'x' });
    const kept = await users.create({ email: 'kept@example.com', passwordHash: 'x' });
    for (const user of [gone, kept]) await fill(user, profiles, auditLogService);
    const managed = new ManagedProfilesService(database, lists as never, auditLogService, storage, {
      openByProfile: async () => new Map(),
    });
    const actor = { id: admin.id, email: admin.email };
    return {
      purge,
      lifecycle,
      managed,
      lists,
      mediaLoad,
      storage,
      onPurged,
      users,
      gone,
      kept,
      actor,
    };
  };

  /** Something of the user's in every table that can hold it. */
  const fill = async (user: User, profiles: ProfileService, audit: AuditLogService) => {
    const now = new Date();
    const later = new Date(now.getTime() + 86_400_000);
    await database.getRefreshTokenRepository().startSession(
      {
        token: `token-${user.id}`,
        userId: user.id,
        session: `session-${user.id}`,
        expiresAt: later,
        lastAccessedAt: now,
        accessCount: 1,
      },
      user.passwordHash,
      5
    );
    await database.getPlaybackGrantRepository().create({
      keyHash: `hash-${user.id}`,
      userId: user.id,
      sourceId: 7,
      playableKind: 'movie',
      playableKey: 'm:1',
      expiresAt: later,
    });
    const lists = database.getMediaListRepository();
    const list = await lists.createMediaList('Watchlist', '', 'my-watchlist', user.id);
    await lists.addItem(list.id, 'local', { mediaType: 'movie', mediaId: 1 });
    await database.getRepository(Progress).save({
      userId: user.id,
      playableKind: 'movie',
      playableKey: 'm:1',
      positionSeconds: 1,
      durationSeconds: 2,
      state: 'paused',
    });
    await database.getRepository(WatchEvent).insert({
      userId: user.id,
      playableKey: 'm:1',
      watchedAt: new Date(),
      origin: 'local',
    });
    await database
      .getRepository(MediaRating)
      .save({ userId: user.id, mediaType: 'movie', mediaId: 1, rating: 'like' });
    await database.getRepository(RecentSearch).save({
      userId: user.id,
      kind: 'query' as never,
      queryKey: 'q',
      query: 'q',
      searchedAt: now,
    });
    await database.getRepository(QrLoginRequest).save({
      approvalTokenHash: `a-${user.id}`,
      claimTokenHash: `c-${user.id}`,
      state: 'approved',
      approvedUserId: user.id,
      expiresAt: later,
    });
    await insertBare('source_journey', { id: `j${user.id.slice(1)}`, userId: user.id });
    await insertBare('source_journey_event', { journeyId: `j${user.id.slice(1)}` });
    await insertBare('notification', { userId: user.id, dedupeKey: 'd' });
    await insertBare('availability_request', { userId: user.id });
    await insertBare('storage_request', { id: `r${user.id.slice(1)}`, userId: user.id });
    await database.getRepository(ProfileLibraryItem).save({
      userId: user.id,
      playableKind: 'movie',
      playableKey: 'm:1',
      sourceId: 7,
      filePath: 'movie.mkv',
      chargedBytes: 1,
      origin: 'manual',
      state: 'ready',
      stateChangedAt: now,
    });
    await profiles.saveAvatarImage(user.id, PNG);
    await audit.logLoginAttempt({ success: true, userEmail: user.email });
  };

  /** A row with the given columns and a filler in every other required one. */
  const insertBare = async (table: string, values: Record<string, unknown>) => {
    const columns: {
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
      pk: number;
    }[] = await query(`PRAGMA table_info("${table}")`);
    const row = Object.fromEntries(
      columns
        .filter(column => column.name in values || (column.notnull && column.dflt_value === null))
        .filter(column => column.name in values || !(column.pk && column.name === 'id'))
        .map(column => [
          column.name,
          values[column.name] ?? (/int|float|real|bool/i.test(column.type) ? 1 : 'x'),
        ])
    );
    const names = Object.keys(row);
    await query(
      `INSERT INTO "${table}" (${names.map(name => `"${name}"`).join(', ')})
       VALUES (${names.map(() => '?').join(', ')})`,
      Object.values(row)
    );
  };

  /** Every table with `needle` anywhere in it. */
  const tablesWith = async (needle: string): Promise<string[]> => {
    const tables: { name: string }[] = await query(
      `SELECT name FROM sqlite_master WHERE type = 'table'`
    );
    const found: string[] = [];
    for (const { name } of tables)
      if (JSON.stringify(await query(`SELECT * FROM "${name}"`)).includes(needle)) found.push(name);
    return found.sort();
  };

  const countRows = async (tables: string[]) =>
    Promise.all(
      tables.map(async table => (await query(`SELECT COUNT(*) AS n FROM "${table}"`))[0].n)
    );

  it('leaves nothing of a deleted profile, and everything of the others', async () => {
    const { purge, lifecycle, lists, mediaLoad, onPurged, users, gone, kept, actor } =
      await setupTest();
    const links = new ProfileLinksService({
      db: database,
      lifecycle,
      auditLogService: { logSecurityEvent: jest.fn() },
    });
    await links.createResetLink(gone.id, actor);
    // Made for this address before the profile took it
    const { invitation } = await links.createInvitation({}, actor);
    await query('UPDATE profile_invitation SET email = ? WHERE id = ?', [
      gone.email,
      invitation.id,
    ]);
    const { token } = await links.createInvitation({}, actor);
    const invited = await links.acceptInvitation(token, {
      displayName: 'Eve',
      email: 'eve@example.com',
      password: 'long enough',
    });
    await query('UPDATE profile_invitation SET acceptedUserId = ? WHERE acceptedUserId = ?', [
      gone.id,
      invited.id,
    ]);
    await users.delete(invited.id);
    const keyed = await tablesWith(gone.id);
    // Guards the test itself: all of these really held something
    for (const table of [
      'password_reset',
      'playback_grant',
      'profile_library',
      'profile_invitation',
      'media_list',
      'progress',
      'source_journey',
      'storage_request',
      'users',
      'watch_event',
    ])
      expect(keyed).toContain(table);
    const keptBefore = await tablesWith(kept.id);

    await lifecycle.requestDeletion(gone.id, actor, { immediately: true });
    expect(await purge.purgeDue()).toBe(1);

    // The log keeps the bare id of what an administrator did, and no address
    expect((await tablesWith(gone.id)).filter(table => table !== 'audit_logs')).toEqual([]);
    expect(await tablesWith(gone.email)).toEqual([]);
    expect(await readdir(join(dataDir, 'avatars'))).toEqual([`${kept.id}.png`]);
    expect(await tablesWith(kept.id)).toEqual(keptBefore);
    expect(await countRows(['media_list_item', 'source_journey_event'])).toEqual([1, 1]);
    expect(lists.purgeSubject).toHaveBeenCalledWith(gone.id);
    expect(mediaLoad.releaseClaims.mock.calls).toEqual([
      [7, `user:${gone.id}:m:1`],
      [7, expect.stringMatching(/^library:/)],
    ]);
    expect(onPurged).toHaveBeenCalledTimes(1);
    // The email is free again
    expect(await users.findByEmail(gone.email)).toBeNull();
  });

  it("erases a profile's earlier addresses from the log, but not whoever uses one now", async () => {
    const { purge, lifecycle, users, gone, actor } = await setupTest();
    const log = (userEmail: string) => database.getAuditLogRepository().findByUserId(userEmail);
    await lifecycle.update(gone.id, { email: 'renamed@example.com' }, actor);
    const heir = await users.create({ email: 'gone@example.com', passwordHash: 'x' });
    await database
      .getAuditLogRepository()
      .insertMany([{ eventType: AuditEventType.LOGIN, userEmail: heir.email }]);
    expect(await log('renamed@example.com')).toHaveLength(1);

    await lifecycle.requestDeletion(gone.id, actor, { immediately: true });
    await purge.purge(gone.id);

    expect(await log('renamed@example.com')).toEqual([]);
    expect(await log(heir.email)).toHaveLength(1);
  });

  it('waits for the recovery period, and for a service that is away', async () => {
    const { purge, lifecycle, lists, users, gone, actor } = await setupTest();
    await lifecycle.requestDeletion(gone.id, actor);
    expect(await purge.purgeDue()).toBe(0);
    expect(await purge.purge(gone.id)).toBe(false);

    await users.update(gone.id, { purgeAfter: new Date(Date.now() - 1) });
    lists.purgeSubject.mockRejectedValueOnce(new Error('away'));
    await expect(purge.purgeDue()).rejects.toThrow('could not be erased');
    expect((await users.findById(gone.id))?.status).toBe('pending_deletion');

    expect(await purge.purgeDue()).toBe(1);
  });

  it('waits while audit events with the address are still to be written', async () => {
    const { purge, lifecycle, users, gone, actor } = await setupTest();
    await lifecycle.requestDeletion(gone.id, actor, { immediately: true });
    const flush = jest.spyOn(AuditLogService.prototype, 'flush').mockResolvedValueOnce(false);
    await expect(purge.purge(gone.id)).rejects.toThrow('Audit events');
    flush.mockRestore();
    expect(await users.findById(gone.id)).not.toBeNull();
    expect(await purge.purge(gone.id)).toBe(true);
  });

  it('erases once when asked twice at the same time', async () => {
    const { purge, lifecycle, onPurged, gone, actor } = await setupTest();
    await lifecycle.requestDeletion(gone.id, actor, { immediately: true });
    await Promise.all([purge.purge(gone.id), purge.purge(gone.id)]);
    expect(onPurged).toHaveBeenCalledTimes(1);
  });

  it('lists profiles with their last use, counts what deletion erases and pages the activity', async () => {
    const { purge, lifecycle, managed, lists, mediaLoad, storage, gone, kept, actor } =
      await setupTest();
    mediaLoad.listsClaims.mockReturnValue(true);
    lists.getTraktConnections.mockResolvedValueOnce([{ subjectId: gone.id, lostAt: 'then' }]);
    const listed = await managed.list();
    const of = (list: typeof listed, email: string) =>
      list.find(profile => profile.email === email)!;
    expect(listed).toHaveLength(3);
    expect([gone, kept].map(({ email }) => of(listed, email).trakt)).toEqual([
      'needs_reconnect',
      'not_connected',
    ]);
    expect(of(listed, actor.email).lastActiveAt).toBeNull();
    const lastActive = Date.parse(of(listed, gone.email).lastActiveAt!);
    expect(Math.abs(lastActive - Date.now())).toBeLessThan(5_000);
    expect(JSON.stringify(listed)).not.toContain('passwordHash');

    expect(await managed.deletionPreview(gone.id)).toEqual({
      devices: 1,
      watchlist: 1,
      progress: 1,
      ratings: 1,
      library: 1,
      libraryBytes: 1,
      // The other profile keeps the same file
      reclaimableBytes: 0,
      traktConnected: true,
    });
    lists.getTraktAssociation.mockRejectedValueOnce(new Error('away'));
    expect(await managed.deletionPreview(gone.id)).toMatchObject({ traktConnected: null });
    // Not as if it held nothing
    mediaLoad.listClaims.mockRejectedValueOnce(new Error('away'));
    storage.changed();
    expect(await managed.deletionPreview(gone.id)).toMatchObject({
      library: null,
      libraryBytes: null,
      reclaimableBytes: null,
    });
    storage.changed();

    // Signed out and without progress, the last use is still known
    await database.getRepository(Progress).delete({ userId: kept.id });
    await lifecycle.signOut(kept.id, actor);
    // From a list service that can't say how its connections do
    expect(of(await managed.list(), kept.email)).toMatchObject({
      lastActiveAt: expect.any(String),
      trakt: null,
    });

    // Events of the same millisecond have no order of their own
    await Bun.sleep(2);
    await lifecycle.requestDeletion(gone.id, actor, { immediately: true });
    await Bun.sleep(2);
    await purge.purge(gone.id);
    const { items, next } = await managed.activity();
    expect(next).toBeNull();
    expect(items.map(({ action, target }) => [action, target?.name ?? null])).toEqual([
      ['deleted', null],
      ['deletion_requested', null],
      ['signed_out', kept.email],
    ]);
    expect(items[2].actor).toEqual({ id: actor.id, name: 'Admin' });

    for (let count = 0; count < 12; count++) {
      await lifecycle.block(kept.id, actor);
      await lifecycle.unblock(kept.id, actor);
    }
    await managed.activity();
    // Events at the same time, across the page's end, are neither skipped nor repeated
    await query(`UPDATE audit_logs SET createdAt = '2026-12-27 10:00:00.000'`);
    const first = await managed.activity();
    expect(first.items).toHaveLength(20);
    const [at, id] = first.next!.split('_');
    const second = await managed.activity({ at: new Date(at), id });
    expect(second.items).toHaveLength(7);
    expect(second.next).toBeNull();
    expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(27);
  });
});
