jest.mock('@logger');
jest.unmock('@database/database');

import { createTestDatabase } from '@__test-utils__/database.helpers';
import type { ClaimRecord } from '@miauwatch/service-contracts';

import type { Database } from '@database/database';
import { MediaList } from '@entities/list.entity';
import { Movie } from '@entities/movie.entity';
import { Notification } from '@entities/notification.entity';
import { type LibraryState, ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { User, UserRole } from '@entities/user.entity';
import type { LibraryTarget } from '@mytypes/library.types';
import { playableKey, type PlayableRef } from '@mytypes/playable.types';
import { ProfileLibraryRepository } from '@repositories/profile-library.repository';
import { NotificationService } from '@services/notifications/notification.service';

import { LibraryCleanupService } from './library-cleanup.service';
import { LibraryReconciler } from './library-reconciler.service';
import { LibraryViewService } from './library-view.service';
import { libraryClaimKey, ProfileLibraryService } from './profile-library.service';
import { StorageNoticesService } from './storage-notices.service';
import { StorageRequestsService } from './storage-requests.service';

const HOUR = 60 * 60 * 1000;
const PREFERENCES = { allowHevc: true };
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
  supportsSavedClaims = () => this.supported;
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
  listClaims = async (): Promise<ClaimRecord[]> => {
    this.answer();
    return this.claims.map(claim => {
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
    const ann = await create('ann', { storageQuotaBytes: 100 });
    const bob = await create('bob', { storageQuotaBytes: 100, autoDownloadWatchlist: true });
    const admin = await create('admin', { role: UserRole.ADMIN });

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
    const notices = new StorageNoticesService({ db: database, library, notifications, now });
    const onRoom = jest.fn();
    const downloadMovie = jest.fn();
    const service = new ProfileLibraryService({
      db: database,
      library,
      sources: { findById: async (id: number) => ({ id, hasVideo: true }) as never },
      mediaLoad: mediaLoad as never,
      mediaService: {
        getTVShowByMediaId: async () => ({ detail: { seasons: [{ seasonNumber: 1 }] } }),
        getSeason: async () => ({
          episodes: [1, 2, 3, 4].map(episodeNumber => ({
            episodeNumber,
            airDate: episodeNumber === 4 ? '2999-01-01' : '2020-01-01',
          })),
        }),
      } as never,
      preparation: {
        prepare: async (playable: PlayableRef) => {
          const file = files.get(playableKey(playable));
          return {
            target: file
              ? { source: { id: file.sourceId }, filePath: file.filePath, matchKind: 'movie' }
              : null,
          } as never;
        },
      },
      profiles: { playbackLimits: async () => ({}) },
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
      onStorageChanged,
    });
    const view = new LibraryViewService({
      db: database,
      library,
      mediaLoad: mediaLoad as never,
      requests,
      now,
    });
    const cleanup = new LibraryCleanupService({ db: database, view, service, notifications, now });
    /** Saves start in the background, one after another: wait until none is left. */
    let starting = 0;
    const counted =
      <Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>) =>
      async (...args: Args) => {
        starting++;
        try {
          return await run(...args);
        } finally {
          starting--;
        }
      };
    service.start = counted(service.start.bind(service));
    service.restart = counted(service.restart.bind(service));
    const settled = async () => {
      do await Bun.sleep(1);
      while (starting);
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
      save: async (user: User, target: LibraryTarget, confirmed?: number) => {
        const result = await service.save(user.id, target, PREFERENCES, {
          ...(confirmed !== undefined && { confirmed }),
        });
        await settled();
        return result;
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
      watchlist: async (user: User, mediaType: 'movie' | 'tv', mediaId: number) => {
        const lists = database.getMediaListRepository();
        const list =
          (await database
            .getRepository(MediaList)
            .findOneBy({ slug: 'my-watchlist', ownerKey: user.id })) ??
          (await lists.createMediaList('Watchlist', '', 'my-watchlist', user.id));
        await lists.addItem(list.id, 'local', { mediaType, mediaId });
      },
      setUser: (user: User, changes: Partial<User>) =>
        database.getRepository(User).update(user.id, changes),
    };
  };
  type Test = Awaited<ReturnType<typeof setupTest>>;
  const claimsOf = ({ mediaLoad }: Test, item: ProfileLibraryItem) =>
    mediaLoad.claims.filter(claim => claim.ownerKey === libraryClaimKey(item.id));

  describe('saving', () => {
    it('charges a title, claims it as saved and tells when it is ready', async () => {
      const test = await setupTest();
      expect(await test.save(test.ann, movie(1))).toEqual({ status: 'saved', saved: 1 });
      const item = await test.item(test.ann, movie(1));
      expect(item).toMatchObject({ state: 'downloading', origin: 'manual', chargedBytes: 60 });
      expect(claimsOf(test, item)).toEqual([expect.objectContaining({ kind: 'saved' })]);
      expect(await test.library.usage(test.ann.id)).toBe(60);

      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.item(test.ann, movie(1))).toMatchObject({
        state: 'ready',
        completedAt: expect.any(Date),
      });
      // Again changes nothing
      expect(await test.save(test.ann, movie(1))).toEqual({ status: 'saved', saved: 1 });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('lets one of two saves have the last space', async () => {
      const test = await setupTest();
      const results = await Promise.all([
        test.save(test.ann, movie(1)),
        test.save(test.ann, movie(2)),
      ]);
      expect(results.map(({ status }) => status).sort()).toEqual(['refused', 'saved']);
      expect(results).toContainEqual({ status: 'refused', reason: 'quota', missingBytes: 20 });
      expect(await test.library.usage(test.ann.id)).toBe(60);
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('saves nothing without permission, room, a source, or a media-load that can', async () => {
      const test = await setupTest();
      const reason = async (target: PlayableRef) => {
        const result = await test.save(test.ann, target);
        return result.status === 'refused' && result.reason;
      };
      expect(await reason(movie(99))).toBe('no_source');
      test.mediaLoad.supported = false;
      expect(await reason(movie(1))).toBe('unavailable');
      test.mediaLoad.supported = true;
      await test.setUser(test.ann, { canDownload: false });
      expect(await reason(movie(1))).toBe('permission');
      await test.setUser(test.ann, { canDownload: true, storageQuotaBytes: 0 });
      expect(await reason(movie(1))).toBe('quota');
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('counts a file two profiles keep for both, and keeps it until both let it go', async () => {
      const test = await setupTest();
      await test.save(test.ann, movie(1));
      await test.save(test.bob, movie(1));
      expect(await test.library.totals()).toEqual({ keptBytes: 120, distinctBytes: 60 });
      expect(await test.library.countProfilesBySource()).toEqual(new Map([[1, 2]]));

      const item = await test.item(test.ann, movie(1));
      expect(
        await test.service.remove(test.ann.id, [item.id], { dryRun: true, role: UserRole.ADMIN })
      ).toEqual({ items: 1, recoveredBytes: 60, reclaimableBytes: 0 });
      // Someone who isn't an administrator learns nothing of other profiles
      expect(await test.service.remove(test.ann.id, [item.id])).toEqual({
        items: 1,
        recoveredBytes: 60,
      });
      expect(await test.library.usage(test.ann.id)).toBe(0);
      expect(test.mediaLoad.claims).toHaveLength(1);
      expect(test.onRoom).toHaveBeenCalled();

      // Another profile's copy is not one's own to remove
      const other = await test.item(test.bob, movie(1));
      expect((await test.service.remove(test.ann.id, [other.id])).items).toBe(0);
      await test.service.remove(test.bob.id, [other.id]);
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('counts a file with two episodes once', async () => {
      const test = await setupTest();
      const target = test.offer(episode(1), 9, 40);
      for (const number of [1, 2])
        await test.library.reserve({
          userId: test.ann.id,
          playable: episode(number),
          file: { sourceId: 9, filePath: target.filePath, bytes: 40 },
          origin: 'manual',
        });
      expect(await test.library.usage(test.ann.id)).toBe(40);
      const first = await test.item(test.ann, episode(1));
      expect(await test.service.remove(test.ann.id, [first.id])).toEqual({
        items: 1,
        recoveredBytes: 0,
      });
      expect(await test.library.usage(test.ann.id)).toBe(40);
    });
  });

  describe('a season', () => {
    const season: LibraryTarget = { kind: 'season', showMediaId: 9, seasonNumber: 1 };

    it('says how many episodes fit, and saves those once confirmed', async () => {
      const test = await setupTest();
      expect(await test.save(test.ann, season)).toEqual({
        status: 'confirm',
        total: 3,
        alreadySaved: 0,
        automatic: 0,
        unavailable: 0,
        fits: 2,
        fitsBytes: 80,
        bytes: 120,
        missingBytes: 20,
      });
      expect(await test.states(test.ann)).toEqual({});
      expect(await test.save(test.ann, season, 2)).toEqual({ status: 'saved', saved: 2 });
      expect(await test.states(test.ann)).toEqual({
        'e:9:1:1': 'downloading',
        'e:9:1:2': 'downloading',
      });
      expect(await test.save(test.ann, { kind: 'show', showMediaId: 9 })).toMatchObject({
        status: 'confirm',
        alreadySaved: 2,
        fits: 0,
      });
    });

    it('asks again when more would be saved than was confirmed', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null });
      expect(await test.save(test.ann, season, 2)).toMatchObject({ status: 'confirm', fits: 3 });
      expect(await test.states(test.ann)).toEqual({});
    });

    it('keeps for good what the watchlist downloaded', async () => {
      const test = await setupTest();
      for (const number of [1, 2])
        await test.service.keepAutomatically(
          episode(number),
          [test.bob.id],
          test.offer(episode(number), 9, 40),
          false
        );
      expect(await test.save(test.bob, season)).toMatchObject({
        alreadySaved: 0,
        automatic: 2,
        fits: 0,
      });
      // One more than was asked about: it would stay for good without anybody saying so
      expect(await test.save(test.bob, season, 1)).toMatchObject({ status: 'confirm' });
      expect((await test.library.findByUser(test.bob.id)).map(({ origin }) => origin)).toEqual([
        'watchlist',
        'watchlist',
      ]);
      expect(await test.save(test.bob, season, 2)).toEqual({ status: 'saved', saved: 2 });
      expect(test.mediaLoad.claims.map(({ kind }) => kind)).toEqual(['saved', 'saved']);
    });

    it('says what is missing: a source, or how much room', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: 30 });
      expect(await test.save(test.ann, season, 0)).toMatchObject({
        reason: 'quota',
        missingBytes: 90,
      });
      expect(
        await test.save(test.ann, { kind: 'season', showMediaId: 8, seasonNumber: 1 }, 0)
      ).toEqual({ status: 'refused', reason: 'no_source', missingBytes: null });
    });

    it('keeps the file its watchlist reserved while the save looked for one', async () => {
      const test = await setupTest();
      const { library } = test;
      const other = test.offer(movie(1), 5, 60);
      test.offer(movie(1), 1, 60);
      const reserve = library.reserve.bind(library);
      // The watchlist's reservation comes just before the one of the save
      library.reserve = async request => {
        library.reserve = reserve;
        await test.service.keepAutomatically(movie(1), [test.bob.id], other, false);
        return reserve(request);
      };
      await test.save(test.bob, movie(1));
      const item = await test.item(test.bob, movie(1));
      expect(item).toMatchObject({ origin: 'manual', sourceId: 5 });
      expect(test.mediaLoad.claims).toEqual([
        expect.objectContaining({ kind: 'saved', sourceId: 5 }),
      ]);

      library.reserve = async request => {
        library.reserve = reserve;
        await test.service.keepAutomatically(
          episode(1),
          [test.ann.id],
          test.offer(episode(1), 9, 40),
          false
        );
        return reserve(request);
      };
      await test.save(test.ann, season, 2);
      expect(claimsOf(test, await test.item(test.ann, episode(1)))).toEqual([
        expect.objectContaining({ kind: 'saved' }),
      ]);
    });

    it('keeps the other episodes of a pack when one is removed', async () => {
      const test = await setupTest();
      await test.save(test.ann, season, 2);
      const first = await test.item(test.ann, episode(1));
      await test.service.remove(test.ann.id, [first.id]);
      expect(test.mediaLoad.claims.map(({ filePath }) => filePath)).toEqual(['e:9:1:2.mkv']);
    });
  });

  describe('watchlist downloads', () => {
    const keep = async (test: Test, user: User, playable: PlayableRef, sourceId: number) =>
      test.service.keepAutomatically(
        playable,
        [user.id],
        test.offer(playable, sourceId, 60),
        false
      );

    it('are for the profiles that turned them on and may download', async () => {
      const test = await setupTest();
      const all = [test.ann.id, test.bob.id];
      expect(await test.service.automaticProfiles(all)).toEqual([test.bob.id]);
      await test.setUser(test.bob, { storageQuotaBytes: 0 });
      expect(await test.service.automaticProfiles(all)).toEqual([]);
    });

    it('wait for room and start once there is some', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 2);
      await test.save(test.bob, movie(1));
      expect(await keep(test, test.bob, movie(2), 2)).toBe('waiting');
      expect(await test.item(test.bob, movie(2))).toMatchObject({
        state: 'awaiting_storage',
        stateReason: 'quota',
      });
      expect(await test.service.automaticNeed(movie(2), [test.bob.id])).toBe('waiting');
      expect(await test.library.usage(test.bob.id)).toBe(60);

      await test.service.remove(test.bob.id, [(await test.item(test.bob, movie(1))).id]);
      await test.reconciler.reconcile();
      const started = await test.item(test.bob, movie(2));
      expect(started.state).toBe('downloading');
      expect(claimsOf(test, started)[0].kind).toBe('watchlist');
    });

    it('start when a limit changes while the libraries are being checked', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 2);
      await test.save(test.bob, movie(1));
      await keep(test, test.bob, movie(2), 2);
      const reserve = test.library.reserve.bind(test.library);
      jest.spyOn(test.library, 'reserve').mockImplementationOnce(async (...args) => {
        const refused = await reserve(...args);
        // Too late for this run, which has just found no room
        await test.setUser(test.bob, { storageQuotaBytes: 150 });
        test.reconciler.reconcileSoon();
        return refused;
      });
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
      expect(test.retryLater).not.toHaveBeenCalled();
    });

    it('stay away once removed, and come back with the watchlist entry', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 1);
      await keep(test, test.bob, movie(1), 1);
      await test.service.remove(test.bob.id, [(await test.item(test.bob, movie(1))).id]);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'declined' });
      expect(await test.service.automaticNeed(movie(1), [test.bob.id])).toBe('kept');
      await test.reconciler.reconcile();
      expect(test.mediaLoad.claims).toEqual([]);
      expect((await test.view.summary(test.bob.id))!.movies.count).toBe(0);

      await test.service.watchlistRemoved(test.bob.id, 'movie', 1);
      expect(await test.service.automaticNeed(movie(1), [test.bob.id])).toBe('wanted');
    });

    it('stay away after a saved copy was removed, while the title is listed', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 1);
      await test.save(test.bob, movie(1));
      const { id } = await test.item(test.bob, movie(1));
      await test.service.remove(test.bob.id, [id]);
      expect(await test.service.automaticNeed(movie(1), [test.bob.id])).toBe('kept');
      expect(test.mediaLoad.claims).toEqual([]);

      // Saved again it is a new copy: a late release of the first can't take its claim
      await test.save(test.bob, movie(1));
      const again = await test.item(test.bob, movie(1));
      expect(again.id).not.toBe(id);
      await test.mediaLoad.releaseClaims(1, libraryClaimKey(id));
      expect(claimsOf(test, again)).toHaveLength(1);

      await test.service.remove(test.bob.id, [again.id]);
      await test.service.watchlistRemoved(test.bob.id, 'movie', 1);
      expect(await test.states(test.bob)).toEqual({});
    });

    it('remember a removal when saving again finds no room', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 1);
      await test.save(test.bob, movie(1));
      await test.service.remove(test.bob.id, [(await test.item(test.bob, movie(1))).id]);
      await test.setUser(test.bob, { storageQuotaBytes: 10 });
      expect(await test.save(test.bob, movie(1))).toMatchObject({ reason: 'quota' });
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'declined' });
    });

    it('stay when they are saved while the watchlist clears up', async () => {
      const test = await setupTest();
      await keep(test, test.bob, movie(1), 1);
      const findKeys = test.library.findWatchlistKeys.bind(test.library);
      test.library.findWatchlistKeys = async () => {
        await test.save(test.bob, movie(1));
        return findKeys();
      };
      await test.reconciler.reconcile();
      const item = await test.item(test.bob, movie(1));
      expect(item).toMatchObject({ origin: 'manual', state: 'downloading' });
      expect(claimsOf(test, item)).toEqual([expect.objectContaining({ kind: 'saved' })]);
    });

    it('stay removed when that comes while they are started', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 2);
      await test.save(test.bob, movie(1));
      await keep(test, test.bob, movie(2), 2);
      await test.service.remove(test.bob.id, [(await test.item(test.bob, movie(1))).id]);
      const waiting = await test.item(test.bob, movie(2));
      const storedTarget = test.service.storedTarget.bind(test.service);
      test.service.storedTarget = async item => {
        await test.library.markRemoved([waiting.id], 'removing');
        return storedTarget(item);
      };
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:2': 'removing' });
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('tell a lost file from a full disk', async () => {
      const test = await setupTest();
      test.mediaLoad.refuse = Object.assign(new Error('gone'), { code: 'source_file_unavailable' });
      expect(await keep(test, test.bob, movie(1), 1)).toBe('no_source');
      test.mediaLoad.refuse = new Error('Insufficient storage capacity');
      expect(await keep(test, test.bob, movie(2), 2)).toBe('no_room');
    });

    it('go later when nobody noticed that the watchlist entry went', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 3);
      await keep(test, test.bob, movie(1), 1);
      await keep(test, test.bob, movie(3), 3);
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:3': 'downloading' });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('go with the watchlist entry, unless saved by hand', async () => {
      const test = await setupTest();
      await keep(test, test.bob, movie(1), 1);
      await keep(test, test.bob, movie(3), 3);
      await test.setUser(test.bob, { storageQuotaBytes: null });
      await test.save(test.bob, movie(1));
      const saved = await test.item(test.bob, movie(1));
      expect(claimsOf(test, saved).map(({ kind }) => kind)).toEqual(['saved']);
      for (const id of [1, 3]) await test.service.watchlistRemoved(test.bob.id, 'movie', id);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'downloading' });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('drop an episode once it is watched', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'tv', 9);
      await keep(test, test.bob, episode(1), 9);
      test.finish(episode(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'e:9:1:1': 'ready' });
      await test.watch(test.bob, episode(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({});
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('look for the movies of the watchlist when turned on, and stop waiting when off', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 2);
      await test.service.automaticChanged(test.bob.id);
      expect(test.downloadMovie).toHaveBeenCalledWith(2);
      await test.save(test.bob, movie(1));
      await keep(test, test.bob, movie(2), 2);
      await test.setUser(test.bob, { autoDownloadWatchlist: false });
      await test.service.automaticChanged(test.bob.id);
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'downloading' });
    });

    it('stop for a blocked profile and keep what is finished', async () => {
      const test = await setupTest();
      await test.setUser(test.bob, { storageQuotaBytes: null });
      await test.watchlist(test.bob, 'movie', 1);
      await test.watchlist(test.bob, 'movie', 2);
      await keep(test, test.bob, movie(1), 1);
      await keep(test, test.bob, movie(2), 2);
      test.finish(movie(1));
      await test.reconciler.reconcile();
      await test.setUser(test.bob, { status: 'blocked' });
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'ready', 'm:2': 'awaiting_storage' });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('stop without permission to download, keep what is finished, and go on once allowed', async () => {
      const test = await setupTest();
      await test.setUser(test.bob, { storageQuotaBytes: null });
      await test.save(test.bob, movie(3));
      for (const id of [1, 2]) {
        await test.watchlist(test.bob, 'movie', id);
        await keep(test, test.bob, movie(id), id);
      }
      test.finish(movie(1));
      test.finish(movie(3));
      await test.reconciler.reconcile();

      // As an administrator's change does
      const change = async (changes: Partial<User>) => {
        await test.setUser(test.bob, changes);
        await test.service.automaticChanged(test.bob.id);
        await test.reconciler.reconcile();
      };
      await change({ canDownload: false });
      expect(await test.states(test.bob)).toMatchObject({ 'm:1': 'ready', 'm:3': 'ready' });
      expect(await test.states(test.bob)).not.toHaveProperty('m:2', 'downloading');
      expect(await test.service.automaticProfiles([test.bob.id])).toEqual([]);
      expect(test.mediaLoad.claims).toHaveLength(2);

      await change({ canDownload: true, storageQuotaBytes: 100 });
      expect((await test.item(test.bob, movie(2))).state).toBe('awaiting_storage');
      await change({ storageQuotaBytes: 150 });
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
    });
  });

  describe('reconciling', () => {
    it('finishes a save interrupted before its claim', async () => {
      const test = await setupTest();
      test.mediaLoad.unreachable = true;
      // The size was read before media-load went away
      await test.library.reserve({
        userId: test.ann.id,
        playable: movie(1),
        file: { sourceId: 1, filePath: 'm:1.mkv', bytes: 60 },
        origin: 'manual',
      });
      await expect(test.reconciler.reconcile()).rejects.toThrow('unreachable');
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'reserved' });

      test.mediaLoad.unreachable = false;
      await test.reconciler.reconcile();
      // Whoever saved it may still be starting it
      expect(test.mediaLoad.claims).toEqual([]);
      test.clock.now += HOUR;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });
      expect(test.mediaLoad.claims).toHaveLength(1);
    });

    it('finishes a removal media-load never heard of', async () => {
      const test = await setupTest();
      await test.save(test.ann, movie(1));
      const { id } = await test.item(test.ann, movie(1));
      test.mediaLoad.unreachable = true;
      await test.service.remove(test.ann.id, [id]);
      expect(await test.library.usage(test.ann.id)).toBe(0);
      expect((await test.view.list(test.ann.id, LIST)).total).toBe(0);
      test.mediaLoad.unreachable = false;
      expect(test.mediaLoad.claims).toHaveLength(1);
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

    it('changes nothing while media-load does not answer', async () => {
      const test = await setupTest();
      await test.save(test.ann, movie(1));
      test.finish(movie(1));
      await test.reconciler.reconcile();
      test.mediaLoad.unreachable = true;
      await expect(test.reconciler.reconcile()).rejects.toThrow();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'ready' });
    });

    it('claims a saved copy again, and frees the space of an evicted watchlist download', async () => {
      const test = await setupTest();
      await test.watchlist(test.bob, 'movie', 2);
      await test.save(test.ann, movie(1));
      await test.service.keepAutomatically(
        movie(2),
        [test.bob.id],
        test.offer(movie(2), 2, 60),
        false
      );
      test.mediaLoad.claims = [];
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });
      expect(await test.item(test.bob, movie(2))).toMatchObject({
        state: 'awaiting_storage',
        stateReason: 'disk',
      });
      expect(test.mediaLoad.claims).toHaveLength(1);
      // Not asked for at once: something else needed the room
      test.clock.now += HOUR;
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('awaiting_storage');
      test.clock.now += 25 * HOUR;
      await test.reconciler.reconcile();
      expect((await test.item(test.bob, movie(2))).state).toBe('downloading');
    });

    it('starts again what was claimed while the network was cut off', async () => {
      const test = await setupTest();
      test.mediaLoad.fenced = true;
      await test.save(test.ann, movie(1));
      const item = await test.item(test.ann, movie(1));
      expect(item.state).toBe('reserved');
      expect(claimsOf(test, item)).toHaveLength(1);
      test.mediaLoad.fenced = false;
      test.clock.now += HOUR;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });
      expect(test.mediaLoad.downloading).toBe(1);
    });

    it('releases the claim of a copy removed while the network was cut off', async () => {
      const test = await setupTest();
      test.mediaLoad.fenced = true;
      const { predownload } = test.mediaLoad;
      test.mediaLoad.predownload = async (...args) => {
        const [item] = await test.library.findByUser(test.ann.id);
        await test.service.remove(test.ann.id, [item!.id]);
        return predownload(...args);
      };
      await test.save(test.ann, movie(1));
      expect(await test.states(test.ann)).toEqual({});
      expect(test.mediaLoad.claims).toEqual([]);
    });

    it('stops charging a finished copy whose file is gone and has no room to come back', async () => {
      const test = await setupTest();
      await test.save(test.ann, movie(1));
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'ready' });
      test.mediaLoad.claims = [];
      test.mediaLoad.refuse = new Error('Insufficient storage capacity');
      await test.reconciler.reconcile();
      expect(await test.item(test.ann, movie(1))).toMatchObject({
        state: 'awaiting_storage',
        stateReason: 'disk',
      });
      expect(await test.library.usage(test.ann.id)).toBe(0);
    });

    it('waits when the disk is full, and lets go of what does not fit after all', async () => {
      const test = await setupTest();
      test.mediaLoad.refuse = new Error('Insufficient storage capacity');
      await test.save(test.ann, movie(1));
      expect(await test.item(test.ann, movie(1))).toMatchObject({
        state: 'awaiting_storage',
        stateReason: 'disk',
      });
      test.mediaLoad.refuse = null;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });

      test.mediaLoad.claims[0].bytes = 70;
      await test.reconciler.reconcile();
      expect(await test.library.usage(test.ann.id)).toBe(70);
      test.mediaLoad.claims[0].bytes = 170;
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'awaiting_storage' });
      expect(test.mediaLoad.claims).toEqual([]);
      expect(await test.notified(test.ann)).toContain('library_too_large');
    });

    it('releases claims nobody has a copy for, and adopts those from before', async () => {
      const test = await setupTest();
      const claim = (sourceId: number, ownerKey: string, kind = 'watchlist') =>
        test.mediaLoad.claims.push({
          sourceId,
          filePath: `m:${sourceId}.mkv`,
          kind,
          ownerKey,
          bytes: 60,
          createdAt: new Date(test.clock.now - 2 * HOUR).toISOString(),
        } as never);
      claim(1, libraryClaimKey('gone'), 'saved');
      claim(2, 'watchlist:movie:2');
      claim(3, 'watchlist:movie:3');
      claim(9, 'watchlist:tv:9');
      test.movieOwners.mockImplementation((async (id: number) =>
        id === 2 ? [test.bob.id] : [test.ann.id]) as never);
      await test.reconciler.reconcile();
      expect(test.downloadMovie.mock.calls).toEqual([[2]]);
      // Its profiles' own copies take over before the old claim goes
      expect(test.mediaLoad.claims.map(({ ownerKey }) => ownerKey)).toEqual([
        'watchlist:movie:2',
        'watchlist:tv:9',
      ]);
      await test.watchlist(test.bob, 'movie', 2);
      await test.service.keepAutomatically(
        movie(2),
        [test.bob.id],
        test.offer(movie(2), 2, 60),
        true
      );
      await test.reconciler.reconcile();
      expect(test.mediaLoad.claims.map(({ ownerKey }) => ownerKey)).toEqual([
        'watchlist:tv:9',
        libraryClaimKey((await test.item(test.bob, movie(2))).id),
      ]);
    });

    it('only notes finished downloads with a media-load that lists no claims', async () => {
      const test = await setupTest();
      test.mediaLoad.supported = false;
      await test.service.keepAutomatically(
        movie(1),
        [test.bob.id],
        test.offer(movie(1), 1, 60),
        false
      );
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.bob)).toEqual({ 'm:1': 'ready' });
    });
  });

  it('tells the profiles that kept a download an administrator deleted', async () => {
    const test = await setupTest();
    await test.save(test.ann, movie(1));
    await test.save(test.bob, movie(1));
    await test.save(test.ann, movie(3));
    expect(await test.service.sourceRemoved(1)).toBe(2);
    expect(await test.states(test.ann)).toEqual({ 'm:3': 'downloading' });
    expect(await test.states(test.bob)).toEqual({});
    for (const user of [test.ann, test.bob])
      expect(await test.notified(user)).toContain('library_removed');
  });

  it('warns once when the storage gets full, and again after there was room', async () => {
    const test = await setupTest();
    const warnings = async () =>
      (await test.notified(test.ann)).filter(type => type === 'storage_almost_full').length;
    await test.save(test.ann, movie(1));
    expect(await warnings()).toBe(0);
    // One that could not be sent is tried again
    const failing = jest.spyOn(test.notifications, 'aboutStorage');
    failing.mockRejectedValueOnce(new Error('no'));
    expect(await test.save(test.ann, movie(3))).toEqual({ status: 'saved', saved: 1 });
    expect(await warnings()).toBe(0);
    await test.notices.usageChanged(test.ann.id);
    expect(await warnings()).toBe(1);
    const remove = async () =>
      test.service.remove(test.ann.id, [(await test.item(test.ann, movie(3))).id]);
    await remove();
    await Bun.sleep(2);
    await test.save(test.ann, movie(3));
    expect(await warnings()).toBe(2);
  });

  const LIST = { sort: 'size', order: 'desc', offset: 0, limit: 10 } as const;

  describe('telling when saved titles are ready', () => {
    const about = async (test: Test, user: User) =>
      (await test.notifications.list(user.id, { status: 'unread' })).notifications.map(
        ({ type, mediaId, seasonNumber, episodeNumber, titles }) => ({
          type,
          mediaId,
          seasonNumber,
          episodeNumber,
          episodes: titles?.[0].episodes ?? null,
        })
      );

    it('announces a movie, and a season once all of it is there', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null });
      await test.save(test.ann, movie(1));
      await test.save(test.ann, { kind: 'season', showMediaId: 9, seasonNumber: 1 }, 3);
      for (const title of [movie(1), episode(1), episode(2)]) test.finish(title);
      await test.reconciler.reconcile();
      const ready = { type: 'library_ready', episodes: null, seasonNumber: null };
      expect(await about(test, test.ann)).toEqual([{ ...ready, mediaId: 1, episodeNumber: null }]);
      test.finish(episode(3));
      await test.reconciler.reconcile();
      await test.reconciler.reconcile();
      expect(await about(test, test.ann)).toEqual([
        { ...ready, mediaId: 9, seasonNumber: 1, episodeNumber: null, episodes: 3 },
        { ...ready, mediaId: 1, episodeNumber: null },
      ]);
    });

    it('waits only so long for the rest of a season', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null });
      await test.save(test.ann, episode(1));
      await test.save(test.ann, episode(2));
      test.finish(episode(1));
      await test.reconciler.reconcile();
      expect(await about(test, test.ann)).toEqual([]);
      test.clock.now += 7 * HOUR;
      await test.reconciler.reconcile();
      expect(await about(test, test.ann)).toEqual([
        expect.objectContaining({ type: 'library_ready', episodeNumber: 1 }),
      ]);
    });

    it('waits for an episode the server has no room for yet', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null });
      await test.save(test.ann, episode(1));
      test.mediaLoad.refuse = new Error('insufficient storage capacity');
      await test.save(test.ann, episode(2));
      test.finish(episode(1));
      await test.reconciler.reconcile();
      expect(await test.states(test.ann)).toEqual({
        'e:9:1:1': 'ready',
        'e:9:1:2': 'awaiting_storage',
      });
      expect(await test.notified(test.ann)).toEqual(['library_waiting']);
      test.mediaLoad.refuse = null;
      test.finish(episode(2));
      await test.reconciler.reconcile();
      expect(await about(test, test.ann)).toContainEqual({
        type: 'library_ready',
        mediaId: 9,
        seasonNumber: 1,
        episodeNumber: null,
        episodes: 2,
      });
      expect(await test.notified(test.ann)).toEqual(['library_waiting', 'library_ready']);
    });

    it('says nothing of a title that was there already, or that the watchlist downloaded', async () => {
      const test = await setupTest();
      test.finish(movie(1));
      await test.save(test.ann, movie(1));
      await test.watchlist(test.bob, 'movie', 3);
      const target = test.offer(movie(3), 3, 30);
      await test.service.keepAutomatically(movie(3), [test.bob.id], target, false);
      test.finish(movie(3));
      await test.reconciler.reconcile();
      expect(await test.item(test.bob, movie(3))).toMatchObject({ state: 'ready' });
      expect(await test.notified(test.ann)).toEqual([]);
      expect(await test.notified(test.bob)).toEqual([]);
    });

    it('says once that a title waits for the server, then that it is ready', async () => {
      const test = await setupTest();
      test.mediaLoad.refuse = new Error('insufficient storage capacity');
      await test.save(test.ann, movie(1));
      await test.reconciler.reconcile();
      await test.reconciler.reconcile();
      expect(await test.notified(test.ann)).toEqual(['library_waiting']);
      test.mediaLoad.refuse = null;
      await test.reconciler.reconcile();
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.notified(test.ann)).toEqual(['library_waiting', 'library_ready']);
    });

    it('says that a title is ready when the wait ends with the file already there', async () => {
      const test = await setupTest();
      test.mediaLoad.refuse = new Error('insufficient storage capacity');
      await test.save(test.ann, movie(1));
      await test.reconciler.reconcile();
      test.mediaLoad.refuse = null;
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.item(test.ann, movie(1))).toMatchObject({ state: 'ready' });
      expect(await test.notified(test.ann)).toEqual(['library_waiting', 'library_ready']);
    });

    it('leaves out what a profile turned off', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { mutedNotifications: ['library'] });
      await test.save(test.ann, movie(1));
      await test.save(test.bob, movie(1));
      test.finish(movie(1));
      await test.reconciler.reconcile();
      expect(await test.notified(test.ann)).toEqual([]);
      expect(await test.notified(test.bob)).toEqual(['library_ready']);
      // Not told later either
      await test.setUser(test.ann, { mutedNotifications: null });
      await test.reconciler.reconcile();
      expect(await test.notified(test.ann)).toEqual([]);
    });
  });

  describe('cleaning up', () => {
    const DAY = 24 * HOUR;

    it('suggests what was watched or lies unused, the largest first', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null });
      for (const title of [movie(1), movie(3), episode(1), episode(2)]) {
        await test.save(test.ann, title);
        test.finish(title);
      }
      await test.reconciler.reconcile();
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

    it('stops keeping what was watched long enough ago, for profiles that chose so', async () => {
      const test = await setupTest();
      const saved = [movie(1), episode(1), episode(2), episode(3)];
      for (const user of [test.ann, test.bob]) {
        await test.setUser(user, { storageQuotaBytes: null });
        for (const title of saved) await test.save(user, title);
      }
      const later = new Date(Date.now() + 1000);
      for (const user of [test.ann, test.bob]) {
        for (const title of [movie(1), episode(1), episode(2)])
          await test.watch(user, title, later);
        await test.watch(user, episode(3), later, 'playing');
      }
      await test.setUser(test.ann, { libraryCleanupDays: 7 });

      test.clock.now += 6 * DAY;
      await test.cleanup.cleanUp();
      expect(Object.keys(await test.states(test.ann))).toHaveLength(4);
      test.clock.now += 2 * DAY;
      await test.cleanup.cleanUp();
      await test.cleanup.cleanUp();
      expect(Object.keys(await test.states(test.ann))).toEqual(['e:9:1:3']);
      expect(Object.keys(await test.states(test.bob))).toHaveLength(4);
      expect(test.mediaLoad.claims.filter(({ sourceId }) => sourceId === 1)).toHaveLength(1);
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

    it('keeps what was saved after it was watched', async () => {
      const test = await setupTest();
      await test.setUser(test.bob, { libraryCleanupDays: 7 });
      const longAgo = new Date(Date.now() - 30 * DAY);
      await test.watch(test.bob, movie(1), longAgo);
      await test.watch(test.bob, movie(3), longAgo);
      await test.save(test.bob, movie(1));
      // The watchlist brought this one; saving it asks for it again
      const target = test.offer(movie(3), 3, 30);
      await test.service.keepAutomatically(movie(3), [test.bob.id], target, false);
      await database
        .getRepository(ProfileLibraryItem)
        .update({ playableKey: 'm:3' }, { savedAt: new Date(Date.now() - 40 * DAY) });
      await test.save(test.bob, movie(3));
      await test.cleanup.cleanUp();
      expect(Object.keys(await test.states(test.bob)).sort()).toEqual(['m:1', 'm:3']);
    });

    it.each([
      ['a movie', movie(1), movie(1)],
      ['a season', episode(1), { kind: 'season', showMediaId: 9, seasonNumber: 1 } as const],
    ])('keeps %s that is saved again once watched', async (_, title, target) => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null, libraryCleanupDays: 7 });
      await test.save(test.ann, title);
      await database
        .getRepository(ProfileLibraryItem)
        .update({ userId: test.ann.id }, { savedAt: new Date(Date.now() - 40 * DAY) });
      await test.watch(test.ann, title, new Date(Date.now() - 30 * DAY));
      const { claims } = test.mediaLoad;
      await test.save(test.ann, target, 3);
      expect(test.mediaLoad.claims).toEqual(expect.arrayContaining(claims));
      await test.cleanup.cleanUp();
      expect(await test.states(test.ann)).toHaveProperty([playableKey(title)]);
    });

    it('keeps what is saved again while the clean-up runs, and tells of the rest only', async () => {
      const test = await setupTest();
      await test.setUser(test.ann, { storageQuotaBytes: null, libraryCleanupDays: 7 });
      for (const title of [movie(1), movie(3)]) {
        await test.save(test.ann, title);
        await test.watch(test.ann, title, new Date(Date.now() - 30 * DAY));
      }
      await database
        .getRepository(ProfileLibraryItem)
        .update({ userId: test.ann.id }, { savedAt: new Date(Date.now() - 40 * DAY) });
      const find = test.view.finishedBefore.bind(test.view);
      jest.spyOn(test.view, 'finishedBefore').mockImplementation(async (...args) => {
        const found = await find(...args);
        await test.save(test.ann, movie(1));
        return found;
      });
      await test.cleanup.cleanUp();
      expect(await test.states(test.ann)).toEqual({ 'm:1': 'downloading' });
      expect(claimsOf(test, await test.item(test.ann, movie(1)))).toHaveLength(1);
      const { notifications } = await test.notifications.list(test.ann.id, { status: 'unread' });
      expect(notifications.map(({ type, titles }) => [type, titles?.length])).toEqual([
        ['library_cleaned', 1],
      ]);
    });

    it('does not take the watchlist trying again for saving again', async () => {
      const test = await setupTest();
      const savedAt = new Date(Date.now() - 40 * DAY);
      const file = { sourceId: 1, filePath: 'm:1.mkv', bytes: 60 };
      const reserve = (origin: 'manual' | 'watchlist') =>
        test.library.reserve({ userId: test.ann.id, playable: movie(1), file, origin });
      await test.save(test.ann, movie(1));
      const { id } = await test.item(test.ann, movie(1));
      const wait = () =>
        database
          .getRepository(ProfileLibraryItem)
          .update(id, { state: 'awaiting_storage', savedAt });
      await wait();
      await reserve('watchlist');
      expect((await test.item(test.ann, movie(1))).savedAt).toEqual(savedAt);
      await wait();
      await reserve('manual');
      expect((await test.item(test.ann, movie(1))).savedAt).not.toEqual(savedAt);
    });
  });

  it('describes what a profile keeps', async () => {
    const test = await setupTest();
    await test.setUser(test.ann, { storageQuotaBytes: null });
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
    await test.save(test.ann, movie(1));
    await test.save(test.ann, movie(3));
    await test.save(test.ann, episode(1));
    await test.watch(test.ann, movie(3));
    test.finish(movie(1));
    // Told as finished before the reconciler records it
    const page = await test.view.list(test.ann.id, { ...LIST, limit: 2 });
    expect(page).toMatchObject({ total: 3, totalBytes: 130, nextOffset: 2 });
    expect(page.items).toEqual([
      expect.objectContaining({ title: 'First', year: '2020', state: 'ready', bytes: 60 }),
      expect.objectContaining({ playable: episode(1), state: 'downloading', progressPercent: 0 }),
    ]);
    const only = async (query: object) =>
      (await test.view.list(test.ann.id, { ...LIST, ...query })).items.map(item =>
        playableKey(item.playable)
      );
    expect(await only({ watched: true })).toEqual(['m:3']);
    expect(await only({ kind: 'episode', showMediaId: 9, seasonNumber: 1 })).toEqual(['e:9:1:1']);
    expect(await only({ order: 'asc' })).toEqual(['m:3', 'e:9:1:1', 'm:1']);
    // Never watched is neither longest nor latest: last either way
    for (const order of ['asc', 'desc'])
      expect(await only({ sort: 'lastWatched', order })).toEqual(['m:3', 'm:1', 'e:9:1:1']);

    expect(await test.view.summary(test.ann.id)).toMatchObject({
      usedBytes: 130,
      quotaBytes: null,
      movies: { count: 2, bytes: 90 },
      episodes: { count: 1, bytes: 40 },
      watched: { count: 1, bytes: 30 },
      shows: [{ mediaId: 9, episodes: 1, bytes: 40, seasons: [1] }],
    });
    expect(await test.view.status(test.ann.id, { kind: 'show', mediaId: 9 })).toMatchObject({
      available: true,
      canDownload: true,
      items: [{ playable: episode(1), state: 'downloading' }],
    });
    expect((await test.view.list(test.bob.id, LIST)).total).toBe(0);
  });

  it('asks the administrators for more storage', async () => {
    const test = await setupTest();
    const actor = { id: test.admin.id, email: test.admin.email };
    await expect(test.requests.ask(test.ann.id, 100, null)).rejects.toMatchObject({
      code: 'not_more',
    });
    // Not recorded without telling the administrators: asking again tells them
    const telling = jest.spyOn(test.notifications, 'aboutStorage');
    telling.mockRejectedValueOnce(new Error('no'));
    await expect(test.requests.ask(test.ann.id, 200, null)).rejects.toThrow('no');
    expect(await test.requests.open(test.ann.id)).toBeNull();
    const { id } = await test.requests.ask(test.ann.id, 200, null);
    // Asking again changes the request, and tells nobody again
    await test.requests.ask(test.ann.id, 300, 'please');
    expect(await test.requests.open(test.ann.id)).toMatchObject({
      requestedBytes: 300,
      message: 'please',
    });
    expect(await test.notified(test.admin)).toEqual(['storage_request']);

    // Nor answered without telling the profile
    telling.mockRejectedValueOnce(new Error('no'));
    await expect(test.requests.approve(test.ann.id, id, 250, actor)).rejects.toThrow('no');
    expect(await test.requests.open(test.ann.id)).toMatchObject({ id });
    expect(await database.getUserRepository().findById(test.ann.id)).toMatchObject({
      storageQuotaBytes: 100,
    });

    expect(await test.requests.approve(test.ann.id, id, 250, actor)).toBe(true);
    expect(await database.getUserRepository().findById(test.ann.id)).toMatchObject({
      storageQuotaBytes: 250,
    });
    expect(test.onStorageChanged.mock.calls).toEqual([[test.ann.id]]);
    expect(await test.requests.open(test.ann.id)).toBeNull();
    expect(await test.notified(test.ann)).toEqual(['storage_request_approved']);
    // An answer to that one leaves a newer request open
    await test.requests.ask(test.ann.id, 500, null);
    expect(await test.requests.decline(test.ann.id, id, actor)).toBe(false);
    expect(await test.requests.open(test.ann.id)).toMatchObject({ requestedBytes: 500 });
    expect(await test.library.totalQuota()).toBe(350);
  });

  it('never leaves a copy charged in a state that is not', async () => {
    const charged: LibraryState[] = ['reserved', 'downloading', 'ready'];
    const test = await setupTest();
    await test.save(test.ann, movie(1));
    const { id } = await test.item(test.ann, movie(1));
    for (const state of ['awaiting_storage', 'failed', 'removing', 'declined', ...charged]) {
      await database.getRepository(ProfileLibraryItem).update(id, { state: state as LibraryState });
      expect(await test.library.usage(test.ann.id)).toBe(charged.includes(state as never) ? 60 : 0);
    }
  });
});
