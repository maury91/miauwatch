jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import type { ClaimRecord, StoragePool as PushedPool } from '@miauwatch/service-contracts';

import type { Database } from '@database/database';
import { MediaList } from '@entities/list.entity';
import { Movie } from '@entities/movie.entity';
import { Notification } from '@entities/notification.entity';
import { type LibraryState, ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { StoragePool } from '@entities/storage-pool.entity';
import { User, UserRole } from '@entities/user.entity';
import { playableKey, type PlayableRef } from '@mytypes/playable.types';
import { ProfileLibraryRepository } from '@repositories/profile-library.repository';
import { StoragePoolRepository } from '@repositories/storage-pool.repository';
import { NotificationService } from '@services/notifications/notification.service';

import { LibraryCleanupService } from './library-cleanup.service';
import { LibraryReconciler } from './library-reconciler.service';
import { LibraryViewService } from './library-view.service';
import { libraryClaimKey, ProfileLibraryService } from './profile-library.service';
import { StorageNoticesService } from './storage-notices.service';
import { StorageRequestsService } from './storage-requests.service';
import { UserStorageService } from './user-storage.service';

const HOUR = 60 * 60 * 1000;
const movie = (mediaId: number): PlayableRef => ({ kind: 'movie', mediaId });
const episode = (episodeNumber: number): PlayableRef => ({
  kind: 'episode',
  showMediaId: 9,
  seasonNumber: 1,
  episodeNumber,
});

/** What media-load holds: claims by file, and the files that are complete. */
class FakeMediaLoad {
  claims: Array<Omit<ClaimRecord, 'complete' | 'storedBytes'>> = [];
  complete = new Set<string>();
  sizes = new Map<string, number>();
  supported = true;
  /** Thrown by the next claim, or by every call while it is unreachable. */
  refuse: Error | null = null;
  unreachable = false;
  /** The network is cut off: files are claimed, and nothing downloads them. */
  fenced = false;
  downloading = 0;

  constructor(private readonly now: () => number) {}

  private answer(): void {
    if (this.unreachable) throw new Error('media-load is unreachable');
  }
  pools: PushedPool[] = [];
  budget = 3_000;
  /** What downloads settle at; an older media-load names none. */
  target: number | undefined;

  listsClaims = () => this.supported;
  setStoragePools = async (pools: PushedPool[]) => {
    this.answer();
    this.pools = pools;
  };
  getInventory = async () => {
    this.answer();
    return { storageBudgetBytes: this.budget, storageTargetBytes: this.target };
  };
  predownload = async (
    { source, filePath }: { source: { id: number }; filePath: string },
    { kind, ownerKey }: { kind: ClaimRecord['kind']; ownerKey: string }
  ) => {
    this.answer();
    if (this.refuse) throw this.refuse;
    await this.releaseClaims(source.id, ownerKey, kind);
    this.claims.push({
      sourceId: source.id,
      filePath,
      kind,
      ownerKey,
      createdAt: new Date(this.now()).toISOString(),
      bytes: this.sizes.get(`${source.id}|${filePath}`) ?? null,
    } as never);
    if (this.fenced) return false;
    this.downloading++;
    return true;
  };
  releaseClaims = async (sourceId: number, ownerKey?: string, kind?: string) => {
    this.answer();
    this.claims = this.claims.filter(
      claim =>
        claim.sourceId !== sourceId ||
        (ownerKey !== undefined && claim.ownerKey !== ownerKey) ||
        (kind !== undefined && claim.kind !== kind)
    );
  };
  isFileComplete = async (sourceId: number, filePath: string) => {
    this.answer();
    return this.complete.has(`${sourceId}|${filePath}`);
  };
  listClaims = async (kinds: string[]): Promise<ClaimRecord[]> => {
    this.answer();
    return this.claims
      .filter(({ kind }) => kinds.includes(kind))
      .map(claim => {
        const complete = this.complete.has(`${claim.sourceId}|${claim.filePath}`);
        return { ...claim, complete, storedBytes: complete ? (claim.bytes ?? 0) : 0 };
      });
  };
  resolveLayout = async (source: { id: number }) => ({
    files: [...this.sizes]
      .filter(([file]) => file.startsWith(`${source.id}|`))
      .map(([file, length]) => ({ path: file.split('|')[1], length })),
  });
}

describe('profile library', () => {
  let helper: ReturnType<typeof createTestDatabase>;
  let database: Database;

  beforeEach(async () => {
    helper = createTestDatabase();
    database = await helper.setupTestDatabase();
  });
  afterEach(() => helper.cleanup());

  const setupTest = async () => {
    const clock = { now: Date.now() };
    const now = () => clock.now;
    const users = database.getUserRepository();
    const create = (name: string, changes: Partial<User> = {}) =>
      users.create({
        email: `${name}@example.com`,
        passwordHash: 'x',
        role: UserRole.USER,
        ...changes,
      });
    const ann = await create('ann', { autoDownloadWatchlist: true });
    const bob = await create('bob', { autoDownloadWatchlist: true });
    const admin = await create('admin', { role: UserRole.ADMIN });
    const pools = database.getRepository(StoragePool);
    await pools.clear();
    /** Put users in a pool of their own, above the others unless `position` says otherwise. */
    const share = async (maxBytes: number | null, users: User[], position = 0) => {
      const { id } = await pools.save({ name: 'Pool', position, maxBytes });
      for (const { id: userId } of users)
        await database.getRepository(User).update(userId, { storagePoolId: id });
      storage.changed();
      return id;
    };

    const mediaLoad = new FakeMediaLoad(now);
    /** Where each title is: movies in a source of their own, the season's episodes in source 9. */
    const files = new Map<string, { sourceId: number; filePath: string }>();
    const offer = (playable: PlayableRef, sourceId: number, bytes: number) => {
      const filePath = `${playableKey(playable)}.mkv`;
      files.set(playableKey(playable), { sourceId, filePath });
      mediaLoad.sizes.set(`${sourceId}|${filePath}`, bytes);
      return { source: { id: sourceId } as never, filePath, matchKind: 'movie' as const };
    };
    for (const [id, bytes] of [
      [1, 60],
      [2, 60],
      [3, 30],
    ] as const)
      offer(movie(id), id, bytes);
    for (const number of [1, 2, 3]) offer(episode(number), 9, 40);

    const library = new ProfileLibraryRepository(database);
    const notifications = new NotificationService(database);
    const storage = new UserStorageService({
      pools: new StoragePoolRepository(database),
      library,
      mediaLoad: mediaLoad as never,
      now,
    });
    await share(100, [ann], 0);
    await share(100, [bob], 1);
    const notices = new StorageNoticesService({ db: database, storage, notifications });
    const onRoom = jest.fn();
    const downloadMovie = jest.fn();
    const service = new ProfileLibraryService({
      db: database,
      library,
      sources: { findById: async (id: number) => ({ id, hasVideo: true }) as never },
      mediaLoad: mediaLoad as never,
      storage,
      notices,
      onRoom,
      downloadMovie,
      now,
    });
    const movieOwners = jest.fn(async (): Promise<string[]> => []);
    const retryLater = jest.fn();
    const reconciler = new LibraryReconciler({
      retryLater,
      db: database,
      library,
      service,
      storage,
      mediaLoad: mediaLoad as never,
      notices,
      watchlists: { movieOwners, downloadMovie },
      now,
    });
    const onStorageChanged = jest.fn();
    const requests = new StorageRequestsService({
      db: database,
      notifications,
      auditLogService: { logSecurityEvent: jest.fn() },
      isLimited: async userId => (await storage.sharedSpace(userId)) !== null,
      onStorageChanged,
    });
    const view = new LibraryViewService({
      db: database,
      library,
      storage,
      requests,
      now,
    });
    const cleanup = new LibraryCleanupService({ db: database, view, service, notifications, now });
    const watchlist = async (user: User, playable: PlayableRef) => {
      const lists = database.getMediaListRepository();
      const list =
        (await database
          .getRepository(MediaList)
          .findOneBy({ slug: 'my-watchlist', ownerKey: user.id })) ??
        (await lists.createMediaList('Watchlist', '', 'my-watchlist', user.id));
      await lists.addItem(
        list.id,
        'local',
        playable.kind === 'movie'
          ? { mediaType: 'movie', mediaId: playable.mediaId }
          : { mediaType: 'tv', mediaId: playable.showMediaId }
      );
    };
    /** What media-load keeps because a user watched a title, or may watch it next. */
    const claim = (user: User, playable: PlayableRef, kind: 'prefetch' | 'watched' = 'watched') => {
      const { sourceId, filePath } = files.get(playableKey(playable))!;
      mediaLoad.claims.push({
        sourceId,
        filePath,
        kind,
        ownerKey: `${kind === 'watched' ? 'user' : 'next'}:${user.id}:${playableKey(playable)}`,
        createdAt: new Date(now()).toISOString(),
        bytes: mediaLoad.sizes.get(`${sourceId}|${filePath}`)!,
      });
      storage.changed();
    };
    return {
      ann,
      bob,
      admin,
      clock,
      mediaLoad,
      offer,
      library,
      service,
      reconciler,
      requests,
      view,
      cleanup,
      notices,
      notifications,
      onStorageChanged,
      onRoom,
      downloadMovie,
      movieOwners,
      retryLater,
      storage,
      watchlist,
      claim,
      share,
      usage: async (user: User) => {
        storage.changed();
        return (await storage.holdings()).usage(user.id);
      },
      /** The title is on the user's watchlist, and was found. */
      keep: async (user: User, playable: PlayableRef) => {
        await watchlist(user, playable);
        const { sourceId, filePath } = files.get(playableKey(playable))!;
        const target = { source: { id: sourceId } as never, filePath, matchKind: 'movie' as const };
        return service.keepAutomatically(playable, [user.id], target, false);
      },
      states: async (user: User) =>
        Object.fromEntries(
          (await library.findByUser(user.id)).map(item => [item.playableKey, item.state])
        ),
      item: async (user: User, playable: PlayableRef) =>
        (await library.findByPlayable(playable, [user.id]))[0],
      finish: (playable: PlayableRef) => {
        const { sourceId, filePath } = files.get(playableKey(playable))!;
        mediaLoad.complete.add(`${sourceId}|${filePath}`);
        storage.changed();
      },
      notified: async (user: User) =>
        (await database.getRepository(Notification).findBy({ userId: user.id })).map(
          ({ type }) => type as string
        ),
      watch: (
        user: User,
        playable: PlayableRef,
        updatedAt = new Date(),
        state: Progress['state'] = 'completed'
      ) =>
        database.getRepository(Progress).save({
          userId: user.id,
          playableKind: playable.kind,
          playableKey: playableKey(playable),
          positionSeconds: 9,
          durationSeconds: 10,
          state,
          updatedAt,
        }),
      setUser: (user: User, changes: Partial<User>) =>
        database.getRepository(User).update(user.id, changes),
    };
  };
  type Test = Awaited<ReturnType<typeof setupTest>>;
  const claimsOf = ({ mediaLoad }: Test, item: ProfileLibraryItem) =>
    mediaLoad.claims.filter(claim => claim.ownerKey === libraryClaimKey(item));

  describe('what counts for a user', () => {
    it('is everything held for them, a shared file in equal parts in their pool', async () => {
      const test = await setupTest();
      await test.share(500, [test.ann, test.bob]);
      await test.keep(test.ann, movie(1));
      test.claim(test.ann, movie(2));
      test.claim(test.ann, episode(1), 'prefetch');
      expect(await test.usage(test.ann)).toBe(160);
      test.claim(test.bob, movie(2));
      expect(await test.usage(test.ann)).toBe(130);
      expect(await test.usage(test.bob)).toBe(30);

      const holdings = await test.storage.holdings();
      expect(holdings.poolUsageOf(test.bob.id)).toBe(160);
      expect(holdings.totals()).toEqual({ keptBytes: 220, distinctBytes: 160 });
      expect(holdings.countUsersBySource()).toEqual(
        new Map([
          [1, 1],
          [2, 2],
          [9, 1],
        ])
      );
    });

    it('is nothing for what a higher pool holds too', async () => {
      const test = await setupTest();
      test.claim(test.bob, movie(1));
      expect(await test.usage(test.bob)).toBe(60);
      test.claim(test.ann, movie(1));
      expect(await test.usage(test.bob)).toBe(0);
      expect(await test.usage(test.ann)).toBe(60);
      // It fits a pool that is full
      await test.share(10, [test.bob], 2);
      expect(await test.keep(test.bob, movie(1))).toBe('started');
    });

    it('is a file once, for whatever titles and reasons it is held', async () => {
      const test = await setupTest();
      await test.keep(test.ann, movie(1));
      test.claim(test.ann, movie(1));
      expect(await test.usage(test.ann)).toBe(60);
      const target = test.offer(episode(1), 9, 40);
      for (const number of [1, 2])
        await test.service.keepAutomatically(episode(number), [test.ann.id], target, false);
      expect(await test.usage(test.ann)).toBe(100);
      expect(await test.service.remove(test.ann.id, ['e:9:1:1'])).toEqual({
        items: 1,
        recoveredBytes: 0,
      });
      expect(await test.usage(test.ann)).toBe(100);
    });

    it('is only the watchlist while media-load can not say', async () => {
      const test = await setupTest();
      await test.keep(test.ann, movie(1));
      test.claim(test.ann, movie(2));
      test.mediaLoad.unreachable = true;
      expect(await test.usage(test.ann)).toBe(60);
      expect((await test.storage.holdings()).known).toBe(false);
      expect(await test.view.summary(test.ann.id)).toMatchObject({
        usedBytes: 60,
        available: false,
      });
      // What can't be let go is not said to be gone
      await expect(test.service.remove(test.ann.id, ['m:2'])).rejects.toMatchObject({
        status: 503,
      });
    });

    it('is shown beside what others of a limited pool hold', async () => {
      const test = await setupTest();
      await test.share(500, [test.ann, test.bob]);
      test.claim(test.ann, movie(1));
      test.claim(test.bob, movie(3));
      test.storage.changed();
      expect(await test.view.summary(test.ann.id)).toMatchObject({
        usedBytes: 60,
        shared: { usedBytes: 90, maxBytes: 500 },
      });
      expect(await test.view.summary(test.admin.id)).toMatchObject({ shared: null });
    });

    it('goes by the pools media-load is told, the highest first', async () => {
      const test = await setupTest();
      await test.reconciler.reconcile();
      expect(test.mediaLoad.pools).toEqual([
        { userIds: [test.ann.id], maxBytes: 100, guaranteedBytes: 0 },
        { userIds: [test.bob.id], maxBytes: 100, guaranteedBytes: 0 },
      ]);
    });
  });

  describe('downloading a watchlist', () => {
    it('charges a title, claims it for its user and notes when it is there', async () => {
      const test = await setupTest();
      expect(await test.keep(test.ann, movie(1))).toBe('started');
      const item = await test.item(test.ann, movie(1));
      expect(item).toMatchObject({ state: 'downloading', chargedBytes: 60 });
      expect(claimsOf(test, item)).toEqual([
        expect.objectContaining({
          kind: 'watchlist',
          ownerKey: `library:${test.ann.id}:${item.id}`,
        }),
      ]);
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.item(test.ann, movie(1))).toMatchObject({
        state: 'ready',
        completedAt: expect.any(Date),
      });
      await test.keep(test.ann, movie(1));
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('lets one of two downloads have the last space', async () => {
      const test = await setupTest();
      const outcomes = await Promise.all([
        test.service.keepAutomatically(movie(1), [test.ann.id], test.offer(movie(1), 1, 60), false),
        test.service.keepAutomatically(movie(2), [test.ann.id], test.offer(movie(2), 2, 60), false),
      ]);
      expect(outcomes.sort()).toEqual(['started', 'waiting']);
      expect(await test.usage(test.ann)).toBe(60);
    });

    it('counts what another profile reserved since the holdings were read', async () => {
      const test = await setupTest();
      await test.share(100, [test.ann, test.bob]);
      const holdings = await test.storage.holdings();
      const reserve = ({ id }: User, sourceId: number) =>
        test.library.reserve({
          userId: id,
          playable: movie(sourceId),
          file: { sourceId, filePath: `m:${sourceId}.mkv`, bytes: 60 },
          holdings,
          maxBytes: 100,
          target: null,
        });
      expect((await reserve(test.ann, 1)).status).toBe('reserved');
      expect((await reserve(test.bob, 2)).status).toBe('waiting');
      // The same file takes no more room
      expect((await reserve(test.bob, 1)).status).toBe('reserved');
    });

    it('is for the profiles that turned it on and may download', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { autoDownloadWatchlist: false });
      const all = [test.ann.id, test.bob.id];
      expect(await test.service.automaticProfiles(all)).toEqual([test.bob.id]);
      await test.setUser(test.bob, { canDownload: false });
      expect(await test.service.automaticProfiles(all)).toEqual([]);
    });

    it('waits while what was watched fills the limit, and starts once there is room', async () => {
      const test = await setupTest();
      test.claim(test.bob, movie(1));
      expect(await test.keep(test.bob, movie(2))).toBe('waiting');
      expect(await test.item(test.bob, movie(2))).toMatchObject({
        state: 'awaiting_storage',
        stateReason: 'quota',
      });
      expect(await test.service.automaticNeed(movie(2), [test.bob.id])).toBe('waiting');
      expect(await test.usage(test.bob)).toBe(60);

      await test.service.remove(test.bob.id, ['m:1']);
      expect(test.mediaLoad.claims).toEqual([]);
      expect(test.onRoom).toHaveBeenCalled();
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
    });

    it('takes no room for what its pool holds already', async () => {
      const test = await setupTest();
      test.claim(test.bob, movie(1));
      await test.share(50, [test.ann, test.bob]);
      // Over the maximum, but no more room is needed
      expect(await test.keep(test.bob, movie(1))).toBe('started');
      expect(await test.keep(test.ann, movie(1))).toBe('started');
      expect(await test.usage(test.ann)).toBe(30);
      expect(await test.keep(test.ann, movie(3))).toBe('waiting');
    });

    it('is up to an equal share once the server is full, whatever the pool may hold', async () => {
      const test = await setupTest();
      await test.share(null, [test.ann, test.bob]);
      test.mediaLoad.target = 140;
      test.claim(test.ann, movie(1));
      test.claim(test.ann, movie(2));
      // 140 for three: bob holds less than the 46 each could, and then would hold more
      expect(await test.keep(test.bob, movie(3))).toBe('started');
      expect(await test.keep(test.bob, episode(1))).toBe('waiting');
      expect(await test.keep(test.ann, episode(2))).toBe('waiting');
    });

    it('starts when a limit changes while the libraries are being checked', async () => {
      const test = await setupTest();
      await test.keep(test.bob, movie(1));
      await test.keep(test.bob, movie(2));
      const reserve = test.library.reserve.bind(test.library);
      jest.spyOn(test.library, 'reserve').mockImplementationOnce(async (...args) => {
        const refused = await reserve(...args);
        // Too late for this run, which has just found no room
        await test.share(150, [test.bob]);
        test.reconciler.reconcileSoon();
        return refused;
      });
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
      expect(test.retryLater).not.toHaveBeenCalled();
    });

    it('stays away once removed, and comes back with the watchlist entry', async () => {
      const test = await setupTest();
      await test.keep(test.bob, movie(1));
      await test.service.remove(test.bob.id, ['m:1']);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'declined' });
      expect(await test.service.automaticNeed(movie(1), [test.bob.id])).toBe('kept');
      await test.reconciler.reconcile();
      expect(test.mediaLoad.claims).toEqual([]);
      expect((await test.view.summary(test.bob.id))!.movies.count).toBe(0);

      await test.service.watchlistRemoved(test.bob.id, 'movie', 1);
      expect(await test.service.automaticNeed(movie(1), [test.bob.id])).toBe('wanted');
    });

    it('does not bring back a watched title that was removed while listed', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, movie(1));
      test.claim(test.bob, movie(1));
      test.claim(test.bob, movie(2));
      await test.service.remove(test.bob.id, ['m:1', 'm:2']);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'declined' });
      expect(await test.keep(test.bob, movie(1))).toBe('waiting');
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('goes when it was reserved while its title was removed', async () => {
      const test = await setupTest();
      test.claim(test.bob, movie(1));
      await test.watchlist(test.bob, movie(1));
      const find = test.library.findWatchlistKeys.bind(test.library);
      jest.spyOn(test.library, 'findWatchlistKeys').mockImplementationOnce(async () => {
        const keys = await find();
        await test.service.keepAutomatically(
          movie(1),
          [test.bob.id],
          test.offer(movie(1), 1, 60),
          false
        );
        return keys;
      });
      await test.service.remove(test.bob.id, ['m:1']);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'declined' });
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('stays removed when that comes while it is started', async () => {
      const test = await setupTest();
      await test.keep(test.bob, movie(1));
      await test.keep(test.bob, movie(2));
      await test.service.remove(test.bob.id, ['m:1']);
      const waiting = await test.item(test.bob, movie(2));
      const storedTarget = test.service.storedTarget.bind(test.service);
      test.service.storedTarget = async item => {
        await test.library.markRemoved([waiting.id], 'removing');
        return storedTarget(item);
      };
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'declined', 'm:2': 'removing' });
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('tells a lost file from a full disk', async () => {
      const test = await setupTest();
      test.mediaLoad.refuse = Object.assign(new Error('gone'), { code: 'source_file_unavailable' });
      expect(await test.keep(test.bob, movie(1))).toBe('no_source');
      test.mediaLoad.refuse = new Error('Insufficient storage capacity');
      expect(await test.keep(test.bob, movie(2))).toBe('no_room');
    });

    it('goes later when nobody noticed that the watchlist entry went', async () => {
      const test = await setupTest();
      await test.service.keepAutomatically(
        movie(1),
        [test.bob.id],
        test.offer(movie(1), 1, 60),
        false
      );
      await test.keep(test.bob, movie(3));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:3': 'downloading' });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('goes with the watchlist entry, and leaves what was watched', async () => {
      const test = await setupTest();
      await test.keep(test.bob, movie(1));
      await test.keep(test.bob, movie(3));
      test.claim(test.bob, movie(1));
      for (const id of [1, 3]) await test.service.watchlistRemoved(test.bob.id, 'movie', id);
      expect(await test.states(test.bob)).toEqual({});
      expect(test.mediaLoad.claims.map(({ kind }) => kind)).toEqual(['watched']);
    });

    it('drops an episode once it is watched', async () => {
      const test = await setupTest();
      await test.keep(test.bob, episode(1));
      test.finish(episode(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'e:9:1:1': 'ready' });
      await test.watch(test.bob, episode(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({});
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('looks for the movies when turned on, and stops waiting when off', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, movie(2));
      await test.service.automaticChanged(test.bob.id);
      expect(test.downloadMovie).toHaveBeenCalledWith(2);
      await test.keep(test.bob, movie(1));
      await test.keep(test.bob, movie(2));
      await test.setUser(test.bob, { autoDownloadWatchlist: false });
      await test.service.automaticChanged(test.bob.id);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'downloading' });
    });

    it.each([
      ['for a blocked profile', { status: 'blocked' }, { status: 'active' }],
      ['without permission to download', { canDownload: false }, { canDownload: true }],
    ] as const)('stops %s, keeps what is finished, and goes on after', async (_, off, on) => {
      const test = await setupTest();
      await test.share(150, [test.bob]);
      await test.keep(test.bob, movie(1));
      await test.keep(test.bob, movie(2));
      test.finish(movie(1));
      await test.reconciler.reconcile();
      await test.setUser(test.bob, off);
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'ready', 'm:2': 'awaiting_storage' });
      expect(await test.service.automaticProfiles([test.bob.id])).toEqual([]);
      expect(test.mediaLoad.claims).toHaveLength(1);
      await test.setUser(test.bob, on);
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
    });
  });

  describe('removing', () => {
    it('lets go of every hold on a title, and keeps the file for others', async () => {
      const test = await setupTest();
      await test.share(500, [test.ann, test.bob]);
      await test.keep(test.ann, movie(1));
      test.claim(test.ann, movie(1));
      await test.keep(test.bob, movie(1));
      expect(
        await test.service.remove(test.ann.id, ['m:1'], { dryRun: true, role: UserRole.ADMIN })
      ).toEqual({ items: 1, recoveredBytes: 30, reclaimableBytes: 0 });
      // Someone who isn't an administrator learns nothing of other profiles
      expect(await test.service.remove(test.ann.id, ['m:1'])).toEqual({
        items: 1,
        recoveredBytes: 30,
      });
      expect(await test.usage(test.ann)).toBe(0);
      expect(await test.usage(test.bob)).toBe(60);
      expect(test.mediaLoad.claims).toHaveLength(1);
      // What is not there for the profile is not its own to remove
      expect((await test.service.remove(test.ann.id, ['m:1'])).items).toBe(0);
      expect(
        await test.service.remove(test.bob.id, ['m:1'], { role: UserRole.ADMIN })
      ).toMatchObject({ reclaimableBytes: 60 });
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('keeps the other episodes of a pack', async () => {
      const test = await setupTest();
      await test.keep(test.ann, episode(1));
      await test.keep(test.ann, episode(2));
      await test.service.remove(test.ann.id, ['e:9:1:1']);
      expect(test.mediaLoad.claims.map(({ filePath }) => filePath)).toEqual(['e:9:1:2.mkv']);
    });

    it('releases everything of a profile that is erased, and nothing of another', async () => {
      const test = await setupTest();
      await test.keep(test.ann, movie(1));
      test.claim(test.ann, movie(2));
      test.claim(test.ann, episode(1), 'prefetch');
      test.claim(test.bob, movie(2));
      await test.service.releaseAll(test.ann.id);
      expect(test.mediaLoad.claims).toEqual([
        expect.objectContaining({ ownerKey: `user:${test.bob.id}:m:2` }),
      ]);
      test.mediaLoad.unreachable = true;
      await expect(test.service.releaseAll(test.bob.id)).rejects.toThrow();
    });
  });

  describe('reconciling', () => {
    it('finishes a download interrupted before its claim', async () => {
      const test = await setupTest();
      await test.watchlist(test.ann, movie(1));
      await test.service.reserve({
        userId: test.ann.id,
        playable: movie(1),
        file: { sourceId: 1, filePath: 'm:1.mkv', bytes: 60 },
      });
      test.mediaLoad.unreachable = true;
      await expect(test.reconciler.reconcile()).rejects.toThrow('unreachable');
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'reserved' });
      expect(await test.usage(test.ann)).toBe(60);

      test.mediaLoad.unreachable = false;
      await test.reconciler.reconcile();
      // Whoever reserved it may still be starting it
      expect(test.mediaLoad.claims).toEqual([]);
      test.clock.now += HOUR;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('finishes a removal media-load never heard of', async () => {
      const test = await setupTest();
      await test.keep(test.ann, movie(1));
      test.mediaLoad.unreachable = true;
      await test.service.watchlistRemoved(test.ann.id, 'movie', 1);
      expect(await test.usage(test.ann)).toBe(0);
      expect((await test.view.list(test.ann.id, LIST)).total).toBe(0);
      test.mediaLoad.unreachable = false;
      expect(test.mediaLoad.claims).toHaveLength(1);
      expect((await test.view.list(test.ann.id, LIST)).total).toBe(0);
      await test.reconciler.reconcile();
      expect(test.mediaLoad.claims).toEqual([]);
      expect(await test.states(test.ann)).toEqual({});
    });

    it('leaves a run that failed to the job queue', async () => {
      const test = await setupTest();
      test.mediaLoad.unreachable = true;
      test.reconciler.reconcileSoon();
      await expect(test.reconciler.reconcile()).rejects.toThrow('unreachable');
      expect(test.retryLater).toHaveBeenCalledTimes(1);
    });

    it('frees the space of an evicted download, and tries again a day later', async () => {
      const test = await setupTest();
      await test.keep(test.bob, movie(2));
      test.mediaLoad.claims = [];
      await test.reconciler.reconcile();
      expect(await test.item(test.bob, movie(2))).toMatchObject({
        state: 'awaiting_storage',
        stateReason: 'disk',
      });
      expect(await test.usage(test.bob)).toBe(0);
      // Not asked for at once: something else needed the room
      test.clock.now += HOUR;
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('awaiting_storage');
      test.clock.now += 25 * HOUR;
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
    });

    it('claims again with the profile what was claimed without it', async () => {
      const test = await setupTest();
      await test.keep(test.ann, movie(1));
      test.finish(movie(1));
      await test.reconciler.reconcile();
      const item = await test.item(test.ann, movie(1));
      test.mediaLoad.claims[0].ownerKey = `library:${item.id}`;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'ready' });
      expect(test.mediaLoad.claims).toEqual([
        expect.objectContaining({ ownerKey: libraryClaimKey(item) }),
      ]);
    });

    it('starts again what was claimed while the network was cut off', async () => {
      const test = await setupTest();
      test.mediaLoad.fenced = true;
      await test.keep(test.ann, movie(1));
      const item = await test.item(test.ann, movie(1));
      expect(item.state).toBe('reserved');
      expect(claimsOf(test, item)).toHaveLength(1);
      test.mediaLoad.fenced = false;
      test.clock.now += HOUR;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });
      expect(test.mediaLoad.downloading).toBe(1);
    });

    it('releases the claim of a download removed while it was made', async () => {
      const test = await setupTest();
      test.mediaLoad.fenced = true;
      const { predownload } = test.mediaLoad;
      test.mediaLoad.predownload = async (...args) => {
        await test.service.watchlistRemoved(test.ann.id, 'movie', 1);
        return predownload(...args);
      };
      await test.keep(test.ann, movie(1));
      expect(await test.states(test.ann)).toEqual({});
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('charges the real size of a file, and keeps it also beyond the limit', async () => {
      const test = await setupTest();
      await test.keep(test.ann, movie(1));
      test.mediaLoad.claims[0].bytes = 170;
      await test.reconciler.reconcile();
      expect(await test.item(test.ann, movie(1))).toMatchObject({
        state: 'downloading',
        chargedBytes: 170,
      });
      expect(await test.usage(test.ann)).toBe(170);
    });

    it('releases claims nobody has a download for, and adopts those from before', async () => {
      const test = await setupTest();
      const claim = (sourceId: number, ownerKey: string) =>
        test.mediaLoad.claims.push({
          sourceId,
          filePath: `m:${sourceId}.mkv`,
          kind: 'watchlist',
          ownerKey,
          bytes: 60,
          createdAt: new Date(test.clock.now - 2 * HOUR).toISOString(),
        });
      claim(1, libraryClaimKey({ id: 'gone', userId: test.ann.id }));
      claim(1, 'library:gone');
      claim(2, 'watchlist:movie:2');
      claim(3, 'watchlist:movie:3');
      claim(9, 'watchlist:tv:9');
      await test.setUser(test.ann, { autoDownloadWatchlist: false });
      test.movieOwners.mockImplementation((async (id: number) =>
        id === 2 ? [test.bob.id] : [test.ann.id]) as never);
      await test.reconciler.reconcile();
      expect(test.downloadMovie.mock.calls).toEqual([[2]]);
      // Its profiles' own downloads take over before the old claim goes
      expect(test.mediaLoad.claims.map(({ ownerKey }) => ownerKey)).toEqual([
        'watchlist:movie:2',
        'watchlist:tv:9',
      ]);
      await test.keep(test.bob, movie(2));
      await test.reconciler.reconcile();
      expect(test.mediaLoad.claims.map(({ ownerKey }) => ownerKey)).toEqual([
        'watchlist:tv:9',
        libraryClaimKey(await test.item(test.bob, movie(2))),
      ]);
    });

    it('only notes finished downloads with a media-load that lists no claims', async () => {
      const test = await setupTest();
      test.mediaLoad.supported = false;
      await test.keep(test.bob, movie(1));
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'ready' });
    });
  });

  it('tells the profiles whose download an administrator deleted', async () => {
    const test = await setupTest();
    await test.keep(test.ann, movie(1));
    await test.keep(test.bob, movie(1));
    await test.keep(test.ann, movie(3));
    expect(await test.service.sourceRemoved(1)).toBe(2);
    // Not at once again
    expect(await test.states(test.ann)).toEqual({ 'm:1': 'declined', 'm:3': 'downloading' });
    for (const user of [test.ann, test.bob])
      expect(await test.notified(user)).toContain('library_removed');
  });

  it('warns once when the storage gets full, and again after there was room', async () => {
    const test = await setupTest();
    const warnings = async () =>
      (await test.notified(test.ann)).filter(type => type === 'storage_almost_full').length;
    test.claim(test.ann, movie(1));
    await test.notices.usageChanged(test.ann.id);
    expect(await warnings()).toBe(0);
    // One that could not be sent is tried again
    const failing = jest.spyOn(test.notifications, 'aboutStorage');
    failing.mockRejectedValueOnce(new Error('no'));
    expect(await test.keep(test.ann, movie(3))).toBe('started');
    expect(await warnings()).toBe(0);
    await test.notices.usageChanged(test.ann.id);
    expect(await warnings()).toBe(1);
    // Not taken for room while media-load does not answer
    test.mediaLoad.unreachable = true;
    test.storage.changed();
    await test.notices.usageChanged(test.ann.id);
    test.mediaLoad.unreachable = false;
    test.storage.changed();
    await test.notices.usageChanged(test.ann.id);
    expect(await warnings()).toBe(1);
    await test.service.watchlistRemoved(test.ann.id, 'movie', 3);
    await Bun.sleep(2);
    await test.keep(test.ann, movie(3));
    expect(await warnings()).toBe(2);
  });

  const LIST = { sort: 'size', order: 'desc', offset: 0, limit: 10 } as const;

  it('warns again whoever shares the space, once someone made room', async () => {
    const test = await setupTest();
    await test.share(100, [test.ann, test.bob]);
    test.claim(test.ann, movie(1));
    test.claim(test.bob, movie(3));
    await test.notices.usageChanged(test.ann.id);
    await test.notices.usageChanged(test.bob.id);
    const sent = async (user: User) =>
      (await database.getUserRepository().findById(user.id))?.storageNoticeSent;
    expect([await sent(test.ann), await sent(test.bob)]).toEqual([true, true]);
    await test.service.remove(test.bob.id, ['m:3']);
    expect([await sent(test.ann), await sent(test.bob)]).toEqual([false, false]);
  });

  describe('cleaning up', () => {
    const DAY = 24 * HOUR;

    it('suggests what was watched or lies unused, the largest first', async () => {
      const test = await setupTest();
      for (const title of [movie(1), movie(3), episode(1), episode(2)]) {
        test.claim(test.ann, title);
        test.finish(title);
      }
      const suggested = async () =>
        (await test.view.summary(test.ann.id))!.suggestions.map(
          ({ kind, mediaId, reason, bytes, ids }) => [kind, mediaId, reason, bytes, ids.length]
        );
      const later = new Date(Date.now() + 1000);
      await test.watch(test.ann, movie(3), later);
      await test.watch(test.ann, episode(1), later);
      // One episode of the show is not watched
      expect(await suggested()).toEqual([['movie', 3, 'watched', 30, 1]]);
      await test.watch(test.ann, episode(2), later);
      expect(await suggested()).toEqual([
        ['show', 9, 'watched', 80, 2],
        ['movie', 3, 'watched', 30, 1],
      ]);
      test.clock.now += 61 * DAY;
      expect(await suggested()).toContainEqual(['movie', 1, 'unused', 60, 1]);
    });

    it('lets go of what was watched long enough ago, for profiles that chose so', async () => {
      const test = await setupTest();
      const titles = [movie(1), episode(1), episode(2), episode(3)];
      const later = new Date(Date.now() + 1000);
      for (const user of [test.ann, test.bob])
        for (const title of titles) {
          test.claim(user, title);
          await test.watch(user, title, later, title === titles[3] ? 'playing' : 'completed');
        }
      await test.setUser(test.ann, { libraryCleanupDays: 7 });
      const held = async (user: User) =>
        (await test.view.list(user.id, LIST)).items.map(({ id }) => id);

      test.clock.now += 6 * DAY;
      await test.cleanup.cleanUp();
      expect(await held(test.ann)).toHaveLength(4);
      test.clock.now += 2 * DAY;
      await test.cleanup.cleanUp();
      await test.cleanup.cleanUp();
      expect(await held(test.ann)).toEqual(['e:9:1:3']);
      expect(await held(test.bob)).toHaveLength(4);
      const { notifications } = await test.notifications.list(test.ann.id, { status: 'unread' });
      expect(notifications).toEqual([
        expect.objectContaining({
          type: 'library_cleaned',
          titles: [
            { title: '', seasonNumber: null, episodes: null },
            { title: '', seasonNumber: 1, episodes: 2 },
          ],
        }),
      ]);
      expect(await test.notified(test.bob)).toEqual([]);
    });

    it('leaves what is watched again, or no longer to be cleaned up, as it goes', async () => {
      const test = await setupTest();
      const long = new Date(test.clock.now + HOUR);
      for (const id of [1, 2, 3]) {
        test.claim(test.ann, movie(id));
        await test.watch(test.ann, movie(id), long);
      }
      await test.setUser(test.ann, { libraryCleanupDays: 7 });
      test.clock.now += 8 * 24 * HOUR;
      const stop = test.service.stopKeeping.bind(test.service);
      const meanwhile = (change: () => Promise<unknown>) =>
        jest.spyOn(test.service, 'stopKeeping').mockImplementationOnce(async (...args) => {
          await change();
          return stop(...args);
        });
      const held = () => test.mediaLoad.claims.map(claim => claim.sourceId);

      meanwhile(() => test.setUser(test.ann, { libraryCleanupDays: null }));
      await test.cleanup.cleanUp();
      expect(held()).toEqual([1, 2, 3]);
      expect(await test.notified(test.ann)).not.toContain('library_cleaned');

      await test.setUser(test.ann, { libraryCleanupDays: 7 });
      meanwhile(() =>
        database
          .getRepository(Progress)
          .update(
            { userId: test.ann.id, playableKey: 'm:2' },
            { state: 'paused', updatedAt: new Date(test.clock.now) }
          )
      );
      await test.cleanup.cleanUp();
      expect(held()).toEqual([2]);
    });

    it('leaves what came back after it was watched', async () => {
      const test = await setupTest();
      await test.setUser(test.bob, { libraryCleanupDays: 7 });
      await test.share(null, [test.bob]);
      for (const title of [movie(1), episode(1)])
        await test.watch(test.bob, title, new Date(Date.now() - 30 * DAY));
      await test.keep(test.bob, movie(1));
      // Comes next in a show watched again
      test.claim(test.bob, episode(1), 'prefetch');
      await test.cleanup.cleanUp();
      expect(test.mediaLoad.claims).toHaveLength(2);
    });
  });

  it('describes what is there for a profile', async () => {
    const test = await setupTest();
    await database.getRepository(Movie).insert({
      mediaId: 1,
      title: 'First',
      releaseDate: '2020-05-01',
      poster: '/p.jpg',
      overview: '',
      tagline: '',
      backdrop: '',
      logo: '',
      runtime: 1,
      popularity: 1,
      rating: 1,
    } as never);
    await test.keep(test.ann, movie(1));
    test.claim(test.ann, movie(1));
    test.claim(test.ann, movie(3));
    test.claim(test.ann, episode(1), 'prefetch');
    expect(await test.keep(test.ann, movie(2))).toBe('waiting');
    await test.watch(test.ann, movie(3));
    test.finish(movie(1));
    const page = await test.view.list(test.ann.id, { ...LIST, limit: 3 });
    expect(page).toMatchObject({ total: 4, totalBytes: 130, nextOffset: 3 });
    expect(page.items).toEqual([
      expect.objectContaining({
        id: 'm:1',
        title: 'First',
        year: '2020',
        state: 'ready',
        origin: 'watchlist',
        bytes: 60,
      }),
      expect.objectContaining({ id: 'm:2', state: 'awaiting_storage', reason: 'quota', bytes: 60 }),
      expect.objectContaining({ id: 'e:9:1:1', origin: 'next', state: 'downloading' }),
    ]);
    const only = async (query: object) =>
      (await test.view.list(test.ann.id, { ...LIST, ...query })).items.map(({ id }) => id);
    expect(await only({ watched: true })).toEqual(['m:3']);
    expect(await only({ kind: 'episode', showMediaId: 9, seasonNumber: 1 })).toEqual(['e:9:1:1']);
    expect(await only({ order: 'asc' })).toEqual(['m:3', 'e:9:1:1', 'm:1', 'm:2']);
    // Never watched is neither longest nor latest: last either way
    for (const order of ['asc', 'desc'])
      expect((await only({ sort: 'lastWatched', order }))[0]).toBe('m:3');

    expect(await test.view.summary(test.ann.id)).toMatchObject({
      usedBytes: 130,
      movies: { count: 2, bytes: 90 },
      episodes: { count: 1, bytes: 40 },
      watched: { count: 1, bytes: 30 },
      downloading: 2,
      waiting: 1,
      shows: [{ mediaId: 9, episodes: 1, bytes: 40, seasons: [1] }],
    });
    expect((await test.view.list(test.bob.id, LIST)).total).toBe(0);
  });

  it('asks the administrators for more storage', async () => {
    const test = await setupTest();
    const poolOf = async (user: User) =>
      (await database.getUserRepository().findById(user.id))?.storagePoolId;
    const before = await poolOf(test.ann);
    const larger = await test.share(250, [], 5);
    const actor = { id: test.admin.id, email: test.admin.email };
    // There is nothing to ask for without a limit
    await test.share(null, [test.bob]);
    await expect(test.requests.ask(test.bob.id, null)).rejects.toMatchObject({ code: 'no_limit' });
    // Not recorded without telling the administrators: asking again tells them
    const telling = jest.spyOn(test.notifications, 'aboutStorage');
    telling.mockRejectedValueOnce(new Error('no'));
    await expect(test.requests.ask(test.ann.id, null)).rejects.toThrow('no');
    expect(await test.requests.open(test.ann.id)).toBeNull();
    const { id } = await test.requests.ask(test.ann.id, null);
    // Asking again changes the request, and tells nobody again
    await test.requests.ask(test.ann.id, 'please');
    expect(await test.requests.open(test.ann.id)).toMatchObject({ message: 'please' });
    expect(await test.notified(test.admin)).toEqual(['storage_request']);

    // Nor answered without telling the profile
    telling.mockRejectedValueOnce(new Error('no'));
    await expect(test.requests.approve(test.ann.id, id, larger, actor)).rejects.toThrow('no');
    expect(await test.requests.open(test.ann.id)).toMatchObject({ id });
    expect(await poolOf(test.ann)).toBe(before);

    expect(await test.requests.approve(test.ann.id, id, larger, actor)).toBe(true);
    expect(await poolOf(test.ann)).toBe(larger);
    expect(test.onStorageChanged.mock.calls).toEqual([[test.ann.id]]);
    expect(await test.requests.open(test.ann.id)).toBeNull();
    expect(await test.notified(test.ann)).toEqual(['storage_request_approved']);
    // An answer to that one leaves a newer request open
    await test.requests.ask(test.ann.id, 'more');
    expect(await test.requests.decline(test.ann.id, id, actor)).toBe(false);
    expect(await test.requests.open(test.ann.id)).toMatchObject({ message: 'more' });
  });

  it('never leaves a copy charged in a state that is not', async () => {
    const charged: LibraryState[] = ['reserved', 'downloading', 'ready'];
    const test = await setupTest();
    await test.keep(test.ann, movie(1));
    const { id } = await test.item(test.ann, movie(1));
    for (const state of ['awaiting_storage', 'failed', 'removing', 'declined', ...charged]) {
      await database.getRepository(ProfileLibraryItem).update(id, { state: state as LibraryState });
      expect(await test.usage(test.ann)).toBe(charged.includes(state as never) ? 60 : 0);
    }
  });
});
